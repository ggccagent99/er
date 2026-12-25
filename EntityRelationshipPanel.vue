<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  ref,
  useTemplateRef,
  watch
} from 'vue'
import {
  ArrowLeft,
  Star,
  Refrigerator,
  Search,
  List,
  ArrowRight,
  Camera,
  ArrowDown
} from '@element-plus/icons-vue'
import {
  ElButton,
  ElInput,
  ElIcon,
  ElTag,
  ElTree,
  ElEmpty,
  ElScrollbar,
  ElStatistic,
  ElRow,
  ElCol
} from 'element-plus'
import { IconTree, IconAttribute } from 'icons'
import { useI18n } from 'vue-i18n'

type Relationship = {
  name: string
  attribute?: string
  description?: string
}

type AttributeValue = {
  data_type?: string
  description?: string
  expressions?: string
  relationships?: Relationship[]
} | null

type Entity = {
  name: string
  description?: string
  attributes?: Record<string, AttributeValue>
}

type RelationshipAttribute = {
  name: string
  value: Relationship
}

type TreeItem = {
  id: string
  kind: 'entity' | 'relationship'
  label: string
  description?: string
  owner?: string
  attribute?: string
  relationship?: Relationship
  children?: TreeItem[]
}

type Mode = 'global' | 'entity' | 'relationship'

const props = defineProps<{
  entities: Entity[]
  mode: Mode
  activeEntityName: string
  activeRelationship: {
    owner: string
    attribute: string
    relationship: Relationship
  } | null
}>()

const emit = defineEmits<{
  selectEntity: [entityName: string]
  selectRelationship: [owner: string, attribute: string, relationship: Relationship]
  selectAttribute: [owner: string, attribute: string]
  showGlobal: []
  screenshot: []
}>()

const { t } = useI18n()
const panelSetupStartedAt = performance.now()
const panelVisible = ref(true)
const panelElement = useTemplateRef<HTMLElement>('panel')
const panelPosition = ref<{ left: number; top: number } | null>(null)
const panelDragging = ref(false)
const searchText = ref('')
const visibles = ref({ entityAttributes: true })
const expandedEntityName = ref<string>()

let dragOffset = { x: 0, y: 0 }
let activePointerId: number | null = null
let pendingPanelUpdate: { startedAt: number; id: number; reason: string } | null = null
let panelUpdateId = 0
let panelPaintFrame = 0

watch(
  () =>
    [
      props.entities,
      props.mode,
      props.activeEntityName,
      props.activeRelationship
    ] as const,
  ([entities], [previousEntities]) => {
    pendingPanelUpdate = {
      startedAt: performance.now(),
      id: ++panelUpdateId,
      reason: entities !== previousEntities ? 'metadata' : 'selection'
    }
  },
  { flush: 'sync' }
)

onMounted(() => {
  console.info('[ER performance] panel initial DOM mounted', {
    durationMs: Number((performance.now() - panelSetupStartedAt).toFixed(1)),
    entityCount: props.entities.length,
    renderedEntityCount: panelElement.value?.querySelectorAll('.global-entity').length ?? 0,
    renderedAttributeCount: panelElement.value?.querySelectorAll('.attribute').length ?? 0,
    renderedTreeNodeCount: panelElement.value?.querySelectorAll('.el-tree-node').length ?? 0
  })

  requestAnimationFrame(() => {
    console.info('[ER performance] panel initial frame presented', {
      durationMs: Number((performance.now() - panelSetupStartedAt).toFixed(1))
    })
  })
})

onUpdated(() => {
  const update = pendingPanelUpdate

  if (!update) {
    return
  }

  pendingPanelUpdate = null
  const patchedAt = performance.now()
  console.info('[ER performance] panel DOM patched', {
    reason: update.reason,
    durationMs: Number((patchedAt - update.startedAt).toFixed(1)),
    renderedEntityCount: panelElement.value?.querySelectorAll('.global-entity').length ?? 0,
    renderedAttributeCount: panelElement.value?.querySelectorAll('.attribute').length ?? 0,
    renderedTreeNodeCount: panelElement.value?.querySelectorAll('.el-tree-node').length ?? 0
  })

  void nextTick(() => {
    panelPaintFrame = requestAnimationFrame(() => {
      panelPaintFrame = requestAnimationFrame(() => {
        if (update.id === panelUpdateId) {
          console.info('[ER performance] panel frame presented', {
            reason: update.reason,
            durationMs: Number((performance.now() - update.startedAt).toFixed(1))
          })
        }
      })
    })
  })
})

