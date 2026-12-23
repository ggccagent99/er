<script setup lang="ts">
import {
  computed,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  useTemplateRef
} from 'vue'
import type { PropType } from 'vue'
import {
  VueFlow,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  MarkerType,
  getSmoothStepPath,
  type Edge,
  type Node,
  type NodeTypesObject,
  type EdgeTypesObject
} from '@vue-flow/core'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'

interface Relationship {
  name: string
  attribute?: string
  description?: string
}

interface Entity {
  name: string
  description?: string
  attributes?: Record<
    string,
    {
      data_type?: string
      description?: string
      expressions?: string
      relationships?: Relationship[]
    } | null
  >
}

type RelationshipSelection = {
  kind: 'relationship'
  owner: string
  attribute: string
}

type FieldEdge = {
  sourceOwner: string
  sourceAttribute: string
  targetOwner: string
  targetAttribute: string
  description?: string
}

type EntityCardData = {
  name: string
  hasIncoming: boolean
  hasOutgoing: boolean
  attributes: Array<{
    name: string
    opacity: number
    hovered: boolean
  }>
  selectedAttribute: string
  opacity: number
  onAttributeEnter: (attribute: string) => void
  onAttributeLeave: () => void
  onEntityClick: () => void
  onAttributeClick: (attribute: string) => void
}

type Particle = {
  sourceOwner: string
  sourceAttributeIndex: number
  sourceAttributeCount: number
  targetOwner: string
  targetAttributeIndex: number
  sourceAttribute: string
  targetAttribute: string
  color: string
}

type FlowEdgeData = {
  particles: Particle[]
  sequenceIndex: number
  sequenceLength: number
  animationEpoch: number
  onAttributeEffect: (owner: string, attribute: string, effect: 'emit' | 'impact') => void
  onHover: (hovered: boolean) => void
}

const props = defineProps<{
  entities: Entity[]
  selection: RelationshipSelection
}>()

const flowElement = useTemplateRef<HTMLElement>('flowElement')

const emit = defineEmits<{
  back: []
  selectEntity: [entityName: string]
  selectAttribute: [owner: string, attribute: string]
}>()

const relationshipEdges = computed<FieldEdge[]>(() => {
  const edges: FieldEdge[] = []

  for (const entity of props.entities) {
    for (const [sourceAttribute, value] of Object.entries(entity.attributes ?? {})) {
      for (const relationship of value?.relationships ?? []) {
        if (!relationship.name) continue

        const targetAttribute = relationship.attribute || sourceAttribute
        edges.push({
          sourceOwner: entity.name,
          sourceAttribute,
          targetOwner: relationship.name,
          targetAttribute,
          description: relationship.description
        })
      }
    }
  }

  return edges
})

const fieldId = (owner: string, attribute: string) => JSON.stringify([owner, attribute])
const selectionKey = computed(() =>
  JSON.stringify([props.selection.owner, props.selection.attribute])
)
const entityId = (owner: string) => `entity:${owner}`
const edgeId = (edge: FieldEdge) =>
  JSON.stringify([edge.sourceOwner, edge.sourceAttribute, edge.targetOwner, edge.targetAttribute])

const particleColors = ['#e4572e', '#3a86ff', '#8338ec', '#2a9d8f', '#f4a261']
const colorForAttribute = (attribute: string) => {
  let hash = 0
  for (const character of attribute) {
    hash = (hash * 31 + character.charCodeAt(0)) | 0
  }
  return particleColors[Math.abs(hash) % particleColors.length]
}

const hoveredFieldId = ref<string | null>(null)
const animationEpoch = ref(0)
const attributeElements = new Map<string, HTMLDivElement>()
const attributeEffectTimers = new Map<string, number>()

const triggerAttributeEffect = (owner: string, attribute: string, effect: 'emit' | 'impact') => {
  const key = `${fieldId(owner, attribute)}:${effect}`
  const element = attributeElements.get(fieldId(owner, attribute))
  if (!element) return

  element.classList.remove('is-emitting', 'is-impacting')
  const previousTimer = attributeEffectTimers.get(key)
  if (previousTimer !== undefined) {
    window.clearTimeout(previousTimer)
  }

  void element.offsetWidth
  element.classList.add(effect === 'emit' ? 'is-emitting' : 'is-impacting')

  const timer = window.setTimeout(
    () => {
      element.classList.remove('is-emitting', 'is-impacting')
      attributeEffectTimers.delete(key)
    },
    effect === 'emit' ? 225 : 325
  )

  attributeEffectTimers.set(key, timer)
}

