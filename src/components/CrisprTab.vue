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
} = useGalleryTab('crispr', './data/crispr.json')

const filters = ref({
  species: [],
  sex: 'male and female',
  mutant: 'All'
})

const FILTER_LEVELS = [
  { key: 'species', field: 'Species', multiple: true }
]

const { options: filterOptions, matchesItem } = useCascadingFilters(rawData, filters, FILTER_LEVELS)

const onShowPhotos = () => {
  applyFilters((item) => {
    if (!matchesItem(item)) return false
    if (filters.value.sex !== 'male and female' && item.Sex !== filters.value.sex) return false
    if (filters.value.mutant !== 'All' && filters.value.mutant !== 'Check') {
      if (item.Mutant !== filters.value.mutant) return false
    }
    return true
  })
}
const { shareUrl } = useShareView({ slug: 'crispr', filters, ensureLoaded, apply: onShowPhotos })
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
      <div class="col-6 col-md-3"><SexFilterSelect id="crispr-sex" v-model="filters.sex" /></div>
      <div class="col-6 col-md-3">
        <label class="form-label small fw-bold" for="crispr-mutant">Mutant</label>
        <select id="crispr-mutant" class="form-select" v-model="filters.mutant">
          <option>All</option>
          <option>Yes</option>
          <option>No</option>
          <option>Check</option>
          <option>NA</option>
        </select>
      </div>
    </template>
  </GalleryTabShell>
</template>