const panelStyle = computed(() =>
  panelPosition.value
    ? {
        left: `${panelPosition.value.left}px`,
        top: `${panelPosition.value.top}px`,
        right: 'auto'
      }
    : undefined
)

function startPanelDrag(event: PointerEvent) {
  if (event.button !== 0 || !panelElement.value) return

  const target = event.target
  if (
    target instanceof Element &&
    target.closest('button, input, textarea, .el-input, .el-button')
  ) {
    return
  }

  const bounds = panelElement.value.getBoundingClientRect()
  const parentBounds = panelElement.value.offsetParent?.getBoundingClientRect()
  const parentLeft = parentBounds?.left ?? 0
  const parentTop = parentBounds?.top ?? 0
  panelPosition.value = { left: bounds.left - parentLeft, top: bounds.top - parentTop }
  dragOffset = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  activePointerId = event.pointerId
  panelDragging.value = true
  window.addEventListener('pointermove', movePanel)
  window.addEventListener('pointerup', stopPanelDrag)
  window.addEventListener('pointercancel', stopPanelDrag)
  event.preventDefault()
}

function movePanel(event: PointerEvent) {
  if (!panelDragging.value || event.pointerId !== activePointerId || !panelElement.value) {
    return
  }

  const bounds = panelElement.value.getBoundingClientRect()
  const parentBounds = panelElement.value.offsetParent?.getBoundingClientRect()
  const parentLeft = parentBounds?.left ?? 0
  const parentTop = parentBounds?.top ?? 0
  const parentWidth = panelElement.value.offsetParent?.clientWidth ?? window.innerWidth
  const parentHeight = panelElement.value.offsetParent?.clientHeight ?? window.innerHeight

  panelPosition.value = {
    left: Math.max(
      0,
      Math.min(parentWidth - bounds.width, event.clientX - parentLeft - dragOffset.x)
    ),
    top: Math.max(
      0,
      Math.min(parentHeight - bounds.height, event.clientY - parentTop - dragOffset.y)
    )
  }
}

function stopPanelDrag(event: PointerEvent) {
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  panelDragging.value = false
  activePointerId = null
  window.removeEventListener('pointermove', movePanel)
  window.removeEventListener('pointerup', stopPanelDrag)
  window.removeEventListener('pointercancel', stopPanelDrag)
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', movePanel)
  window.removeEventListener('pointerup', stopPanelDrag)
  window.removeEventListener('pointercancel', stopPanelDrag)
  cancelAnimationFrame(panelPaintFrame)
})

const entityByName = computed(() => {
  const map = new Map<string, Entity>()
  for (const entity of props.entities) map.set(entity.name, entity)
  return map
})

