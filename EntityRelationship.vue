<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { ElMessage } from 'element-plus'
import { renderEntityGraph, type EntityGraphController, type GraphSelection } from './graph'
import { request, useMetadataRequest } from 'request'
import { useI18n } from 'vue-i18n'
import EntityLineageFlow from './EntityLineageFlow.vue'
import EntityRelationshipPanel from './EntityRelationshipPanel.vue'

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

type Mode = 'global' | 'entity' | 'relationship'

const container = useTemplateRef<HTMLElement>('container')
const lineageFlow = useTemplateRef('lineageFlow')
const { t } = useI18n()
const metadataRequest = useMetadataRequest()
const entities = shallowRef<Entity[]>([])
const entityByName = shallowRef(new Map<string, Entity>())
const incomingRelationshipByField = shallowRef(new Map<string, Relationship>())
const mode = ref<Mode>('global')
const activeEntityName = ref('')
const activeRelationship = ref<{
  owner: string
  attribute: string
  relationship: Relationship
} | null>(null)

let graph: EntityGraphController | undefined

const relationshipSelection = computed(() => {
  if (mode.value !== 'relationship' || !activeRelationship.value) {
    return null
  }

  return {
    kind: 'relationship' as const,
    owner: activeRelationship.value.owner,
    attribute: activeRelationship.value.attribute
  }
})

function showGlobalPanel() {
  mode.value = 'global'
  activeEntityName.value = ''
  activeRelationship.value = null
}

function selectEntity(entityName: string) {
  activeEntityName.value = entityName
  activeRelationship.value = null
  mode.value = 'entity'
  graph?.selectEntity(entityName)
}

function selectRelationship(owner: string, attribute: string, relationship: Relationship) {
  activeEntityName.value = owner
  activeRelationship.value = { owner, attribute, relationship }
  mode.value = 'relationship'
}

function getRelationshipForField(owner: string, attribute: string): Relationship | undefined {
  const value = entityByName.value.get(owner)?.attributes?.[attribute]
  const outgoingRelationship = value?.relationships?.[0]
  if (outgoingRelationship) return outgoingRelationship

  return incomingRelationshipByField.value.get(JSON.stringify([owner, attribute]))
}

function handleGraphSelection(selection: GraphSelection | null) {
  if (!selection) {
    showGlobalPanel()
    return
  }

  if (selection.kind === 'entity') {
    activeEntityName.value = selection.name
    activeRelationship.value = null
    mode.value = 'entity'
    return
  }

  if (selection.kind === 'relationship') {
    const value =
      entityByName.value.get(selection.owner)?.attributes?.[selection.attribute] ?? null
    const relationship = value?.relationships?.[0]

    activeEntityName.value = selection.owner
    activeRelationship.value = relationship
      ? {
          owner: selection.owner,
          attribute: selection.attribute,
          relationship
        }
      : null
    mode.value = 'relationship'
    return
  }

  activeEntityName.value = selection.owner
  const relationship = getRelationshipForField(selection.owner, selection.attribute)
  activeRelationship.value = relationship
    ? {
        owner: selection.owner,
        attribute: selection.attribute,
        relationship
      }
    : null
  mode.value = relationship ? 'relationship' : 'entity'
}

function handleLineageBack() {
  const owner = activeRelationship.value?.owner
  if (owner) {
    selectEntity(owner)
  } else {
    showGlobalPanel()
  }
}

function handleLineageEntityClick(entityName: string) {
  selectEntity(entityName)
}

function handleLineageAttributeClick(owner: string, attribute: string) {
  const relationship = getRelationshipForField(owner, attribute)
  if (relationship) {
    selectRelationship(owner, attribute, relationship)
  } else {
    selectEntity(owner)
  }
}

function handlePanelAttributeClick(owner: string, attribute: string) {
  handleLineageAttributeClick(owner, attribute)
}

async function takeScreenshot() {
  if (relationshipSelection.value) {
    if (!lineageFlow.value) {
      ElMessage.warning(t('tools.er.graphNotInitialized'))
      return
    }

    try {
      const link = document.createElement('a')
      link.href = await lineageFlow.value.getDataURL()
      link.download = `${t('tools.er.graphFilename').replace(/\.[^.]+$/, '')}.svg`
      link.click()
    } catch (error) {
      console.error('Failed to export the data lineage graph.', error)
      ElMessage.error(t('tools.er.graphNotInitialized'))
    }
    return
  }

  if (!graph) {
    ElMessage.warning(t('tools.er.graphNotInitialized'))
    return
  }

  const link = document.createElement('a')
  link.href = graph.getDataURL()
  link.download = t('tools.er.graphFilename')
  link.click()
}

onMounted(async () => {
  const metadataRequestStartedAt = performance.now()

  try {
    const response = await request(metadataRequest.ers)
    entities.value = response
    const entitiesByName = new Map<string, Entity>()
    const incomingRelationships = new Map<string, Relationship>()

    for (const entity of response) {
      entitiesByName.set(entity.name, entity)
      for (const [sourceAttribute, value] of Object.entries(entity.attributes ?? {})) {
        for (const relationship of value?.relationships ?? []) {
          const targetAttribute = relationship.attribute || sourceAttribute
          const key = JSON.stringify([relationship.name, targetAttribute])
          if (!incomingRelationships.has(key)) {
            incomingRelationships.set(key, relationship)
          }
        }
      }
    }

    entityByName.value = entitiesByName
    incomingRelationshipByField.value = incomingRelationships
    console.info('[ER performance] metadata loaded', {
      durationMs: Number((performance.now() - metadataRequestStartedAt).toFixed(1)),
      entityCount: response.length
    })
  } catch (error) {
    console.error('Failed to load entity relationship metadata.', error)
    ElMessage.error('Failed to load entity relationship metadata.')
    return
  }

  if (!container.value) {
    return
  }

  graph = renderEntityGraph(container.value, entities.value, {
    onSelect: handleGraphSelection
  })
})

onBeforeUnmount(() => {
  graph?.dispose()
  graph = undefined
})
</script>

<template>
  <div class="viewer">
    <div
      ref="container"
      class="container"
      :class="{ 'container--hidden': relationshipSelection }"
    />

    <EntityLineageFlow
      v-if="relationshipSelection"
      ref="lineageFlow"
      class="entity-graph-view__lineage"
      :entities="entities"
      :selection="relationshipSelection"
      @back="handleLineageBack"
      @select-entity="handleLineageEntityClick"
      @select-attribute="handleLineageAttributeClick"
    />

    <EntityRelationshipPanel
      :entities="entities"
      :mode="mode"
      :active-entity-name="activeEntityName"
      :active-relationship="activeRelationship"
      @select-entity="selectEntity"
      @select-relationship="selectRelationship"
      @select-attribute="handlePanelAttributeClick"
      @show-global="showGlobalPanel"
      @screenshot="takeScreenshot"
    />
  </div>
</template>

<style lang="scss" scoped>
.viewer {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 600px;
  overflow: hidden;

  > .container {
    flex: 1;
    min-width: 0;
  }

  > .container--hidden {
    visibility: hidden;
    pointer-events: none;
  }

  .entity-graph-view__lineage {
    position: absolute;
    z-index: 1;
    inset: 0;
  }
}
</style>