onBeforeUnmount(() => {
  for (const timer of attributeEffectTimers.values()) {
    window.clearTimeout(timer)
  }
  attributeEffectTimers.clear()
  attributeElements.clear()
})

const graph = computed(() => {
  const rootOwner = props.selection.owner
  const rootAttribute = props.selection.attribute
  const rootFieldId = fieldId(rootOwner, rootAttribute)
  const incoming = new Map<string, FieldEdge[]>()
  const outgoing = new Map<string, FieldEdge[]>()

  for (const edge of relationshipEdges.value) {
    const sourceId = fieldId(edge.sourceOwner, edge.sourceAttribute)
    const targetId = fieldId(edge.targetOwner, edge.targetAttribute)
    const incomingEdges = incoming.get(targetId) ?? []
    incomingEdges.push(edge)
    incoming.set(targetId, incomingEdges)

    const outgoingEdges = outgoing.get(sourceId) ?? []
    outgoingEdges.push(edge)
    outgoing.set(sourceId, outgoingEdges)
  }

  const visibleOwners = new Set<string>([rootOwner])
  const visibleEdges = new Map<string, FieldEdge>()

  const collect = (direction: 'upstream' | 'downstream') => {
    const queue = [rootFieldId]
    const visited = new Set<string>()

    while (queue.length) {
      const currentFieldId = queue.shift()!
      if (visited.has(currentFieldId)) continue
      visited.add(currentFieldId)

      const edges =
        direction === 'upstream'
          ? (incoming.get(currentFieldId) ?? [])
          : (outgoing.get(currentFieldId) ?? [])

      for (const edge of edges) {
        visibleEdges.set(edgeId(edge), edge)
        visibleOwners.add(edge.sourceOwner)
        visibleOwners.add(edge.targetOwner)

        const sourceId = fieldId(edge.sourceOwner, edge.sourceAttribute)
        const targetId = fieldId(edge.targetOwner, edge.targetAttribute)

        const nextFieldId = direction === 'upstream' ? sourceId : targetId
        if (!visited.has(nextFieldId)) queue.push(nextFieldId)
      }
    }
  }

  collect('upstream')
  collect('downstream')

  const depthByOwner = new Map<string, number>([[rootOwner, 0]])
  const assignDepth = (owner: string, depth: number) => {
    const previous = depthByOwner.get(owner)
    if (previous === undefined || Math.abs(depth) < Math.abs(previous)) {
      depthByOwner.set(owner, depth)
    }
  }

  const assignLineageDepths = (direction: 'upstream' | 'downstream') => {
    const queue: Array<{ fieldId: string; depth: number }> = [{ fieldId: rootFieldId, depth: 0 }]
    const visited = new Set<string>()

    while (queue.length) {
      const current = queue.shift()!
      const visitKey = `${direction}:${current.fieldId}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)

      const edges =
        direction === 'upstream'
          ? (incoming.get(current.fieldId) ?? [])
          : (outgoing.get(current.fieldId) ?? [])

      for (const edge of edges) {
        if (direction === 'upstream') {
          assignDepth(edge.sourceOwner, -(current.depth + 1))
          queue.push({
            fieldId: fieldId(edge.sourceOwner, edge.sourceAttribute),
            depth: current.depth + 1
          })
        } else {
          assignDepth(edge.targetOwner, current.depth + 1)
          queue.push({
            fieldId: fieldId(edge.targetOwner, edge.targetAttribute),
            depth: current.depth + 1
          })
        }
      }
    }
  }

  assignLineageDepths('upstream')
  assignLineageDepths('downstream')

  const ownersByDepth = new Map<number, string[]>()
  for (const owner of visibleOwners) {
    const depth = depthByOwner.get(owner) ?? 0
    const owners = ownersByDepth.get(depth) ?? []
    owners.push(owner)
    ownersByDepth.set(depth, owners)
  }

  const sortedDepths = [...ownersByDepth.keys()].sort((a, b) => a - b)
  const attributesByVisibleOwner = new Map<string, Set<string>>()
  for (const edge of visibleEdges.values()) {
    const sourceAttributes = attributesByVisibleOwner.get(edge.sourceOwner) ?? new Set<string>()
    sourceAttributes.add(edge.sourceAttribute)
    attributesByVisibleOwner.set(edge.sourceOwner, sourceAttributes)

    const targetAttributes = attributesByVisibleOwner.get(edge.targetOwner) ?? new Set<string>()
    targetAttributes.add(edge.targetAttribute)
    attributesByVisibleOwner.set(edge.targetOwner, targetAttributes)
  }
  const rootAttributes = attributesByVisibleOwner.get(rootOwner) ?? new Set<string>()
  rootAttributes.add(rootAttribute)
  attributesByVisibleOwner.set(rootOwner, rootAttributes)
  const sortedAttributesByOwner = new Map(
    [...attributesByVisibleOwner].map(([owner, attributes]) => [
      owner,
      [...attributes].sort((a, b) => a.localeCompare(b))
    ])
  )

  const hoverFields = new Set<string>()
  const hoverOwners = new Set<string>()
  const hoverEdges = new Set<string>()
  const hoverDepthByOwner = new Map<string, number>()

  if (hoveredFieldId.value) {
    const assignHoverDepth = (owner: string, depth: number) => {
      const previous = hoverDepthByOwner.get(owner)
      if (previous === undefined || Math.abs(depth) < Math.abs(previous)) {
        hoverDepthByOwner.set(owner, depth)
      }
    }

    const collectHoverLineage = (direction: 'upstream' | 'downstream') => {
      const queue: Array<{ fieldId: string; depth: number }> = [
        { fieldId: hoveredFieldId.value!, depth: 0 }
      ]
      const visited = new Set<string>()

      while (queue.length) {
        const current = queue.shift()!
        const currentFieldId = current.fieldId
        if (visited.has(currentFieldId)) continue
        visited.add(currentFieldId)
        hoverFields.add(currentFieldId)

        const [owner] = JSON.parse(currentFieldId) as [string, string]
        hoverOwners.add(owner)
        assignHoverDepth(owner, direction === 'upstream' ? -current.depth : current.depth)

        const edges =
          direction === 'upstream'
            ? (incoming.get(currentFieldId) ?? [])
            : (outgoing.get(currentFieldId) ?? [])

        for (const edge of edges) {
          hoverEdges.add(edgeId(edge))
          hoverOwners.add(edge.sourceOwner)
          hoverOwners.add(edge.targetOwner)

          const nextFieldId =
            direction === 'upstream'
              ? fieldId(edge.sourceOwner, edge.sourceAttribute)
              : fieldId(edge.targetOwner, edge.targetAttribute)

          if (!visited.has(nextFieldId)) {
            queue.push({ fieldId: nextFieldId, depth: current.depth + 1 })
          }
        }
      }
    }

    collectHoverLineage('upstream')
    collectHoverLineage('downstream')
  }

  const rowHeights = sortedDepths.map((depth) => {
    const owners = ownersByDepth.get(depth) ?? []
    return Math.max(
      ...owners.map((owner) => 34 + (attributesByVisibleOwner.get(owner)?.size ?? 0) * 30)
    )
  })
  const yByDepth = new Map<number, number>()
  let y = 40
  sortedDepths.forEach((depth, index) => {
    yByDepth.set(depth, y)
    y += rowHeights[index] + 110
  })

  const nodes: Node<EntityCardData>[] = []
  for (const depth of sortedDepths) {
    const owners = (ownersByDepth.get(depth) ?? []).sort((a, b) => a.localeCompare(b))
    owners.forEach((owner, index) => {
      const attributes = [...(sortedAttributesByOwner.get(owner) ?? [])].map((attribute) => ({
        name: attribute,
        opacity:
          !hoveredFieldId.value ||
          !hoverOwners.has(owner) ||
          hoverFields.has(fieldId(owner, attribute))
            ? 1
            : 0.2,
        hovered: hoveredFieldId.value === fieldId(owner, attribute)
      }))
      const nodeWidth = 210
      const x = (index - (owners.length - 1) / 2) * (nodeWidth + 100)
      const ownerOpacity = !hoveredFieldId.value || hoverOwners.has(owner) ? 1 : 0.2

      nodes.push({
        id: entityId(owner),
        type: 'entityCard',
        position: { x, y: yByDepth.get(depth) ?? 40 },
        data: {
          name: owner,
          hasIncoming: [...visibleEdges.values()].some((edge) => edge.targetOwner === owner),
          hasOutgoing: [...visibleEdges.values()].some((edge) => edge.sourceOwner === owner),
          attributes,
          selectedAttribute: owner === rootOwner ? rootAttribute : '',
          opacity: ownerOpacity,
          onAttributeEnter: (attribute) => {
            const nextFieldId = fieldId(owner, attribute)
            if (hoveredFieldId.value !== nextFieldId) {
              hoveredFieldId.value = nextFieldId
              animationEpoch.value = performance.now()
            }
          },
          onAttributeLeave: () => {
            if (hoveredFieldId.value) {
              hoveredFieldId.value = null
              animationEpoch.value = performance.now()
            }
          },
          onEntityClick: () => emit('selectEntity', owner),
          onAttributeClick: (attribute) => emit('selectAttribute', owner, attribute)
        },
        draggable: true,
        selectable: false,
        sourcePosition: Position.Bottom,
        targetPosition: Position.Top,
        style: { width: `${nodeWidth}px` }
      })
    })
  }

  const edgeByEntityPair = new Map<
    string,
    { edge: FieldEdge; relatedToHover: boolean; relations: FieldEdge[] }
  >()
  for (const edge of visibleEdges.values()) {
    const pairKey = JSON.stringify([edge.sourceOwner, edge.targetOwner])
    const existing = edgeByEntityPair.get(pairKey)
    if (existing) {
      existing.relatedToHover ||= hoverEdges.has(edgeId(edge))
      existing.relations.push(edge)
    } else {
      edgeByEntityPair.set(pairKey, {
        edge,
        relatedToHover: hoverEdges.has(edgeId(edge)),
        relations: [edge]
      })
    }
  }

  const animationDepths = hoveredFieldId.value ? hoverDepthByOwner : depthByOwner
  const activePairs = [...edgeByEntityPair.entries()].filter(
    ([, pair]) => !hoveredFieldId.value || pair.relatedToHover
  )
  const depthWaves = [
    ...new Set(activePairs.map(([, pair]) => animationDepths.get(pair.edge.sourceOwner) ?? 0))
  ].sort((a, b) => a - b)
  const waveIndexByDepth = new Map(depthWaves.map((depth, index) => [depth, index]))
  const scheduleIndexByPair = new Map(
    activePairs.map(([pairKey, pair]) => [
      pairKey,
      waveIndexByDepth.get(animationDepths.get(pair.edge.sourceOwner) ?? 0) ?? -1
    ])
  )

  const edges: Edge[] = [...edgeByEntityPair.entries()].map(
    ([pairKey, { edge, relatedToHover, relations }]) => {
      const sourceAttributes = sortedAttributesByOwner.get(edge.sourceOwner) ?? []
      const targetAttributes = sortedAttributesByOwner.get(edge.targetOwner) ?? []
      const animationRelations =
        hoveredFieldId.value && relatedToHover
          ? relations.filter((relation) => hoverEdges.has(edgeId(relation)))
          : relations
      const particles = animationRelations.map((relation) => ({
        sourceOwner: relation.sourceOwner,
        sourceAttributeIndex: sourceAttributes.indexOf(relation.sourceAttribute),
        sourceAttributeCount: sourceAttributes.length,
        targetOwner: relation.targetOwner,
        targetAttributeIndex: targetAttributes.indexOf(relation.targetAttribute),
        sourceAttribute: relation.sourceAttribute,
        targetAttribute: relation.targetAttribute,
        color: colorForAttribute(relation.sourceAttribute)
      }))

      return {
        id: pairKey,
        source: entityId(edge.sourceOwner),
        sourceHandle: 'out',
        target: entityId(edge.targetOwner),
        targetHandle: 'in',
        type: 'animatedFlow',
        markerEnd: MarkerType.ArrowClosed,
        pathOptions: {
          borderRadius: 10,
          offset: 24
        },
        style: {
          stroke: '#999',
          strokeWidth: 1.4,
          strokeDasharray: '5 4',
          opacity: !hoveredFieldId.value || relatedToHover ? 1 : 0.2
        },
        data: {
          particles,
          sequenceIndex: scheduleIndexByPair.get(pairKey) ?? -1,
          sequenceLength: depthWaves.length,
          animationEpoch: animationEpoch.value,
          onAttributeEffect: triggerAttributeEffect,
          onHover: (hovered) => {
            flowEdges.value = flowEdges.value.map((currentEdge) =>
              currentEdge.id === pairKey
                ? {
                    ...currentEdge,
                    markerEnd: hovered
                      ? { type: MarkerType.ArrowClosed, color: 'var(--color-primary)' }
                      : MarkerType.ArrowClosed
                  }
                : currentEdge
            )
          }
        } satisfies FlowEdgeData
      }
    }
  )

  return { nodes, edges }
})

const flowNodes = shallowRef<Node<EntityCardData>[]>([])
const flowEdges = shallowRef<Edge[]>([])
let currentSelectionKey = selectionKey.value

watch(
  graph,
  ({ nodes, edges }) => {
    const sameSelection = currentSelectionKey === selectionKey.value
    const previousPositions = sameSelection
      ? new Map(flowNodes.value.map((node) => [node.id, node.position] as const))
      : new Map<string, Node<EntityCardData>['position']>()

    currentSelectionKey = selectionKey.value
    flowNodes.value = nodes.map((node) => ({
      ...node,
      position: previousPositions.get(node.id) ?? node.position
    }))
    flowEdges.value = edges
  },
  { immediate: true }
)

const EntityCardNode = defineComponent({
  name: 'EntityCardNode',
  props: {
    data: {
      type: Object as PropType<EntityCardData>,
      required: true
    }
  },
  setup(nodeProps) {
    return () =>
      h(
        'div',
        {
          class: 'entity-card',
          style: { opacity: nodeProps.data.opacity },
          onClick: nodeProps.data.onEntityClick
        },
        [
          ...(nodeProps.data.hasIncoming
            ? [
                h(Handle, {
                  id: 'in',
                  type: 'target',
                  position: Position.Top
                })
              ]
            : []),
          h(
            'div',
            {
              class: 'entity-card__title'
            },
            nodeProps.data.name
          ),
          ...nodeProps.data.attributes.map((attribute, index) => {
            return h(
              'div',
              {
                class: [
                  {
                    'entity-card__attribute--last': index === nodeProps.data.attributes.length - 1,
                    'entity-card__attribute--selected':
                      attribute.name === nodeProps.data.selectedAttribute,
                    'entity-card__attribute--hovered': attribute.hovered
                  },
                  'entity-card__attribute'
                ],
                key: attribute.name,
                style: { opacity: attribute.opacity },
                ref: (element: unknown) => {
                  const key = fieldId(nodeProps.data.name, attribute.name)
                  if (element instanceof HTMLDivElement) {
                    attributeElements.set(key, element)
                  } else {
                    attributeElements.delete(key)
                  }
                },
                onMouseenter: () => nodeProps.data.onAttributeEnter(attribute.name),
                onMouseleave: nodeProps.data.onAttributeLeave,
                onClick: (event: MouseEvent) => {
                  event.stopPropagation()
                  nodeProps.data.onAttributeClick(attribute.name)
                }
              },
              [h('span', attribute.name)]
            )
          }),
          ...(nodeProps.data.hasOutgoing
            ? [
                h(Handle, {
                  id: 'out',
                  type: 'source',
                  position: Position.Bottom
                })
              ]
            : [])
        ]
      )
  }
})

const AnimatedFlowEdge = defineComponent({
  name: 'AnimatedFlowEdge',
  props: {
    id: { type: String, required: true },
    sourceX: { type: Number, required: true },
    sourceY: { type: Number, required: true },
    targetX: { type: Number, required: true },
    targetY: { type: Number, required: true },
    sourcePosition: {
      type: String as PropType<Position>,
      default: Position.Bottom
    },
    targetPosition: {
      type: String as PropType<Position>,
      default: Position.Top
    },
    markerEnd: String,
    style: Object as PropType<Record<string, string | number>>,
    interactionWidth: { type: Number, default: 24 },
    data: {
      type: Object as PropType<FlowEdgeData>,
      required: true
    }
  },
  setup(edgeProps) {
    const measuredPath = shallowRef<SVGPathElement | null>(null)
    const particleElements = new Map<number, HTMLDivElement>()
    const mergedParticle = shallowRef<HTMLDivElement | null>(null)
    let frameId = 0
    let cachedPathData = ''
    let cachedPathLength = 0
    let emittedCycle = -1
    let impactedCycle = -1
    let observedEpoch = edgeProps.data.animationEpoch

    const updateParticles = (time: number) => {
      if (observedEpoch !== edgeProps.data.animationEpoch) {
        observedEpoch = edgeProps.data.animationEpoch
        emittedCycle = -1
        impactedCycle = -1
      }

      const particles = edgeProps.data.particles
      const emitDuration = 150
      const convergeDuration = 350
      const mergeDuration = 125
      const edgeDuration = 450
      const distributeDuration = 350
      const convergeStart = emitDuration
      const mergeStart = convergeStart + convergeDuration
      const edgeStart = mergeStart + mergeDuration
      const distributeStart = edgeStart + edgeDuration
      const cycleDuration = distributeStart + distributeDuration
      const sequenceLength = Math.max(edgeProps.data.sequenceLength, 1)
      const sequenceDuration = cycleDuration * sequenceLength
      const elapsedSinceEpoch = Math.max(0, time - edgeProps.data.animationEpoch)
      const loopIndex = Math.floor(elapsedSinceEpoch / sequenceDuration)
      const elapsedInSequence = elapsedSinceEpoch % sequenceDuration
      const activeSequenceIndex = Math.floor(elapsedInSequence / cycleDuration)
      const elapsed = elapsedInSequence % cycleDuration
      const isActive = edgeProps.data.sequenceIndex === activeSequenceIndex

      const hideParticle = (element: HTMLDivElement | undefined) => {
        if (element) {
          element.style.display = 'none'
        }
      }

      const showParticle = (element: HTMLDivElement | undefined, x: number, y: number) => {
        if (!element) return
        element.style.display = 'block'
        element.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`
      }

      if (!isActive || edgeProps.data.sequenceIndex < 0 || !particles.length) {
        particleElements.forEach(hideParticle)
        hideParticle(mergedParticle.value ?? undefined)
      } else if (elapsed < convergeStart) {
        if (emittedCycle !== loopIndex) {
          emittedCycle = loopIndex
          for (const attribute of new Set(particles.map((particle) => particle.sourceAttribute))) {
            const particle = particles.find((item) => item.sourceAttribute === attribute)
            if (!particle) continue
            edgeProps.data.onAttributeEffect(particle.sourceOwner, attribute, 'emit')
          }
        }
        hideParticle(mergedParticle.value ?? undefined)

        particles.forEach((particle, index) => {
          const labelY =
            edgeProps.sourceY -
            (particle.sourceAttributeCount - particle.sourceAttributeIndex - 0.5) * 30
          const xOffset = (index - (particles.length - 1) / 2) * 9
          showParticle(particleElements.get(index), edgeProps.sourceX + xOffset, labelY)
        })
      } else if (elapsed < mergeStart) {
        hideParticle(mergedParticle.value ?? undefined)
        const progress = (elapsed - convergeStart) / convergeDuration
        const destinationX = edgeProps.sourceX
        const destinationY = edgeProps.sourceY

        particles.forEach((particle, index) => {
          const labelY =
            edgeProps.sourceY -
            (particle.sourceAttributeCount - particle.sourceAttributeIndex - 0.5) * 30
          const startX = edgeProps.sourceX + (index - (particles.length - 1) / 2) * 9
          const controlX = (startX + destinationX) / 2
          const controlY = Math.min(labelY, destinationY) - 24
          const inverse = 1 - progress
          const x =
            inverse * inverse * startX +
            2 * inverse * progress * controlX +
            progress * progress * destinationX
          const y =
            inverse * inverse * labelY +
            2 * inverse * progress * controlY +
            progress * progress * destinationY
          showParticle(particleElements.get(index), x, y)
        })
      } else if (elapsed < edgeStart) {
        particleElements.forEach(hideParticle)
        showParticle(mergedParticle.value ?? undefined, edgeProps.sourceX, edgeProps.sourceY)
      } else if (elapsed < distributeStart) {
        particleElements.forEach(hideParticle)
        const rawProgress = (elapsed - edgeStart) / edgeDuration
        const progress = rawProgress * rawProgress
        const path = measuredPath.value
        const pathData = path?.getAttribute('d') ?? ''
        if (path && pathData !== cachedPathData) {
          cachedPathData = pathData
          cachedPathLength = path.getTotalLength()
        }
        const point =
          path && cachedPathLength > 0 ? path.getPointAtLength(cachedPathLength * progress) : null
        if (point) {
          showParticle(mergedParticle.value ?? undefined, point.x, point.y)
        } else {
          hideParticle(mergedParticle.value ?? undefined)
        }
      } else {
        if (impactedCycle !== loopIndex) {
          impactedCycle = loopIndex
          const targetAttributes = new Map(
            particles.map((particle) => [
              fieldId(particle.targetOwner, particle.targetAttribute),
              particle
            ])
          )
          for (const particle of targetAttributes.values()) {
            edgeProps.data.onAttributeEffect(
              particle.targetOwner,
              particle.targetAttribute,
              'impact'
            )
          }
        }
        hideParticle(mergedParticle.value ?? undefined)
        const progress = (elapsed - distributeStart) / distributeDuration

        particles.forEach((particle, index) => {
          const targetX = edgeProps.targetX
          const targetAttributeY = edgeProps.targetY + 34 + particle.targetAttributeIndex * 30 + 15
          const startX = edgeProps.targetX + (index - (particles.length - 1) / 2) * 9
          showParticle(
            particleElements.get(index),
            startX + (targetX - startX) * progress,
            edgeProps.targetY + (targetAttributeY - edgeProps.targetY) * progress
          )
        })
      }

      frameId = requestAnimationFrame(updateParticles)
    }

    onMounted(() => {
      frameId = requestAnimationFrame(updateParticles)
    })

    onBeforeUnmount(() => {
      cancelAnimationFrame(frameId)
    })

    return () => {
      const [path] = getSmoothStepPath({
        sourceX: edgeProps.sourceX,
        sourceY: edgeProps.sourceY,
        sourcePosition: edgeProps.sourcePosition,
        targetX: edgeProps.targetX,
        targetY: edgeProps.targetY,
        targetPosition: edgeProps.targetPosition,
        borderRadius: 10,
        offset: 24
      })
      const { opacity = 1, ...lineStyle } = edgeProps.style ?? {}

      return h(
        'g',
        {
          opacity,
          onMouseenter: () => edgeProps.data.onHover(true),
          onMouseleave: () => edgeProps.data.onHover(false)
        },
        [
          h(BaseEdge, {
            path,
            markerEnd: edgeProps.markerEnd,
            interactionWidth: edgeProps.interactionWidth,
            style: lineStyle
          }),
          h('path', {
            d: path,
            ref: (element: unknown) => {
              measuredPath.value = element instanceof SVGPathElement ? element : null
            },
            visibility: 'hidden'
          }),
          h(EdgeLabelRenderer, null, {
            default: () => [
              ...edgeProps.data.particles.map((particle, index) =>
                h('div', {
                  key: `${edgeProps.id}:particle:${index}`,
                  class: 'lineage-particle',
                  style: {
                    display: 'none',
                    width: '9px',
                    height: '9px',
                    backgroundColor: particle.color
                  },
                  ref: (element: unknown) => {
                    if (element instanceof HTMLDivElement) {
                      particleElements.set(index, element)
                    } else {
                      particleElements.delete(index)
                    }
                  }
                })
              ),
              h('div', {
                class: 'lineage-particle lineage-particle--merged',
                style: {
                  display: 'none',
                  width: '13px',
                  height: '13px',
                  backgroundColor: edgeProps.data.particles[0]?.color ?? '#3a86ff'
                },
                ref: (element: unknown) => {
                  mergedParticle.value = element instanceof HTMLDivElement ? element : null
                }
              })
            ]
          })
        ]
      )
    }
  }
})