const allEntityNames = computed(() => {
  const names = new Set<string>()
  for (const entity of props.entities) {
    names.add(entity.name)
    for (const value of Object.values(entity.attributes ?? {})) {
      for (const relationship of getRelationships(value)) {
        if (relationship.name) names.add(relationship.name)
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b))
})

const visibleEntityNames = computed(() => {
  const query = searchText.value.trim().toLocaleLowerCase()
  return query
    ? allEntityNames.value.filter((name) => name.toLocaleLowerCase().includes(query))
    : allEntityNames.value
})

const activeEntity = computed(() => entityByName.value.get(props.activeEntityName))

const activeEntityAttributes = computed(() => {
  const startedAt = performance.now()
  const attributes = Object.entries(activeEntity.value?.attributes ?? {})
    .map(([name, value]) => ({ name, value, relationships: getRelationships(value) }))
    .sort((a, b) => {
      const priorityA = a.relationships.length ? 0 : 1
      const priorityB = b.relationships.length ? 0 : 1
      return priorityA - priorityB || a.name.localeCompare(b.name)
    })

  console.info('[ER performance] panel attributes computed', {
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    attributeCount: attributes.length
  })
  return attributes
})

const activeRelationshipDescription = computed(
  () => props.activeRelationship?.relationship.description
)

const title = computed(() =>
  props.mode === 'global'
    ? t('tools.er.title')
    : props.mode === 'entity'
      ? t('tools.er.entity')
      : t('tools.er.relationship')
)

function getRelationships(value: AttributeValue): Relationship[] {
  return value?.relationships?.filter((relationship) => !!relationship.name) ?? []
}

function getRelationshipAttributes(
  entityName: string,
  onlyAttributes?: string[]
): RelationshipAttribute[] {
  const entity = entityByName.value.get(entityName)
  if (!entity) return []

  return Object.entries(entity.attributes ?? {})
    .filter(([name]) => !onlyAttributes || onlyAttributes.includes(name))
    .flatMap(([name, value]) =>
      getRelationships(value).map((relationship) => ({ name, value: relationship }))
    )
}

function makeEntityTree(
  entityName: string,
  visitedEntities: Set<string>,
  nodeId: string,
  onlyAttributes?: string[],
  followTargetAttributeOnly = false
): TreeItem {
  visitedEntities.add(entityName)
  const entityNode: TreeItem = {
    id: nodeId,
    kind: 'entity',
    label: entityName,
    description: entityByName.value.get(entityName)?.description,
    children: []
  }
  const groups = new Map<string, Map<string, Relationship[]>>()

  for (const { name: sourceAttribute, value } of getRelationshipAttributes(
    entityName,
    onlyAttributes
  )) {
    const byAttribute = groups.get(value.name) ?? new Map<string, Relationship[]>()
    const relationships = byAttribute.get(sourceAttribute) ?? []
    relationships.push(value)
    byAttribute.set(sourceAttribute, relationships)
    groups.set(value.name, byAttribute)
  }

  for (const [targetName, byAttribute] of groups) {
    const targetAttributeNames = new Set<string>()
    const flowNodes: TreeItem[] = []

    for (const [sourceAttribute, relationships] of byAttribute) {
      const targetGroups = new Map<string, Relationship[]>()
      for (const relationship of relationships) {
        const targetAttribute = relationship.attribute || sourceAttribute
        const group = targetGroups.get(targetAttribute) ?? []
        group.push(relationship)
        targetGroups.set(targetAttribute, group)
      }

      for (const [targetAttribute, targetRelationships] of targetGroups) {
        const descriptions = new Set(
          targetRelationships
            .map((relationship) => relationship.description)
            .filter((description): description is string => !!description)
        )
        targetAttributeNames.add(targetAttribute)
        flowNodes.push({
          id: `relationship:${entityName}:${sourceAttribute}:${targetName}:${targetAttribute}`,
          kind: 'relationship',
          label: `${sourceAttribute} > ${targetAttribute}`,
          description: descriptions.size ? [...descriptions].join('；') : undefined,
          owner: entityName,
          attribute: sourceAttribute,
          relationship: targetRelationships[0]
        })
      }
    }

    const targetNodeId = `entity:${entityName}:to:${targetName}`
    const targetNode = visitedEntities.has(targetName)
      ? {
          id: targetNodeId,
          kind: 'entity' as const,
          label: targetName,
          description: entityByName.value.get(targetName)?.description,
          children: [] as TreeItem[]
        }
      : makeEntityTree(
          targetName,
          visitedEntities,
          targetNodeId,
          followTargetAttributeOnly ? [...targetAttributeNames] : undefined,
          followTargetAttributeOnly
        )

    targetNode.children ??= []
    targetNode.children.unshift(...flowNodes)
    entityNode.children?.push(targetNode)
  }

  return entityNode
}

const relationshipTree = computed<TreeItem[]>(() => {
  const startedAt = performance.now()
  let tree: TreeItem[]

  if (props.mode === 'entity' && props.activeEntityName) {
    tree = [
      makeEntityTree(props.activeEntityName, new Set(), `entity:${props.activeEntityName}:root`)
    ]
  } else if (props.mode === 'relationship' && props.activeRelationship) {
    const { owner, attribute } = props.activeRelationship
    tree = [makeEntityTree(owner, new Set(), `entity:${owner}:root`, [attribute], true)]
  } else {
    tree = []
  }

  let nodeCount = 0
  const queue = [...tree]
  while (queue.length) {
    const node = queue.pop()!
    nodeCount += 1
    if (node.children) queue.push(...node.children)
  }

  console.info('[ER performance] panel relationship tree computed', {
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    nodeCount
  })
  return tree
})

function getEntityStats(entityName: string) {
  const visitedEntities = new Set<string>()
  const visitedEdges = new Set<string>()
  const queue = [entityName]
  const entity = entityByName.value.get(entityName)

  for (let index = 0; index < queue.length; index += 1) {
    const currentEntity = queue[index]
    if (visitedEntities.has(currentEntity)) continue
    visitedEntities.add(currentEntity)

    for (const { name, value } of getRelationshipAttributes(currentEntity)) {
      const targetAttribute = value.attribute || name
      visitedEdges.add(`${currentEntity}.${name}>${value.name}.${targetAttribute}`)
      if (!visitedEntities.has(value.name)) queue.push(value.name)
    }
  }

  return {
    attribute: entity ? Object.keys(entity.attributes ?? {}).length : 0,
    entities: visitedEntities.size,
    relationships: visitedEdges.size
  }
}

function getRelationshipStats() {
  const selected = props.activeRelationship
  if (!selected) return { entities: 0, relationships: 0 }

  const visitedEntities = new Set<string>([selected.owner])
  const visitedFields = new Set<string>()
  const visitedEdges = new Set<string>()
  const queue = [{ owner: selected.owner, attribute: selected.attribute }]
  const allEdges = props.entities.flatMap((entity) =>
    Object.entries(entity.attributes ?? {}).flatMap(([sourceAttribute, value]) =>
      getRelationships(value).map((relationship) => ({
        sourceOwner: entity.name,
        sourceAttribute,
        targetOwner: relationship.name,
        targetAttribute: relationship.attribute || sourceAttribute
      }))
    )
  )

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]
    const fieldKey = JSON.stringify([current.owner, current.attribute])
    if (visitedFields.has(fieldKey)) continue
    visitedFields.add(fieldKey)

    for (const edge of allEdges) {
      const sourceKey = JSON.stringify([edge.sourceOwner, edge.sourceAttribute])
      const targetKey = JSON.stringify([edge.targetOwner, edge.targetAttribute])
      if (sourceKey !== fieldKey && targetKey !== fieldKey) continue

      visitedEdges.add(`${sourceKey}>${targetKey}`)
      visitedEntities.add(edge.sourceOwner)
      visitedEntities.add(edge.targetOwner)
      const next =
        sourceKey === fieldKey
          ? { owner: edge.targetOwner, attribute: edge.targetAttribute }
          : { owner: edge.sourceOwner, attribute: edge.sourceAttribute }
      const nextKey = JSON.stringify([next.owner, next.attribute])
      if (!visitedFields.has(nextKey)) queue.push(next)
    }
  }

  return { entities: visitedEntities.size, relationships: visitedEdges.size }
}

