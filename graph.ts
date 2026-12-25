import * as echarts from 'echarts'
import i18n from 'i18n'

interface Entity {
  name: string
  description?: Description
  attributes?: Attributes
}

interface Attributes {
  [name: string]: Attribute | null
}

interface Attribute {
  data_type?: string
  description?: Description
  expressions?: string
  relationships?: Relationship[]
}

type Description = string

interface Relationship {
  name: string
  attribute?: string
  description?: string
}

type GraphNode = {
  id: string
  name: string
  nodeType: 'entity' | 'attribute'
  owner?: string
  category: number
  symbol: string
  symbolSize: number | [number, number]
  description?: string
  relationshipFlows?: string[]
  relationshipTargets?: string[]
  itemStyle?: Record<string, unknown>
  label?: Record<string, unknown>
  emphasis?: {
    disabled?: boolean
  }
  fixed?: boolean
  draggable?: boolean
  x?: number
  y?: number
}

type GraphLink = {
  source: string
  target: string
  description?: string
  lineStyle?: Record<string, unknown>
  symbol?: string[]
  symbolSize?: number
  label?: Record<string, unknown>
}

type RelationshipEdge = {
  sourceAttributeId: string
  targetEntityName: string
  targetAttributeName: string
}

type ZRenderMouseEvent = {
  offsetX: number
  offsetY: number
  event: MouseEvent & {
    deltaY: number
  }
}

export type GraphSelection =
  | { kind: 'entity'; name: string }
  | { kind: 'relationship'; owner: string; attribute: string }
  | { kind: 'attribute'; owner: string; attribute: string }

export type EntityGraphOptions = {
  onSelect?: (selection: GraphSelection | null) => void
}

export type EntityGraphController = {
  dispose: () => void
  selectEntity: (name: string) => void
  selectAttribute: (owner: string, attribute: string) => void
  getDataURL: () => string
  clearSelection: () => void
}

const entityId = (name: string) => `entity:${name}`
const attributeId = (owner: string, name: string) => `attribute:${owner}:${name}`

const ENTITY_SYMBOL = 'path://M5 0 H95 Q100 0 100 5 V20 Q100 25 95 25 H5 Q0 25 0 20 V5 Q0 0 5 0 Z'

const SCALE_LIMIT = {
  min: 0.05,
  max: 5
}

const RELATIONSHIP_LABEL_ZOOM_THRESHOLD = 0.7

const COLOR = {
  entity: '#0b6cdbff',
  selected: '#ee0077ff',
  relationship: '#ffd993ff',
  sourceLink: '#aab4c0',
  relationshipAttr: '#ff932fff',
  attr: '#91cc75'
}

const LABEL = {
  entity: i18n.global.t('tools.er.entity'),
  relationship: i18n.global.t('tools.er.relationship'),
  attribute: i18n.global.t('tools.er.attribute')
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[char]!
  )

const createViewConfig = () => ({
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  roam: false,
  preserveAspect: true,
  animation: false,
  animationDurationUpdate: 0,
  scaleLimit: { ...SCALE_LIMIT },
  draggable: false
})