const nodeTypes: NodeTypesObject = {
  entityCard: EntityCardNode as NodeTypesObject['entityCard']
}

const edgeTypes: EdgeTypesObject = {
  animatedFlow: AnimatedFlowEdge as EdgeTypesObject['animatedFlow']
}

onMounted(() => {
  animationEpoch.value = performance.now()
})

const onPaneReady = async (instance: { fitView: (options?: object) => void }) => {
  await nextTick()
  animationEpoch.value = performance.now()
  instance.fitView({ padding: 0.18 })
}

async function getDataURL(): Promise<string> {
  const element = flowElement.value
  if (!element) {
    throw new Error('The data lineage canvas is not mounted.')
  }

  const bounds = element.getBoundingClientRect()
  const width = Math.ceil(bounds.width)
  const height = Math.ceil(bounds.height)
  if (width <= 0 || height <= 0) {
    throw new Error('The data lineage canvas has no visible size.')
  }

  const clone = element.cloneNode(true) as HTMLElement
  const copyComputedStyles = (source: any, target: any) => {
    const computedStyle = window.getComputedStyle(source)
    let styleText = ''
    for (let index = 0; index < computedStyle.length; index += 1) {
      const property = computedStyle[index]
      styleText += `${property}:${computedStyle.getPropertyValue(property)};`
    }
    target.setAttribute('style', styleText)

    const sourceChildren = [...source.children]
    const targetChildren = [...target.children]
    sourceChildren.forEach((sourceChild, index) => {
      const targetChild = targetChildren[index]
      if (targetChild) copyComputedStyles(sourceChild, targetChild)
    })
  }

  copyComputedStyles(element, clone)
  clone.style.width = `${width}px`
  clone.style.height = `${height}px`
  clone.style.overflow = 'hidden'

  const markup = new XMLSerializer().serializeToString(clone)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">${markup}</div></foreignObject></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

defineExpose({ getDataURL })
</script>

<template>
  <section ref="flowElement" class="lineage-view">
    <VueFlow
      :key="selectionKey"
      v-model:nodes="flowNodes"
      v-model:edges="flowEdges"
      :node-types="nodeTypes"
      :edge-types="edgeTypes"
      :nodes-draggable="true"
      :nodes-connectable="false"
      :elements-selectable="false"
      :pan-on-drag="true"
      :zoom-on-scroll="true"
      :min-zoom="0.2"
      :max-zoom="2"
      fit-view-on-init
      @pane-ready="onPaneReady"
    />
  </section>
</template>

<style lang="scss" scoped>
@use 'theme/variables' as *;

.lineage-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 420px;

  :deep(.vue-flow) {
    flex: 1;
    min-height: 0;
    background: var(--color-background);
  }

  :deep(.vue-flow__edge-path) {
    stroke-linecap: round;
  }

  :deep(.vue-flow__edge:hover) {
    z-index: 1000;
  }

  :deep(.vue-flow__edge:hover .vue-flow__edge-path) {
    stroke: var(--color-primary) !important;
  }

  :deep(.lineage-particle) {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 20;
    border: 1px solid #fff;
    border-radius: 50%;
    box-shadow: 0 1px 4px rgb(0 0 0 / 35%);
    pointer-events: none;
    will-change: transform;
  }

  :deep(.lineage-particle--merged) {
    box-shadow: 0 1px 6px rgb(0 0 0 / 45%);
  }

  :deep(.vue-flow__edge-textbg) {
    fill: #fff;
  }

  :deep(.entity-card) {
    width: 210px;
    overflow: visible;
    border-radius: 6px;
    border: 1px solid var(--color-border);
    background: var(--color-background);
    box-shadow: 5px 5px 20px rgba(0, 0, 0, 0.05);
    transition:
      box-shadow 0.3s ease,
      transform 0.3s ease;

    &:hover {
      border: 1px solid var(--color-background);
      box-shadow: 5px 10px 20px rgba(0, 0, 0, 0.15);
      transform: translateY(-3px);
    }

    .entity-card__title {
      border-radius: 6px 6px 0 0;
      background: var(--color-background-mute);
      font-size: var(--font-size);
      color: var(--color-heading);
      padding: 3px 10px;
      text-align: center;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .entity-card__attribute {
      position: relative;
      height: 30px;
      padding: 0 10px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      border-bottom: 1px solid var(--color-border);
      line-height: 30px;
      cursor: pointer;

      &--last {
        border-radius: 0 0 6px 6px;
        border-bottom: none;
      }

      &--selected {
        background: var(--color-primary);
        color: #fff !important;
      }

      &--hovered {
        outline: 1px solid var(--color-primary);
        outline-offset: -1px;
        color: var(--color-primary);
      }

      &.is-emitting {
        z-index: 2;
        animation: attribute-emitting 225ms ease-out;
      }

      &.is-impacting {
        z-index: 2;
        animation: attribute-impact 160ms ease-out;

        &::after {
          position: absolute;
          inset: 3px 4px;
          border: 1px solid rgba(99, 99, 99, 0.2);
          border-radius: 3px;
          content: '';
          pointer-events: none;
          animation: attribute-ripple 325ms ease-out both;
        }
      }
    }
  }
}

@keyframes attribute-emitting {
  0% {
    box-shadow: 0 0 0 0 rgb(99 99 99 / 0%);
  }
  35% {
    box-shadow: 0 0 0 3px rgb(99 99 99 / 30%);
  }
  100% {
    box-shadow: 0 0 0 0 rgb(99 99 99 / 0%);
  }
}

@keyframes attribute-impact {
  0%,
  100% {
    transform: translateX(0);
  }
  30% {
    transform: translateX(-3px);
  }
  65% {
    transform: translateX(2px);
  }
}

@keyframes attribute-ripple {
  0% {
    opacity: 0.75;
    transform: scale(0.92);
  }
  100% {
    opacity: 0;
    transform: scale(1.12);
  }
}
</style>