const entityStats = computed(() => {
  const startedAt = performance.now()
  const result = props.activeEntityName
    ? getEntityStats(props.activeEntityName)
    : { entities: 0, relationships: 0, attribute: 0 }
  console.info('[ER performance] panel entity stats computed', {
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    entityCount: result.entities,
    relationshipCount: result.relationships
  })
  return result
})
const relationshipStats = computed(() => {
  const startedAt = performance.now()
  const result = getRelationshipStats()
  console.info('[ER performance] panel relationship stats computed', {
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    entityCount: result.entities,
    relationshipCount: result.relationships
  })
  return result
})

function isTreeItemSelected(item: TreeItem): boolean {
  if (item.kind === 'entity') {
    return props.mode === 'entity' && props.activeEntityName === item.label
  }

  const selected = props.activeRelationship
  const relationship = item.relationship
  if (
    props.mode !== 'relationship' ||
    !selected ||
    !item.owner ||
    !item.attribute ||
    !relationship
  ) {
    return false
  }

  return (
    selected.owner === item.owner &&
    selected.attribute === item.attribute &&
    selected.relationship.name === relationship.name &&
    (selected.relationship.attribute || selected.attribute) ===
      (relationship.attribute || item.attribute)
  )
}

function isAttributeItemSelected(attribute: { name: string }): boolean {
  const selected = props.activeRelationship

  return (
    props.mode === 'relationship' &&
    !!selected &&
    selected.owner === props.activeEntityName &&
    selected.attribute === attribute.name
  )
}

function handleTreeNodeClick(item: TreeItem) {
  if (item.kind === 'entity') {
    emit('selectEntity', item.label)
  } else if (item.owner && item.attribute && item.relationship) {
    emit('selectRelationship', item.owner, item.attribute, item.relationship)
  }
}

