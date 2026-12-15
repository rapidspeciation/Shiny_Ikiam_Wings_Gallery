<script setup>
import { ref, watch } from 'vue'
import { useGalleryTab } from '../composables/useGalleryTab.js'
import { useCascadingFilters } from '../composables/useCascadingFilters.js'
import { getAllPredictions, getAllSexPredictions, predictionDiffers, resolveCamid } from '../composables/useCurationData.js'
import { matchesSexFilter } from '../utils/sexPrediction.js'
import { useShareView } from '../composables/useShareView.js'
import FilterSelect from './FilterSelect.vue'
import SexFilterSelect from './SexFilterSelect.vue'
import GalleryTabShell from './GalleryTabShell.vue'

// --- State ---
const {
  rawData, loading, error, ensureLoaded,
  columns, sortBy, side, stage,
  isFiltered, allMatches, paginatedData, hasMore, loadMore, applyFilters, queryCount
} = useGalleryTab('collection', './data/collection.json')

const filters = ref({
  family: null,
  subfamily: null,
  tribe: null,
  species: [],
  subspecies: [],
  sex: 'male and female',
  idStatus: [],
  modelVsRecorded: 'All'   // All | Differs | Matches | No prediction
})
const sexFilterError = ref('')
const taxonomyFilterError = ref('')

// --- Cascading Filter Options ---
const FILTER_LEVELS = [
  { key: 'family', field: 'Family', resets: ['subfamily', 'tribe', 'species', 'subspecies'] },
  { key: 'subfamily', field: 'Subfamily', dependsOn: ['family'], resets: ['tribe', 'species', 'subspecies'] },
  { key: 'tribe', field: 'Tribe', dependsOn: ['family', 'subfamily'], resets: ['species', 'subspecies'] },
  { key: 'species', field: 'Species', dependsOn: ['family', 'subfamily', 'tribe'], multiple: true },
  {
    key: 'subspecies',
    field: 'Subspecies_Form',
    dependsOn: ['species'],
    fallbackDependsOn: ['family', 'subfamily', 'tribe'],
    multiple: true
  },
  { key: 'idStatus', field: 'ID_status', multiple: true }
]

const { options: filterOptions, matchesItem } = useCascadingFilters(rawData, filters, FILTER_LEVELS)

const onShowPhotos = async () => {
  sexFilterError.value = ''
  taxonomyFilterError.value = ''
  // "Model vs recorded" filtering AND "Model confidence" sorting both need the
  // predictions map; load (cached) before filtering so the result set + order are
  // complete on first render. Uses the SAME predictionDiffers helper as the panel's
  // "differs" badge, so the two always agree.
  const mvr = filters.value.modelVsRecorded
  const taxonomyFilter = ['Differs', 'Matches', 'No prediction'].includes(mvr)
  const sexFilter = ['Sex differs', 'Sex matches', 'No sex prediction'].includes(mvr)
  const needPred = taxonomyFilter || sortBy.value === 'ModelConfidence'
  let predictions = null
  if (needPred) {
    try {
      predictions = await getAllPredictions()
    } catch {
      taxonomyFilterError.value = 'Taxonomy predictions could not be loaded. Try again.'
      return
    }
  }
  let sexPredictions = null
  if (sexFilter || sortBy.value === 'SexConfidence') {
    try {
      sexPredictions = await getAllSexPredictions()
    } catch {
      sexFilterError.value = 'Sex predictions could not be loaded.'
      return
    }
  }

  applyFilters((item) => {
    if (!matchesItem(item)) return false
    if (filters.value.sex !== 'male and female' && item.Sex !== filters.value.sex) return false

    if (predictions) {
      const pred = predictions[resolveCamid(item)] || null
      if (mvr === 'No prediction') {
        if (pred) return false
      } else if (mvr === 'Differs') {
        if (!pred || !predictionDiffers(item, pred)) return false
      } else if (mvr === 'Matches') {
        if (!pred || predictionDiffers(item, pred)) return false
      }
    }
    if (sexFilter && sexPredictions && !matchesSexFilter(item, sexPredictions[resolveCamid(item)], mvr)) return false
    return true
  }, predictions, sexPredictions)
}

// switching the sort to "Model confidence" after photos are shown needs the
// predictions map loaded; re-run the query so it's fetched and passed through.
watch(() => sortBy.value, (val) => {
  if (['ModelConfidence', 'SexConfidence'].includes(val) && isFiltered.value) onShowPhotos()
})
const { shareUrl } = useShareView({ slug: 'collection', filters, ensureLoaded, apply: onShowPhotos })
</script>

<template>
  <GalleryTabShell
    button-label="Show Photos"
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
      <div class="col-6 col-md-3"><FilterSelect label="Family" v-model="filters.family" :options="filterOptions.family.value" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Subfamily" v-model="filters.subfamily" :options="filterOptions.subfamily.value" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Tribe" v-model="filters.tribe" :options="filterOptions.tribe.value" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Species" v-model="filters.species" :options="filterOptions.species.value" :multiple="true" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="Subspecies" v-model="filters.subspecies" :options="filterOptions.subspecies.value" :multiple="true" /></div>
      <div class="col-6 col-md-3"><SexFilterSelect id="col-sex" v-model="filters.sex" /></div>
      <div class="col-6 col-md-3"><FilterSelect label="ID Status" v-model="filters.idStatus" :options="filterOptions.idStatus.value" :multiple="true" /></div>
      <div class="col-6 col-md-3">
        <label class="form-label small fw-bold" for="mvr-filter">Model vs recorded</label>
        <select id="mvr-filter" class="form-select" v-model="filters.modelVsRecorded">
          <option>All</option>
          <option value="Differs">Taxonomy differs</option>
          <option value="Matches">Taxonomy matches</option>
          <option value="Sex differs">Sex differs</option>
          <option value="Sex matches">Sex matches</option>
          <option value="No sex prediction">No sex prediction</option>
        </select>
      </div>
    </template>

    <template #errors>
      <div v-if="taxonomyFilterError" class="small text-danger mt-2" role="alert">{{ taxonomyFilterError }}</div>
      <div v-if="sexFilterError" class="small text-danger mt-2" role="alert">{{ sexFilterError }}</div>
    </template>
  </GalleryTabShell>
</template>