export function renderEntityGraph(
  element: HTMLElement,
  entities: Entity[],
  options: EntityGraphOptions = {}
): EntityGraphController {
  const chartInitStartedAt = performance.now()
  const chart = echarts.init(element)
  console.info('[ER performance] ECharts initialized', {
    durationMs: Number((performance.now() - chartInitStartedAt).toFixed(1))
  })
  const zr = chart.getZr()

  const nodes: GraphNode[] = []
  const links: GraphLink[] = []

  const relationshipEdgesBySource = new Map<string, RelationshipEdge[]>()
  const relationshipAttributesByOwner = new Map<string, string[]>()
  const nodeById = new Map<string, GraphNode>()
  const entityNodesByName = new Map<string, GraphNode>()
  const attributeOwners = new Map<string, string>()
  const graphPreparationStartedAt = performance.now()

  let selectedNodeId: string | null = null
  let reapplySelection: (() => void) | null = null
  let displayedAttributesOwner: string | null = null
  let initialChartRenderStartedAt: number | null = null
  let initialChartRenderReported = false
  let pendingSelection: { startedAt: number; nodeType: string } | null = null
  let longTaskObserver: PerformanceObserver | null = null

  if (
    typeof PerformanceObserver !== 'undefined' &&
    PerformanceObserver.supportedEntryTypes?.includes('longtask')
  ) {
    longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        console.info('[ER performance] main thread long task', {
          startTimeMs: Number(entry.startTime.toFixed(1)),
          durationMs: Number(entry.duration.toFixed(1))
        })
      }
    })
    longTaskObserver.observe({ type: 'longtask' })
  }

  const onChartFinished = () => {
    const finishedAt = performance.now()

    if (initialChartRenderStartedAt !== null && !initialChartRenderReported) {
      initialChartRenderReported = true
      console.info('[ER performance] initial chart render finished', {
        durationMs: Number((finishedAt - initialChartRenderStartedAt).toFixed(1))
      })
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          console.info('[ER performance] initial chart frame presented', {
            durationMs: Number((performance.now() - initialChartRenderStartedAt!).toFixed(1))
          })
        })
      })
    }

    if (pendingSelection) {
      const selection = pendingSelection
      console.info('[ER performance] selection render finished', {
        nodeType: selection.nodeType,
        durationMs: Number((finishedAt - selection.startedAt).toFixed(1))
      })
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          console.info('[ER performance] selection frame presented', {
            nodeType: selection.nodeType,
            durationMs: Number((performance.now() - selection.startedAt).toFixed(1))
          })
        })
      })
      pendingSelection = null
    }
  }

  chart.on('finished', onChartFinished)

  let isDragging = false
  let didDrag = false
  let lastX = 0
  let lastY = 0
  let currentZoom = 1
  let currentGraphLinks: GraphLink[] = []
  let currentGraphNodes: GraphNode[] = []
  let currentGraphNodeIndexById = new Map<string, number>()

  const getLinksForCurrentZoom = (graphLinks: GraphLink[]) =>
    currentZoom >= RELATIONSHIP_LABEL_ZOOM_THRESHOLD
      ? graphLinks
      : graphLinks.map((link) =>
          link.label?.show
            ? {
                ...link,
                label: {
                  ...link.label,
                  show: false
                }
              }
            : link
        )

  const addEntityNode = (name: string, description?: string) => {
    const id = entityId(name)
    const existing = nodeById.get(id)

    if (existing) {
      if (!existing.description && description) {
        existing.description = description
      }
      return existing
    }

    const node: GraphNode = {
      id,
      name,
      nodeType: 'entity',
      category: 0,
      symbol: ENTITY_SYMBOL,
      symbolSize: [100, 32],
      description,
      fixed: false,
      draggable: false,
      emphasis: { disabled: false },
      itemStyle: {
        borderWidth: 0,
        borderColor: COLOR.entity
      },
      label: {
        show: true,
        position: 'inside',
        color: '#fff',
        width: 70,
        overflow: 'truncate',
        ellipsis: '…'
      }
    }

    nodes.push(node)
    nodeById.set(id, node)
    entityNodesByName.set(name, node)
    return node
  }

  for (const entity of entities) {
    addEntityNode(entity.name, entity.description)

    for (const [attributeName, value] of Object.entries(entity.attributes ?? {})) {
      const relationships = value?.relationships ?? []

      const attrId = attributeId(entity.name, attributeName)

      const descriptions = [
        value?.description,
        ...relationships.map((relationship) => relationship.description)
      ].filter((description): description is string => !!description)

      const description = [...new Set(descriptions)].join('；') || undefined
      const validRelationships = relationships.filter((relationship) => !!relationship.name)
      const isRelationship = validRelationships.length > 0

      const relationshipFlows = validRelationships.map((relationship) => {
        const targetAttribute = relationship.attribute || attributeName
        return `${entity.name}.${attributeName} > ${relationship.name}.${targetAttribute}`
      })

      const relationshipTargets = [
        ...new Set(validRelationships.map((relationship) => relationship.name))
      ]

      const attributeNode: GraphNode = {
        id: attrId,
        name: attributeName,
        nodeType: 'attribute',
        owner: entity.name,
        category: isRelationship ? 2 : 1,
        symbol: 'circle',
        symbolSize: 18,
        description,
        relationshipFlows,
        relationshipTargets,
        fixed: false,
        draggable: false,
        emphasis: { disabled: false },
        itemStyle: {
          borderWidth: 0
        },
        label: {
          show: true,
          position: 'bottom',
          distance: 5,
          color: '#666',
          fontSize: 12,
          width: 140,
          overflow: 'truncate',
          ellipsis: '…'
        }
      }

      nodes.push(attributeNode)
      nodeById.set(attrId, attributeNode)
      attributeOwners.set(attrId, entity.name)

      links.push({
        source: entityId(entity.name),
        target: attrId,
        lineStyle: {
          color: COLOR.sourceLink,
          width: 1
        },
        symbol: ['none', 'none']
      })

      if (validRelationships.length > 0) {
        const sourceAttributes = relationshipAttributesByOwner.get(entity.name) ?? []

        sourceAttributes.push(attrId)
        relationshipAttributesByOwner.set(entity.name, sourceAttributes)
      }

      if (!isRelationship) {
        continue
      }

      for (const relationship of validRelationships) {
        addEntityNode(relationship.name)

        const targetAttributeName = relationship.attribute || attributeName
        const edge: RelationshipEdge = {
          sourceAttributeId: attrId,
          targetEntityName: relationship.name,
          targetAttributeName
        }

        const edges = relationshipEdgesBySource.get(attrId) ?? []
        edges.push(edge)
        relationshipEdgesBySource.set(attrId, edges)

        links.push({
          source: attrId,
          target: entityId(relationship.name),
          description: relationship.description,
          lineStyle: {
            color: COLOR.relationship,
            width: 1
          },
          symbol: ['none', 'arrow'],
          symbolSize: 8,
          label:
            targetAttributeName !== attributeName
              ? {
                  show: true,
                  formatter: targetAttributeName,
                  fontSize: 11,
                  color: '#666'
                }
              : {
                  show: false
                }
        })
      }
    }
  }

  const relationshipPairKey = (sourceAttributeId: string, targetEntityName: string) =>
    JSON.stringify([sourceAttributeId, targetEntityName])

  const edgeKey = (
    sourceAttributeId: string,
    targetEntityName: string,
    targetAttributeName: string
  ) => JSON.stringify([sourceAttributeId, targetEntityName, targetAttributeName])

  const representativeEdgeByEntityPair = new Map<string, RelationshipEdge>()

  for (const [sourceAttributeId, edges] of relationshipEdgesBySource) {
    for (const edge of edges) {
      const pairKey = relationshipPairKey(sourceAttributeId, edge.targetEntityName)

      if (!representativeEdgeByEntityPair.has(pairKey)) {
        representativeEdgeByEntityPair.set(pairKey, edge)
      }
    }
  }

  const representativeEdges = [...representativeEdgeByEntityPair.values()]
  const representativeRelationshipAttributeIds = new Set(
    representativeEdges.map((edge) => edge.sourceAttributeId)
  )
  const representativeEdgeKeys = new Set(
    representativeEdges.map((edge) =>
      edgeKey(edge.sourceAttributeId, edge.targetEntityName, edge.targetAttributeName)
    )
  )

  const entityRelationshipDirections = new Map<string, Set<string>>()
  for (const edge of representativeEdges) {
    const sourceNode = nodeById.get(edge.sourceAttributeId)
    if (!sourceNode?.owner || !entityNodesByName.has(edge.targetEntityName)) {
      continue
    }

    const pairKey = JSON.stringify(
      [sourceNode.owner, edge.targetEntityName].sort((a, b) => a.localeCompare(b))
    )
    const directions = entityRelationshipDirections.get(pairKey) ?? new Set<string>()
    directions.add(JSON.stringify([sourceNode.owner, edge.targetEntityName]))
    entityRelationshipDirections.set(pairKey, directions)
  }

  const entityOverviewLinks: GraphLink[] = []
  const entityLinksBySource = new Map<string, GraphLink[]>()
  for (const [pairKey, directions] of entityRelationshipDirections) {
    const firstDirection = directions.values().next().value
    if (!firstDirection) {
      continue
    }

    const [firstName, secondName] = JSON.parse(pairKey) as [string, string]
    const isBidirectional =
      firstName !== secondName &&
      directions.has(JSON.stringify([firstName, secondName])) &&
      directions.has(JSON.stringify([secondName, firstName]))
    const [sourceName, targetName] = isBidirectional
      ? [firstName, secondName]
      : (JSON.parse(firstDirection) as [string, string])
    const link: GraphLink = {
      source: entityId(sourceName),
      target: entityId(targetName),
      lineStyle: {
        color: COLOR.relationship,
        width: 1.4,
        curveness: 0.12
      },
      symbol: isBidirectional ? ['arrow', 'arrow'] : ['none', 'arrow'],
      symbolSize: 8
    }

    entityOverviewLinks.push(link)
    const outgoingLinks = entityLinksBySource.get(sourceName) ?? []
    outgoingLinks.push(link)
    entityLinksBySource.set(sourceName, outgoingLinks)

    if (isBidirectional) {
      const reverseLinks = entityLinksBySource.get(targetName) ?? []
      reverseLinks.push(link)
      entityLinksBySource.set(targetName, reverseLinks)
    }
  }

  const entityOverviewNodes = [...entityNodesByName.values()]
  const overviewLayoutScale = Math.min(
    2.5,
    Math.max(1, Math.sqrt(entityOverviewNodes.length / 40))
  )

  const visibleNodes = nodes.filter((node) => {
    if (node.nodeType !== 'attribute' || node.category !== 2) {
      return true
    }

    return representativeRelationshipAttributeIds.has(node.id)
  })

  const visibleNodeIds = new Set(visibleNodes.map((node) => node.id))
  const visibleLinks: GraphLink[] = []
  const seenRelationshipLinkKeys = new Set<string>()

  for (const link of links) {
    const source = nodeById.get(link.source)
    const target = nodeById.get(link.target)

    if (
      source?.nodeType === 'entity' &&
      target?.nodeType === 'attribute' &&
      !visibleNodeIds.has(target.id)
    ) {
      continue
    }

    if (
      source?.nodeType === 'attribute' &&
      source.category === 2 &&
      target?.nodeType === 'entity'
    ) {
      const representativeEdge = representativeEdgeByEntityPair.get(
        relationshipPairKey(source.id, target.name)
      )

      if (
        !representativeEdge ||
        representativeEdge.sourceAttributeId !== source.id ||
        !representativeEdgeKeys.has(
          edgeKey(source.id, target.name, representativeEdge.targetAttributeName)
        )
      ) {
        continue
      }

      const selectedLinkKey = edgeKey(
        source.id,
        target.name,
        representativeEdge.targetAttributeName
      )

      if (
        !representativeEdgeKeys.has(selectedLinkKey) ||
        seenRelationshipLinkKeys.has(selectedLinkKey)
      ) {
        continue
      }

      seenRelationshipLinkKeys.add(selectedLinkKey)

      visibleLinks.push({
        ...link,
        label:
          representativeEdge.targetAttributeName !== source.name
            ? {
                show: true,
                formatter: representativeEdge.targetAttributeName,
                fontSize: 11,
                color: '#666'
              }
            : {
                show: false
              }
      })

      continue
    }

    visibleLinks.push(link)
  }

  const baseNodes = visibleNodes.filter((node) => node.nodeType === 'entity' || node.category === 2)
  const baseNodeIds = new Set(baseNodes.map((node) => node.id))
  const baseLinks = visibleLinks.filter(
    (link) => baseNodeIds.has(link.source) && baseNodeIds.has(link.target)
  )

  const attributeNodesByOwner = new Map<string, GraphNode[]>()
  const attributeLinksByOwner = new Map<string, GraphLink[]>()

  for (const node of visibleNodes) {
    if (node.nodeType !== 'attribute' || node.category !== 1 || !node.owner) {
      continue
    }

    const ownerNodes = attributeNodesByOwner.get(node.owner) ?? []
    ownerNodes.push(node)
    attributeNodesByOwner.set(node.owner, ownerNodes)
  }

  for (const link of visibleLinks) {
    const source = nodeById.get(link.source)
    const target = nodeById.get(link.target)

    if (
      source?.nodeType !== 'entity' ||
      target?.nodeType !== 'attribute' ||
      target.category !== 1 ||
      !target.owner
    ) {
      continue
    }

    const ownerLinks = attributeLinksByOwner.get(target.owner) ?? []
    ownerLinks.push(link)
    attributeLinksByOwner.set(target.owner, ownerLinks)
  }

  const graphWidth = Math.max(chart.getWidth(), 600)
  const graphHeight = Math.max(chart.getHeight(), 400)
  const entityNames = [...entityNodesByName.keys()].sort((a, b) => a.localeCompare(b))
  const adjacentEntities = new Map<string, Set<string>>()
  for (const name of entityNames) {
    adjacentEntities.set(name, new Set())
  }

  for (const edge of representativeEdges) {
    const source = nodeById.get(edge.sourceAttributeId)
    if (!source?.owner || !adjacentEntities.has(edge.targetEntityName)) {
      continue
    }

    adjacentEntities.get(source.owner)?.add(edge.targetEntityName)
    adjacentEntities.get(edge.targetEntityName)?.add(source.owner)
  }

  const entityDepths = new Map<string, number>()
  for (const rootName of entityNames) {
    if (entityDepths.has(rootName)) {
      continue
    }

    entityDepths.set(rootName, 0)
    const queue = [rootName]
    for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
      const currentName = queue[queueIndex]
      const neighbors = [...(adjacentEntities.get(currentName) ?? [])].sort((a, b) =>
        a.localeCompare(b)
      )

      for (const neighbor of neighbors) {
        if (entityDepths.has(neighbor)) {
          continue
        }

        entityDepths.set(neighbor, (entityDepths.get(currentName) ?? 0) + 1)
        queue.push(neighbor)
      }
    }
  }

  const entitiesByDepth = new Map<number, string[]>()
  for (const [name, depth] of entityDepths) {
    const names = entitiesByDepth.get(depth) ?? []
    names.push(name)
    entitiesByDepth.set(depth, names)
  }

  const sortedDepths = [...entitiesByDepth.keys()].sort((a, b) => a - b)
  const maxDepth = Math.max(0, ...sortedDepths)
  const layerGap = Math.max(230, (graphHeight - 120) / Math.max(maxDepth, 1))
  const entityPositions = new Map<string, { x: number; y: number }>()

  for (const depth of sortedDepths) {
    const names = entitiesByDepth.get(depth)!
    names.sort((a, b) => a.localeCompare(b))

    const contentWidth = Math.max(graphWidth, (names.length + 1) * 220)
    const horizontalGap = contentWidth / (names.length + 1)
    const left = (graphWidth - contentWidth) / 2

    names.forEach((name, index) => {
      entityPositions.set(name, {
        x: left + horizontalGap * (index + 1),
        y: 60 + depth * layerGap
      })
    })
  }

  const attributesByOwner = new Map<
    string,
    { relationships: GraphNode[]; attributes: GraphNode[] }
  >()
  const attributeIndexes = new Map<string, number>()
  for (const node of visibleNodes) {
    if (node.nodeType !== 'attribute' || !node.owner) {
      continue
    }
    const ownerAttributes = attributesByOwner.get(node.owner) ?? {
      relationships: [],
      attributes: []
    }
    ownerAttributes[node.category === 2 ? 'relationships' : 'attributes'].push(node)
    attributesByOwner.set(node.owner, ownerAttributes)
  }

  for (const node of nodes) {
    if (node.nodeType === 'entity') {
      const position = entityPositions.get(node.name)
      if (position) {
        node.x = position.x
        node.y = position.y
      }
      continue
    }

    if (node.category === 2 && !representativeRelationshipAttributeIds.has(node.id)) {
      continue
    }

    if (!node.owner) {
      continue
    }

    const ownerPosition = entityPositions.get(node.owner)
    if (!ownerPosition) {
      continue
    }

    const owner = node.owner
    const ownerAttributeGroups = attributesByOwner.get(owner)
    const ownerAttributes =
      node.category === 2
        ? (ownerAttributeGroups?.relationships ?? [])
        : (ownerAttributeGroups?.attributes ?? [])
    const indexKey = `${owner}:${node.category}`
    const index = attributeIndexes.get(indexKey) ?? 0
    attributeIndexes.set(indexKey, index + 1)
    const columns = Math.min(4, Math.max(1, ownerAttributes.length))
    const column = index % columns
    const row = Math.floor(index / columns)
    const relationshipRows = Math.ceil((ownerAttributeGroups?.relationships.length ?? 0) / 4)
    node.x = ownerPosition.x + (column - (columns - 1) / 2) * 145
    node.y =
      ownerPosition.y + 55 + (node.category === 1 ? relationshipRows + row : row) * 42
  }

  const positionEntitiesByDepth = (
    entityNamesToPosition: Iterable<string>,
    depths: Map<string, number>
  ) => {
    const positionedNodes = new Map<string, GraphNode>()
    const entitiesByDepth = new Map<number, string[]>()
    for (const name of entityNamesToPosition) {
      const depth = depths.get(name) ?? 0
      const names = entitiesByDepth.get(depth) ?? []
      names.push(name)
      entitiesByDepth.set(depth, names)
    }

    const sortedEntityDepths = [...entitiesByDepth.keys()].sort((a, b) => a - b)
    const maxEntityDepth = Math.max(0, ...sortedEntityDepths)
    const layerGap = Math.max(
      230,
      (Math.max(chart.getHeight(), 400) - 120) / Math.max(maxEntityDepth, 1)
    )
    const width = Math.max(chart.getWidth(), 600)

    for (const depth of sortedEntityDepths) {
      const names = entitiesByDepth.get(depth)!
      names.sort((a, b) => a.localeCompare(b))
      const contentWidth = Math.max(width, (names.length + 1) * 220)
      const horizontalGap = contentWidth / (names.length + 1)
      const left = (width - contentWidth) / 2

      names.forEach((name, index) => {
        const node = entityNodesByName.get(name)
        if (node) {
          positionedNodes.set(name, {
            ...node,
            x: left + horizontalGap * (index + 1),
            y: 60 + depth * layerGap
          })
        }
      })
    }

    return positionedNodes
  }

  const collectEntityGraphClosure = (rootName: string) => {
    const depths = new Map<string, number>([[rootName, 0]])
    const visibleLinks = new Set<GraphLink>()
    const queue = [rootName]

    for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
      const sourceName = queue[queueIndex]
      const sourceDepth = depths.get(sourceName) ?? 0

      for (const link of entityLinksBySource.get(sourceName) ?? []) {
        visibleLinks.add(link)
        const targetId = link.source === entityId(sourceName) ? link.target : link.source
        const targetName = targetId.slice('entity:'.length)
        const nextDepth = sourceDepth + 1
        const currentDepth = depths.get(targetName)

        if (currentDepth === undefined || nextDepth < currentDepth) {
          depths.set(targetName, nextDepth)
          queue.push(targetName)
        }
      }
    }

    return {
      nodes: [...depths.keys()]
        .map((name) => entityNodesByName.get(name))
        .filter((node): node is GraphNode => !!node),
      links: [...visibleLinks],
      depths
    }
  }

  const showAttributesForEntity = (owner: string | null) => {
    if (displayedAttributesOwner === owner) {
      return
    }

    displayedAttributesOwner = owner

    const nextNodes = owner
      ? [...baseNodes, ...(attributeNodesByOwner.get(owner) ?? [])]
      : baseNodes
    const nextLinks = owner
      ? [...baseLinks, ...(attributeLinksByOwner.get(owner) ?? [])]
      : baseLinks

    nodes.splice(0, nodes.length, ...nextNodes)
    links.splice(0, links.length, ...nextLinks)
  }

  nodes.splice(0, nodes.length, ...baseNodes)
  links.splice(0, links.length, ...baseLinks)

  const visibleFlowsByAttribute = new Map<string, RelationshipEdge[]>()

  for (const edge of representativeEdges) {
    const edges = visibleFlowsByAttribute.get(edge.sourceAttributeId) ?? []
    edges.push(edge)
    visibleFlowsByAttribute.set(edge.sourceAttributeId, edges)
  }

  for (const [sourceAttributeId, edges] of visibleFlowsByAttribute) {
    const sourceAttribute = nodeById.get(sourceAttributeId)

    if (!sourceAttribute?.owner) {
      continue
    }

    sourceAttribute.relationshipFlows = edges.map(
      (edge) =>
        `${sourceAttribute.owner}.${sourceAttribute.name} > ${edge.targetEntityName}.${edge.targetAttributeName}`
    )
    sourceAttribute.relationshipTargets = [...new Set(edges.map((edge) => edge.targetEntityName))]
  }

  const isRenderedRelationshipEdge = (edge: RelationshipEdge) =>
    representativeEdgeKeys.has(
      edgeKey(edge.sourceAttributeId, edge.targetEntityName, edge.targetAttributeName)
    )

  const collectDirectedEntityClosure = (
    selectedEntityName: string,
    initialAttributeId?: string
  ) => {
    const visibleEntities = new Set<string>([selectedEntityName])
    const visibleRelationshipLinks = new Set<string>()
    const visibleRelationshipAttributeIds = new Set<string>()
    const visibleAttributeIds = new Set<string>()
    const entityDepths = new Map<string, number>([[selectedEntityName, 0]])
    const visitedAttributes = new Set<string>()
    const queue: Array<{ attributeId: string; owner: string }> = []

    const startAttributes = initialAttributeId
      ? [initialAttributeId]
      : (relationshipAttributesByOwner.get(selectedEntityName) ?? [])

    for (const sourceId of startAttributes) {
      queue.push({ attributeId: sourceId, owner: selectedEntityName })
    }

    let queueIndex = 0

    while (queueIndex < queue.length) {
      const { attributeId: sourceAttributeId, owner } = queue[queueIndex++]

      if (visitedAttributes.has(sourceAttributeId)) {
        continue
      }

      visitedAttributes.add(sourceAttributeId)
      visibleAttributeIds.add(sourceAttributeId)

      const outgoingEdges = relationshipEdgesBySource.get(sourceAttributeId) ?? []

      for (const edge of outgoingEdges) {
        if (!isRenderedRelationshipEdge(edge)) {
          continue
        }

        const targetEntityNodeId = entityId(edge.targetEntityName)
        const targetAttributeId = attributeId(edge.targetEntityName, edge.targetAttributeName)

        visibleEntities.add(edge.targetEntityName)
        visibleRelationshipAttributeIds.add(sourceAttributeId)
        visibleRelationshipLinks.add(`${sourceAttributeId}|${targetEntityNodeId}`)

        const nextDepth = (entityDepths.get(owner) ?? 0) + 1
        const currentDepth = entityDepths.get(edge.targetEntityName)

        if (currentDepth === undefined || nextDepth < currentDepth) {
          entityDepths.set(edge.targetEntityName, nextDepth)
        }

        if (nodeById.has(targetAttributeId)) {
          visibleAttributeIds.add(targetAttributeId)
        }

        if (initialAttributeId) {
          if (nodeById.has(targetAttributeId) && relationshipEdgesBySource.has(targetAttributeId)) {
            queue.push({
              attributeId: targetAttributeId,
              owner: edge.targetEntityName
            })
          }
        } else {
          const nextAttributes = relationshipAttributesByOwner.get(edge.targetEntityName) ?? []

          for (const nextAttributeId of nextAttributes) {
            queue.push({
              attributeId: nextAttributeId,
              owner: edge.targetEntityName
            })
          }
        }
      }
    }

    return {
      visibleEntities,
      visibleRelationshipLinks,
      visibleRelationshipAttributeIds,
      visibleAttributeIds,
      entityDepths
    }
  }

  const updateGraph = (data: GraphNode[], graphLinks: GraphLink[]) => {
    currentGraphNodes = data
    currentGraphNodeIndexById = new Map(data.map((node, index) => [node.id, index]))
    const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) : undefined

    if (!selectedNode || selectedNode.nodeType === 'entity') {
      currentGraphLinks = graphLinks

      chart.setOption({
        series: [
          {
            type: 'graph',
            layout: 'none',
            preserveAspect: true,
            animation: false,
            animationDurationUpdate: 0,
            data,
            links: getLinksForCurrentZoom(graphLinks),
            emphasis: {
              disabled: selectedNodeId !== null,
              focus: 'adjacency',
              scale: true,
              lineStyle: { width: 3 }
            }
          }
        ]
      })
      return
    }

    const rootEntityName = selectedNode.owner

    if (!rootEntityName) {
      return
    }

    const isRelationshipSelection = selectedNode.category === 2
    const closure = isRelationshipSelection
      ? collectDirectedEntityClosure(rootEntityName, selectedNode.id)
      : null

    const visibleIds = new Set<string>()

    if (closure) {
      for (const name of closure.visibleEntities) {
        visibleIds.add(entityId(name))
      }
      for (const id of closure.visibleAttributeIds) {
        visibleIds.add(id)
      }
    } else {
      visibleIds.add(entityId(rootEntityName))
      visibleIds.add(selectedNode.id)

      for (const node of data) {
        if (node.nodeType === 'attribute' && node.owner === rootEntityName) {
          visibleIds.add(node.id)
        }
      }
    }

    if (closure) {
      for (const id of closure.visibleAttributeIds) {
        const node = nodeById.get(id)

        if (node?.nodeType === 'attribute' && node.category === 1 && !visibleIds.has(id)) {
          visibleIds.add(id)
        }
      }
    }

    const filteredNodesById = new Map<string, GraphNode>()

    for (const node of data) {
      if (visibleIds.has(node.id)) {
        filteredNodesById.set(node.id, node)
      }
    }

    if (closure) {
      for (const id of closure.visibleAttributeIds) {
        const node = nodeById.get(id)

        if (node?.nodeType === 'attribute' && node.category === 1) {
          filteredNodesById.set(id, node)
        }
      }
    }

    const filteredNodes = [...filteredNodesById.values()]
    const filteredNodeIds = new Set(filteredNodes.map((node) => node.id))

    const filteredLinks = visibleLinks.filter((link) => {
      if (!filteredNodeIds.has(link.source) || !filteredNodeIds.has(link.target)) {
        return false
      }

      const source = nodeById.get(link.source)
      const target = nodeById.get(link.target)

      if (
        source?.nodeType === 'attribute' &&
        source.category === 2 &&
        target?.nodeType === 'entity'
      ) {
        return closure?.visibleRelationshipLinks.has(`${link.source}|${link.target}`) ?? false
      }

      return true
    })

    const width = Math.max(chart.getWidth(), 600)
    const height = Math.max(chart.getHeight(), 400)
    const entityDepths = closure?.entityDepths ?? new Map([[rootEntityName, 0]])
    const maxDepth = Math.max(0, ...entityDepths.values())
    const layerGap = Math.max(230, (height - 120) / Math.max(maxDepth, 1))
    const entitiesByDepth = new Map<number, string[]>()
    const entityPositions = new Map<string, { x: number; y: number }>()

    for (const [name, depth] of entityDepths) {
      const names = entitiesByDepth.get(depth) ?? []
      names.push(name)
      entitiesByDepth.set(depth, names)
    }

    for (const [depth, names] of entitiesByDepth) {
      names.sort((a, b) => a.localeCompare(b))

      const contentWidth = Math.max(width, (names.length + 1) * 220)
      const horizontalGap = contentWidth / (names.length + 1)
      const left = (width - contentWidth) / 2

      names.forEach((name, index) => {
        entityPositions.set(name, {
          x: left + horizontalGap * (index + 1),
          y: 60 + depth * layerGap
        })
      })
    }

    const attributesByOwner = new Map<string, GraphNode[]>()

    for (const node of filteredNodes) {
      if (node.nodeType !== 'attribute' || !node.owner) {
        continue
      }

      const ownerNodes = attributesByOwner.get(node.owner) ?? []
      ownerNodes.push(node)
      attributesByOwner.set(node.owner, ownerNodes)
    }

    const attributeIndexes = new Map<string, number>()

    const positionedNodes = filteredNodes.map((node) => {
      if (node.nodeType === 'entity') {
        const position = entityPositions.get(node.name)
        return position ? { ...node, ...position } : node
      }

      const ownerPosition = entityPositions.get(node.owner ?? '')

      if (!ownerPosition) {
        return node
      }

      const index = attributeIndexes.get(node.owner ?? '') ?? 0
      attributeIndexes.set(node.owner ?? '', index + 1)

      const ownerAttributes = attributesByOwner.get(node.owner ?? '') ?? []
      const columns = Math.min(4, Math.max(1, ownerAttributes.length))
      const column = index % columns
      const row = Math.floor(index / columns)

      return {
        ...node,
        x: ownerPosition.x + (column - (columns - 1) / 2) * 145,
        y: ownerPosition.y + 55 + row * 42
      }
    })

    currentGraphLinks = filteredLinks

    chart.setOption({
      series: [
        {
          type: 'graph',
          layout: 'none',
          preserveAspect: true,
          animation: false,
          animationDurationUpdate: 0,
          data: positionedNodes,
          links: getLinksForCurrentZoom(filteredLinks),
          emphasis: {
            disabled: true,
            focus: 'adjacency',
            scale: true,
            lineStyle: { width: 3 }
          }
        }
      ]
    })
  }

  console.info('[ER performance] graph prepared', {
    durationMs: Number((performance.now() - graphPreparationStartedAt).toFixed(1)),
    layout: 'force-entity-overview',
    entityCount: entities.length,
    nodeCount: nodeById.size,
    renderedNodeCount: entityOverviewNodes.length,
    linkCount: entityOverviewLinks.length
  })

  currentGraphLinks = entityOverviewLinks
  currentGraphNodes = entityOverviewNodes
  currentGraphNodeIndexById = new Map(
    entityOverviewNodes.map((node, index) => [node.id, index])
  )

  initialChartRenderStartedAt = performance.now()
  chart.setOption({
    tooltip: {
      trigger: 'item',
      enterable: false,
      formatter: (params: { data?: GraphNode | GraphLink }) => {
        const data = params.data

        if (!data) {
          return ''
        }

        if ('nodeType' in data) {
          const content = [escapeHtml(data.name)]

          if (data.description) {
            content.push(escapeHtml(data.description))
          }

          if (data.nodeType === 'attribute' && data.relationshipFlows?.length) {
            content.push(...data.relationshipFlows.map((flow) => escapeHtml(flow)))
          }

          return content.join('<br/>')
        }

        return data.description ? escapeHtml(data.description) : ''
      }
    },
    legend: {
      data: [LABEL.entity, LABEL.attribute, LABEL.relationship],
      selected: {
        [LABEL.attribute]: false
      },
      bottom: 8
    },
    series: [
      {
        type: 'graph',
        layout: 'force',
        ...createViewConfig(),
        data: entityOverviewNodes,
        links: getLinksForCurrentZoom(entityOverviewLinks),
        categories: [
          {
            name: LABEL.entity,
            itemStyle: { color: COLOR.entity }
          },
          {
            name: LABEL.attribute,
            itemStyle: { color: COLOR.attr }
          },
          {
            name: LABEL.relationship,
            itemStyle: { color: COLOR.relationshipAttr }
          }
        ],
        force: {
          repulsion: 600 * overviewLayoutScale,
          edgeLength: [80 * overviewLayoutScale, 120 * overviewLayoutScale],
          gravity: 0.08 / overviewLayoutScale,
          layoutAnimation: false
        },
        lineStyle: {
          opacity: 0.85,
          curveness: 0.12
        },
        emphasis: {
          disabled: false,
          focus: 'adjacency',
          scale: true,
          lineStyle: { width: 3 }
        }
      }
    ]
  })

  const styleNodes = (
    getStyle: (node: GraphNode) => {
      opacity: number
      borderWidth: number
      borderColor?: string
      labelOpacity: number
      color?: string
    },
    allowedIds?: Set<string>
  ) =>
    nodes
      .filter((node) => !allowedIds || allowedIds.has(node.id))
      .map((node) => {
        const style = getStyle(node)

        return {
          ...node,
          fixed: false,
          draggable: false,
          emphasis: {
            ...node.emphasis,
            disabled: selectedNodeId !== null
          },
          itemStyle: {
            ...node.itemStyle,
            color: style.color,
            opacity: style.opacity,
            borderWidth: 0,
            borderColor: undefined
          },
          label: {
            ...node.label,
            opacity: style.labelOpacity
          }
        }
      })

  const styleLinks = (isHighlighted: (link: GraphLink) => boolean, allowedIds?: Set<string>) =>
    links
      .filter((link) => !allowedIds || (allowedIds.has(link.source) && allowedIds.has(link.target)))
      .map((link) => {
        const highlighted = isHighlighted(link)

        return {
          ...link,
          lineStyle: {
            ...link.lineStyle,
            opacity: highlighted ? 1 : 0.08
          },
          label: {
            ...link.label,
            opacity: highlighted ? 1 : 0.15
          }
        }
      })

  const resetHighlight = () => {
    const resetNodes = entityOverviewNodes.map((node) => ({
      ...node,
      fixed: false,
      draggable: false,
      emphasis: {
        ...node.emphasis,
        disabled: false
      },
      itemStyle: {
        ...node.itemStyle,
        color: COLOR.entity,
        opacity: 1,
        borderWidth: 0,
        borderColor: undefined
      },
      label: {
        ...node.label,
        opacity: 1
      }
    }))

    const resetLinks = entityOverviewLinks.map((link) => ({
      ...link,
      lineStyle: {
        ...link.lineStyle,
        opacity: 0.85
      },
      label: link.label
    }))

    updateGraph(resetNodes, resetLinks)
  }

  const applyEntityHighlight = (selectedNode: GraphNode) => {
    const closure = collectEntityGraphClosure(selectedNode.name)
    const positionedNodes = positionEntitiesByDepth(closure.depths.keys(), closure.depths)

    const highlightedNodes = closure.nodes.map((node) => ({
      ...(positionedNodes.get(node.name) ?? node),
      itemStyle: {
        ...node.itemStyle,
        color: node.id === selectedNode.id ? COLOR.selected : COLOR.entity,
        opacity: 1,
        borderWidth: 0
      },
      label: {
        ...node.label,
        opacity: 1
      }
    }))
    const highlightedLinks = closure.links.map((link) => ({
      ...link,
      lineStyle: {
        ...link.lineStyle,
        opacity: 0.85
      }
    }))

    updateGraph(highlightedNodes, highlightedLinks)
  }

  const applyAttributeHighlight = (selectedNode: GraphNode) => {
    const allowedIds = new Set([entityId(selectedNode.owner ?? ''), selectedNode.id])

    const highlightedNodes = styleNodes((node) => {
      const isSelected = node.id === selectedNode.id
      const isOwner = node.nodeType === 'entity' && node.name === selectedNode.owner

      return {
        opacity: isSelected || isOwner ? 1 : 0.12,
        borderWidth: 0,
        borderColor: undefined,
        labelOpacity: isSelected || isOwner ? 1 : 0.2
      }
    }, allowedIds)

    const highlightedLinks = styleLinks(
      (link) =>
        link.source === entityId(selectedNode.owner ?? '') && link.target === selectedNode.id,
      allowedIds
    )

    updateGraph(highlightedNodes, highlightedLinks)
  }

  const applyRelationshipHighlight = (selectedNode: GraphNode) => {
    if (!selectedNode.owner) {
      return
    }

    const closure = collectDirectedEntityClosure(selectedNode.owner, selectedNode.id)
    const allowedIds = new Set<string>()

    for (const name of closure.visibleEntities) {
      allowedIds.add(entityId(name))
    }
    for (const id of closure.visibleAttributeIds) {
      allowedIds.add(id)
    }

    // 让明确关联到的普通目标属性也进入当前图数据。
    const extraAttributeNodes = [...closure.visibleAttributeIds]
      .map((id) => nodeById.get(id))
      .filter(
        (node): node is GraphNode =>
          !!node &&
          node.nodeType === 'attribute' &&
          node.category === 1 &&
          !nodes.some((current) => current.id === node.id)
      )

    if (extraAttributeNodes.length > 0) {
      nodes.push(...extraAttributeNodes)

      const extraIds = new Set(extraAttributeNodes.map((node) => node.id))
      const ownerLinks = visibleLinks.filter(
        (link) => extraIds.has(link.target) && nodeById.get(link.source)?.nodeType === 'entity'
      )
      links.push(...ownerLinks)
    }

    const highlightedNodes = styleNodes(
      (node) => ({
        opacity: 1,
        borderWidth: 0,
        color: node.id === selectedNode.id ? COLOR.selected : undefined,
        labelOpacity: 1
      }),
      allowedIds
    )

    const highlightedLinks = styleLinks((link) => {
      const isRelationshipLink = closure.visibleRelationshipLinks.has(
        `${link.source}|${link.target}`
      )

      const source = nodeById.get(link.source)
      const target = nodeById.get(link.target)
      const isOwnerLink =
        source?.nodeType === 'entity' &&
        target?.nodeType === 'attribute' &&
        closure.visibleAttributeIds.has(target.id)

      return isRelationshipLink || isOwnerLink
    }, allowedIds)

    updateGraph(highlightedNodes, highlightedLinks)
  }

  const selectNode = (clickedNode: GraphNode, toggle = true) => {
    const selectionStartedAt = performance.now()
    const nodeType =
      clickedNode.nodeType === 'entity'
        ? 'entity'
        : clickedNode.category === 2
          ? 'relationship'
          : 'attribute'
    pendingSelection = { startedAt: selectionStartedAt, nodeType }

    chart.dispatchAction({
      type: 'downplay',
      seriesIndex: 0
    })

    if (toggle && selectedNodeId === clickedNode.id) {
      selectedNodeId = null
      reapplySelection = null
      showAttributesForEntity(null)
      resetHighlight()
      console.info('[ER performance] selection update scheduled', {
        nodeType,
        durationMs: Number((performance.now() - selectionStartedAt).toFixed(1)),
        nodeCount: currentGraphNodes.length,
        linkCount: currentGraphLinks.length
      })
      options.onSelect?.(null)
      return
    }

    if (selectedNodeId !== null && selectedNodeId !== clickedNode.id) {
      selectedNodeId = null
      reapplySelection = null
      showAttributesForEntity(null)
    }

    selectedNodeId = clickedNode.id

    showAttributesForEntity(
      clickedNode.nodeType === 'entity'
        ? null
        : clickedNode.category === 1
          ? (clickedNode.owner ?? null)
          : null
    )

    if (clickedNode.nodeType === 'entity') {
      reapplySelection = () => applyEntityHighlight(clickedNode)
      options.onSelect?.({
        kind: 'entity',
        name: clickedNode.name
      })
    } else if (clickedNode.category === 2) {
      reapplySelection = () => applyRelationshipHighlight(clickedNode)
      options.onSelect?.({
        kind: 'relationship',
        owner: clickedNode.owner!,
        attribute: clickedNode.name
      })
    } else {
      reapplySelection = () => applyAttributeHighlight(clickedNode)
      options.onSelect?.({
        kind: 'attribute',
        owner: clickedNode.owner!,
        attribute: clickedNode.name
      })
    }

    reapplySelection()
    console.info('[ER performance] selection update scheduled', {
      nodeType,
      durationMs: Number((performance.now() - selectionStartedAt).toFixed(1)),
      nodeCount: currentGraphNodes.length,
      linkCount: currentGraphLinks.length
    })
  }

  chart.on('click', (params: any) => {
    if (params.dataType !== 'node' || !params.data) {
      return
    }

    if (didDrag) {
      didDrag = false
      return
    }

    selectNode(params.data)
  })

  chart.on('mouseover', (params: any) => {
    if (selectedNodeId !== null || params.dataType !== 'node' || !params.data || isDragging) {
      return
    }

    const dataIndex = currentGraphNodeIndexById.get(params.data.id)

    if (dataIndex !== undefined) {
      chart.dispatchAction({
        type: 'highlight',
        seriesIndex: 0,
        dataIndex
      })
    }
  })

  chart.on('mouseout', (params: any) => {
    if (selectedNodeId !== null || params.dataType !== 'node' || !params.data) {
      return
    }

    const dataIndex = currentGraphNodeIndexById.get(params.data.id)

    if (dataIndex !== undefined) {
      chart.dispatchAction({
        type: 'downplay',
        seriesIndex: 0,
        dataIndex
      })
    }

    reapplySelection?.()
  })

  const onMouseDown = (event: ZRenderMouseEvent) => {
    if (event.event.button !== 0) {
      return
    }

    isDragging = true
    didDrag = false
    lastX = event.offsetX
    lastY = event.offsetY
  }

  const onMouseMove = (event: ZRenderMouseEvent) => {
    if (!isDragging) {
      return
    }

    const dx = event.offsetX - lastX
    const dy = event.offsetY - lastY

    if (dx !== 0 || dy !== 0) {
      didDrag = true
    }

    chart.dispatchAction({
      type: 'graphRoam',
      seriesIndex: 0,
      dx,
      dy
    })

    lastX = event.offsetX
    lastY = event.offsetY
  }

  const stopDragging = () => {
    isDragging = false
  }

  const onMouseWheel = (event: ZRenderMouseEvent) => {
    const nativeEvent = event.event as WheelEvent
    const deltaY = nativeEvent.deltaY

    if (!deltaY) {
      return
    }

    const zoom = Math.min(1.1, Math.max(0.9, Math.exp(-deltaY * 0.001)))
    const wasLabelVisible = currentZoom >= RELATIONSHIP_LABEL_ZOOM_THRESHOLD

    currentZoom = Math.min(SCALE_LIMIT.max, Math.max(SCALE_LIMIT.min, currentZoom * zoom))

    const isLabelVisible = currentZoom >= RELATIONSHIP_LABEL_ZOOM_THRESHOLD

    chart.dispatchAction({
      type: 'graphRoam',
      seriesIndex: 0,
      zoom,
      originX: event.offsetX,
      originY: event.offsetY
    })

    if (wasLabelVisible !== isLabelVisible) {
      chart.setOption({
        series: [
          {
            links: getLinksForCurrentZoom(currentGraphLinks)
          }
        ]
      })
    }

    nativeEvent.preventDefault()
  }

  zr.on('mousedown', onMouseDown)
  zr.on('mousemove', onMouseMove)
  zr.on('mouseup', stopDragging)
  zr.on('globalout', stopDragging)
  zr.on('mousewheel', onMouseWheel)

  const resizeObserver = new ResizeObserver(() => {
    chart.resize()

    if (selectedNodeId !== null) {
      reapplySelection?.()
    }
  })

  resizeObserver.observe(element)

  return {
    selectEntity: (name: string) => {
      const node = nodeById.get(entityId(name))
      if (node) selectNode(node, false)
    },

    selectAttribute: (owner: string, attribute: string) => {
      const node = nodeById.get(attributeId(owner, attribute))
      if (node) selectNode(node, false)
    },
    clearSelection: () => {
      selectedNodeId = null
      reapplySelection = null
      showAttributesForEntity(null)
      resetHighlight()
      options.onSelect?.(null)
    },
    getDataURL: () =>
      chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: '#fff'
      }),

    dispose: () => {
      resizeObserver.disconnect()
      longTaskObserver?.disconnect()

      chart.off('click')
      chart.off('mouseover')
      chart.off('mouseout')
      chart.off('finished', onChartFinished)

      zr.off('mousedown', onMouseDown)
      zr.off('mousemove', onMouseMove)
      zr.off('mouseup', stopDragging)
      zr.off('globalout', stopDragging)
      zr.off('mousewheel', onMouseWheel)

      chart.dispose()
    }
  }
}