function handleAttributeClick(entityName: string, attributeName: string, value: AttributeValue) {
  const relationship = getRelationships(value)[0]
  if (relationship) {
    emit('selectRelationship', entityName, attributeName, relationship)
  } else {
    emit('selectAttribute', entityName, attributeName)
  }
}

function isRelationships(value: AttributeValue) {
  return getRelationships(value).length > 0
}

const defaultExpandedKeys = computed(() => {
  const keys: string[] = []
  const collect = (nodes: TreeItem[], level = 1) => {
    for (const node of nodes) {
      if (level <= 4) keys.push(node.id)
      if (level < 4 && node.children?.length) collect(node.children, level + 1)
    }
  }
  collect(relationshipTree.value)
  return keys
})

function toggleExpand(name: string) {
  if (expandedEntityName.value === name) {
    expandedEntityName.value = undefined
  } else {
    expandedEntityName.value = name
  }
}
</script>

<template>
  <ElButton
    v-if="!panelVisible"
    class="panel-reopen"
    circle
    :icon="List"
    :aria-label="t('tools.er.openPanel')"
    @click="panelVisible = true"
  />

  <Transition name="panel">
    <section
      v-if="panelVisible"
      ref="panel"
      class="panel"
      :class="{ 'is-dragging': panelDragging }"
      :style="panelStyle"
    >
      <header class="panel-header" @pointerdown="startPanelDrag">
        <div class="panel-heading">
          <ElButton
            v-if="mode !== 'global'"
            class="back-button"
            link
            :icon="ArrowLeft"
            :aria-label="t('tools.er.returnEntityList')"
            @click="emit('showGlobal')"
          />
          <h2 class="panel-title" v-text="title" />
        </div>

        <div class="toolbar">
          <Transition name="search">
            <ElInput
              v-if="mode === 'global'"
              v-model="searchText"
              class="search-input"
              clearable
              :placeholder="t('tools.er.searchPlaceholder')"
              :prefix-icon="Search"
            />
          </Transition>
          <ElButton
            text
            circle
            :icon="Camera"
            :aria-label="t('tools.er.screenshot')"
            @click="emit('screenshot')"
          />
          <ElButton
            link
            :icon="ArrowRight"
            :aria-label="t('tools.er.closePanel')"
            @click="panelVisible = false"
          />
        </div>
      </header>

      <ElScrollbar class="panel-content">
        <template v-if="mode === 'global'">
          <div v-for="entityName in visibleEntityNames" :key="entityName" class="global-entity">
            <div class="entity-row" @click.stop.prevent="emit('selectEntity', entityName)">
              <ElIcon class="icon"><Refrigerator /></ElIcon>
              <div class="entity" @click="emit('selectEntity', entityName)">
                <div class="name" v-text="entityName" />
                <div v-if="entityByName.get(entityName)?.description" class="muted">
                  {{ entityByName.get(entityName)?.description }}
                </div>
              </div>

              <div class="arrow" @click.stop.prevent="toggleExpand(entityName)">
                <ElIcon
                  ><component :is="entityName === expandedEntityName ? ArrowDown : ArrowRight"
                /></ElIcon>
              </div>
            </div>

            <div class="attributes" v-if="entityName === expandedEntityName">
              <div
                v-for="(value, name) in entityByName.get(entityName)?.attributes"
                :key="name"
                :class="['attribute', { 'is-relationships': isRelationships(value) }]"
                @click.stop.prevent="handleAttributeClick(entityName, name, value)"
              >
                <div class="attribute-type" />
                <div class="title">
                  <div class="name" v-text="name" />
                  <div v-if="value?.description" class="description" v-text="value.description" />
                </div>
                <ElTag
                  v-if="getRelationships(value).length"
                  type="warning"
                  round
                  size="small"
                  effect="plain"
                  class="relationship"
                >
                  {{ getRelationships(value).length }}
                </ElTag>
              </div>
            </div>
          </div>
          <ElEmpty
            v-if="visibleEntityNames.length === 0"
            :description="t('tools.er.entityNotFound')"
          />
        </template>

        <template v-else-if="mode === 'entity' && activeEntity">
          <div class="actived-entity">
            <div class="header">
              <div class="section-title">
                <ElIcon class="icon"><Refrigerator /></ElIcon>
                <div class="content">
                  <div v-text="activeEntity.name" class="title primary" />
                  <div
                    v-if="activeEntity.description"
                    class="description"
                    v-text="activeEntity.description"
                  />
                </div>
              </div>
            </div>

            <div class="stats">
              <ElRow :gutter="16">
                <ElCol :span="8">
                  <ElStatistic
                    :value="entityStats.attribute"
                    :title="t('tools.er.attribute')"
                    value-style="color: #91cc75;"
                  />
                </ElCol>
                <ElCol :span="8">
                  <ElStatistic
                    :value="entityStats.entities"
                    :title="t('tools.er.relatedEntities')"
                    value-style="color: var(--color-primary);"
                  />
                </ElCol>
                <ElCol :span="8">
                  <ElStatistic
                    :value="entityStats.relationships"
                    :title="t('tools.er.relationships')"
                    value-style="color: #ff932fff;"
                  />
                </ElCol>
              </ElRow>
            </div>

            <div v-if="activeEntityAttributes.length" class="attributes">
              <div
                class="section-title"
                @click="visibles.entityAttributes = !visibles.entityAttributes"
              >
                <ElIcon class="icon"><IconAttribute /></ElIcon>
                <span class="title" v-text="t('tools.er.entityAttributes')" />
                <div class="tools">
                  <ElIcon class="arrow">
                    <component :is="visibles.entityAttributes ? ArrowDown : ArrowRight" />
                  </ElIcon>
                </div>
              </div>
              <div class="list" v-show="visibles.entityAttributes">
                <div
                  v-for="attribute in activeEntityAttributes"
                  :key="attribute.name"
                  :class="['attribute', { 'is-relationships': isRelationships(attribute.value) }]"
                  @click="handleAttributeClick(activeEntity.name, attribute.name, attribute.value)"
                >
                  <div class="attribute-type" />
                  <div class="title">
                    <div class="name" v-text="attribute.name" />
                    <div
                      v-if="attribute.value?.description"
                      class="description"
                      v-text="attribute.value.description"
                    />
                  </div>
                  <ElTag
                    v-if="attribute.relationships.length"
                    type="warning"
                    round
                    size="small"
                    effect="plain"
                    class="relationship"
                  >
                    {{ attribute.relationships.length }}
                  </ElTag>
                </div>
              </div>
            </div>

            <div class="relationships">
              <div class="section-title">
                <ElIcon class="icon"><IconTree /></ElIcon>
                <span class="title" v-text="t('tools.er.entityRelationshipTree')" />
              </div>
              <ElTree
                v-if="relationshipTree.length"
                :data="relationshipTree"
                node-key="id"
                :expand-on-click-node="false"
                :default-expanded-keys="defaultExpandedKeys"
                @node-click="handleTreeNodeClick"
              >
                <template #default="{ data: item }">
                  <div
                    :class="[
                      'tree-node',
                      {
                        'is-entity': item.kind === 'entity',
                        'is-selected': isTreeItemSelected(item)
                      }
                    ]"
                  >
                    <ElIcon class="item">
                      <component :is="item.kind === 'entity' ? Refrigerator : Star" />
                    </ElIcon>
                    <div class="title">
                      <div class="label text" v-text="item.label" />
                      <div v-if="item.description" class="muted text" v-text="item.description" />
                    </div>
                  </div>
                </template>
              </ElTree>
              <ElEmpty v-else :description="t('tools.er.noRelationships')" />
            </div>
          </div>
        </template>

        <template v-else>
          <div class="actived-relationship">
            <div class="header">
              <div
                v-if="activeEntity"
                class="section-title clickable"
                @click="emit('selectEntity', activeEntity.name)"
              >
                <ElIcon class="icon"><Refrigerator /></ElIcon>
                <div class="content">
                  <div v-text="activeEntity.name" class="title entity" />
                  <div
                    v-if="activeEntity.description"
                    v-text="activeEntity.description"
                    class="description"
                  />
                </div>
              </div>

              <div v-if="activeRelationship" class="section-title">
                <ElIcon class="icon"><IconAttribute /></ElIcon>
                <div class="content">
                  <div v-text="activeRelationship.attribute" class="title primary" />
                  <div
                    v-if="activeRelationshipDescription"
                    v-text="activeRelationshipDescription"
                    class="description"
                  />
                </div>
              </div>
            </div>

            <div class="stats">
              <ElRow :gutter="16">
                <ElCol :span="12">
                  <ElStatistic
                    :value="relationshipStats.entities"
                    :title="t('tools.er.relatedEntities')"
                    value-style="color: var(--color-primary);"
                  />
                </ElCol>
                <ElCol :span="12">
                  <ElStatistic
                    :value="relationshipStats.relationships"
                    :title="t('tools.er.relationships')"
                    value-style="color: var(--color-primary);"
                  />
                </ElCol>
              </ElRow>
            </div>

            <div v-if="activeEntityAttributes.length && activeEntity" class="attributes">
              <div
                class="section-title"
                @click="visibles.entityAttributes = !visibles.entityAttributes"
              >
                <ElIcon class="icon"><IconAttribute /></ElIcon>
                <span class="title" v-text="t('tools.er.entityAttributes')" />
                <div class="tools">
                  <ElIcon class="arrow">
                    <component :is="visibles.entityAttributes ? ArrowDown : ArrowRight" />
                  </ElIcon>
                </div>
              </div>
              <div class="list" v-show="visibles.entityAttributes">
                <div
                  v-for="attribute in activeEntityAttributes"
                  :key="attribute.name"
                  :class="[
                    'attribute',
                    {
                      'is-relationships': isRelationships(attribute.value),
                      'is-selected': isAttributeItemSelected(attribute)
                    }
                  ]"
                  @click="handleAttributeClick(activeEntity.name, attribute.name, attribute.value)"
                >
                  <div class="attribute-type" />
                  <div class="title">
                    <div class="name" v-text="attribute.name" />
                    <div
                      v-if="attribute.value?.description"
                      class="description"
                      v-text="attribute.value.description"
                    />
                  </div>
                  <ElTag
                    v-if="attribute.relationships.length"
                    type="warning"
                    round
                    size="small"
                    effect="plain"
                    class="relationship"
                  >
                    {{ attribute.relationships.length }}
                  </ElTag>
                </div>
              </div>
            </div>

            <div class="relationships">
              <div class="section-title">
                <ElIcon class="icon"><IconTree /></ElIcon>
                <span class="title" v-text="t('tools.er.entityRelationshipTree')" />
              </div>

              <ElTree
                v-if="relationshipTree.length"
                :data="relationshipTree"
                node-key="id"
                :expand-on-click-node="false"
                :default-expanded-keys="defaultExpandedKeys"
                @node-click="handleTreeNodeClick"
              >
                <template #default="{ data: item }">
                  <div
                    :class="[
                      'tree-node',
                      {
                        'is-entity': item.kind === 'entity',
                        'is-selected': isTreeItemSelected(item)
                      }
                    ]"
                  >
                    <ElIcon>
                      <component :is="item.kind === 'entity' ? Refrigerator : Star" />
                    </ElIcon>
                    <div class="title">
                      <div class="label text" v-text="item.label" />
                      <div v-if="item.description" class="muted text" v-text="item.description" />
                    </div>
                  </div>
                </template>
              </ElTree>
              <ElEmpty v-else :description="t('tools.er.noRelationships')" />
            </div>
          </div>
        </template>
      </ElScrollbar>
    </section>
  </Transition>
