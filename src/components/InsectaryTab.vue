<script setup>
import { ref } from 'vue'
import { useGalleryTab } from '../composables/useGalleryTab.js'
import { useCascadingFilters } from '../composables/useCascadingFilters.js'
import { useShareView } from '../composables/useShareView.js'
import FilterSelect from './FilterSelect.vue'
import SexFilterSelect from './SexFilterSelect.vue'
import GalleryTabShell from './GalleryTabShell.vue'

const {
  rawData, loading, error, ensureLoaded,
  columns, side, stage,
  isFiltered, allMatches, paginatedData, hasMore, loadMore, applyFilters, queryCount
} = useGalleryTab('insectary', './data/insectary.json')

const filters = ref({
  species: [],
  subspecies: [],
  sex: 'male and female',
  insectaryId: null // Single select for ID usually, or search
})

const FILTER_LEVELS = [
  { key: 'species', field: 'Species', multiple: true },
  { key: 'subspecies', field: 'Subspecies_Form', dependsOn: ['species'], multiple: true },
  { key: 'insectaryId', field: 'Insectary_ID', dependsOn: ['species', 'subspecies'] }
]

const { options: filterOptions, matchesItem } = useCascadingFilters(rawData, filters, FILTER_LEVELS)

const onShowPhotos = () => {
  applyFilters((item) => {
    if (!matchesItem(item)) return false
    if (filters.value.sex !== 'male and female' && item.Sex !== filters.value.sex) return false
    return true
  })
}
const { shareUrl } = useShareView({ slug: 'insectary', filters, ensureLoaded, apply: onShowPhotos })
</script>

<template>
  <GalleryTabShell
    :share-url="shareUrl"
    :query-count="queryCount"
    :loading="loading"
    :error="error"
    :is-filtered="isFiltered"
    :items="paginatedData"
    :total-count="allMatches.length"
    :has-more="hasMore"
    :side="side"
    :stage="stage"
    :columns="columns"
    @show-photos="onShowPhotos"
    @load-more="loadMore"
  >
    <template #filters>
      <div class="col-6 col-md-3"><FilterSelect label="Species" v-model="filters.species" :options="filterOptions.species.value" :multiple="true" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Subspecies" v-model="filters.subspecies" :options="filterOptions.subspecies.value" :multiple="true" /></div>
      <div class="col-6 col-md-3"><SexFilterSelect id="ins-sex" v-model="filters.sex" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Insectary ID" v-model="filters.insectaryId" :options="filterOptions.insectaryId.value" placeholder="All" /></div>
    </template>
  </GalleryTabShell>
</template>