</template>

<style lang="scss" scoped>
@use 'theme/variables' as *;

.panel {
  position: absolute;
  z-index: 10;
  top: 20px;
  right: 20px;
  display: flex;
  flex-direction: column;
  width: min(400px, calc(100% - 40px));
  height: min(700px, calc(100% - 60px));
  overflow: hidden;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.2);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
  backdrop-filter: blur(20px);

  &-reopen {
    position: absolute;
    z-index: 10;
    top: 20px;
    right: 20px;
  }

  &-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 50px;
    border-bottom: 1px solid var(--color-border);
    padding: 0 10px;
    background: var(--color-background);
    cursor: grab;
    touch-action: none;
    user-select: none;

    .panel-heading,
    .toolbar {
      display: flex;
      align-items: center;
      min-width: 0;
    }

    .panel-title {
      margin: 0;
      overflow: hidden;
      font-size: 16px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .toolbar {
      gap: 2px;
    }

    .search-input {
      width: 180px;
      margin-right: 4px;

      &:deep(.el-input__wrapper) {
        border-radius: 20px;
      }
    }
  }

  &.is-dragging {
    .panel-header {
      cursor: grabbing;
    }
  }

  &-content {
    flex: 1;
    overflow: hidden;
  }

  &-enter-active,
  &-leave-active {
    transition:
      opacity 0.18s ease,
      transform 0.18s ease;
  }

  &-enter-from,
  &-leave-to {
    opacity: 0;
    transform: translateX(12px);
  }
}

.global-entity {
  border-bottom: 1px solid var(--color-border);

  .entity-row {
    display: flex;
    align-items: center;
    height: 46px;
    cursor: default;
    padding: 0 0 0 10px;

    > .icon {
      margin-right: 10px;
    }

    > .entity {
      flex: 1;
      cursor: pointer;
      overflow: hidden;

      > .name {
        color: var(--color-heading);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      > .muted {
        overflow: hidden;
        color: var(--color-mark);
        font-size: var(--font-size-extra-small);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    > .arrow {
      width: 30px;
      height: 100%;
      color: var(--color-mark);
      font-size: var(--font-size-extra-small);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;

      &:hover {
        color: var(--color-primary);
        background: var(--color-background-soft);
      }
    }

    &:hover {
      color: var(--color-primary);

      > .entity > .name {
        color: var(--color-primary);
      }
    }
  }

  .attributes {
    margin: 0 15px 20px 0;
  }
}

.attributes {
  display: flex;
  flex-direction: column;

  .attribute {
    display: flex;
    align-items: center;
    margin-left: 18px;
    padding: 6px 6px;
    cursor: default;
    border-radius: 6px;

    > .attribute-type {
      width: 8px;
      height: 8px;
      border-radius: 4px;
      background-color: #91cc75;
    }

    > .title {
      flex: 1;
      overflow: hidden;
      margin-left: 5px;
      text-overflow: ellipsis;
      white-space: nowrap;

      > .name {
        color: var(--color-heading);
        line-height: 1em;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-right: 10px;
      }

      > .description {
        color: var(--color-mark);
        font-size: var(--font-size-extra-small);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-right: 10px;
      }
    }

    &.is-relationships {
      cursor: pointer;

      > .attribute-type {
        background-color: #e67e22;
      }
    }

    &.is-selected {
      background: var(--color-background-soft);

      > .title > .name {
        color: var(--color-primary);
      }
    }

    &:hover {
      background: var(--color-background-soft);
    }
  }
}

.actived-entity,
.actived-relationship {
  > .header {
    padding: 15px 15px 0;

    > .title {
      color: var(--color-heading);
    }

    > .description {
      margin-left: 25px;
      color: var(--color-mark);
      line-height: 1.6;
    }
  }

  > .stats {
    margin: 15px;
    text-align: center;
  }

  > .attributes {
    margin: 10px 15px;
  }
}

.relationships {
  margin: 10px 15px;

  &:deep(.el-tree) {
    background: none;
  }

  &:deep(.el-tree-node__content:hover) {
    border-radius: 6px;
  }
}

.tree-node {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--color-mark);
  width: 100%;

  .muted {
    color: var(--color-mark);
    font-size: 12px;
  }

  &.is-entity {
    color: var(--color-heading);
  }

  &.is-selected {
    color: var(--color-primary);
  }

  > .title {
    max-width: 220px;
  }

  .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1em;
  }
}

.section-title {
  display: flex;
  align-items: center;
  font-size: var(--font-size);
  cursor: default;

  > .icon {
    margin-right: 10px;
  }

  > .content,
  > .title {
    flex: 1;
  }

  .title {
    color: var(--color-heading);

    &.primary {
      font-size: var(--font-size-extra-large);
      color: var(--color-primary);
    }
  }

  .description {
    color: var(--color-mark);
  }

  .arrow {
    color: var(--color-mark);
    font-size: var(--font-size-small);
  }

  &.clickable {
    cursor: pointer;
    &:hover {
      .title {
        color: var(--color-primary);
      }
    }
  }
}

@media (prefers-color-scheme: dark) {
  .panel {
    background: rgba(255, 255, 255, 0.02);

    &-header {
      background: var(--color-background-soft);
    }
  }
}

:global(html.dark) {
  .panel {
    background: rgba(255, 255, 255, 0.03);

    &-header {
      background: var(--color-background-soft);
    }
  }
}
</style>
