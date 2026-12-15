import { ref, computed, watch } from 'vue'
import { applyGlobalPipeline } from '../utils/galleryPipeline.js'

const PAGE_SIZE = 200

export function useGallery(rawData, options) {
  // --- State ---
  const isFiltered = ref(false)      // Has "Show Photos" been clicked?
  const allMatches = ref([])         // All items matching filters
  const displayedCount = ref(PAGE_SIZE)    // How many are currently rendered
  const lastFilterFn = ref(null)
  const lastSexPredictions = ref(null)
  const lastPredictions = ref(null)  // cached for re-sorts (e.g. sort-dropdown change)
  const queryCount = ref(0)          // +1 per Show Photos / shared link, not per re-sort

  const { sortBy, sortOrder, side, stage, lifeStageMap, onlyPhotos, onePerSubspecies, reviewRank } = options

  // --- Actions ---

  // 1. Filter & Sort Trigger
  // predictions: optional CAM_ID -> prediction map, needed only for the "Model
  // confidence" sort. The Tab loads it lazily and passes it in; we cache it so a
  // later sort-dropdown change (which re-runs via the watcher) still has it.
  const runFilters = (filterFn, predictions, sexPredictions) => {
    lastFilterFn.value = filterFn
    if (sexPredictions !== undefined) lastSexPredictions.value = sexPredictions
    if (predictions !== undefined) lastPredictions.value = predictions
    // A. Run the specific filter function provided by the Tab
    let results = rawData.value.filter(item => filterFn(item))
    results = applyGlobalPipeline(results, {
      sortBy: sortBy.value,
      sortOrder: sortOrder.value,
      stage: stage?.value,
      lifeStageMap: lifeStageMap?.value,
      onlyPhotos: onlyPhotos.value,
      onePerSubspecies: onePerSubspecies.value,
      predictions: lastPredictions.value,
      reviewRank: reviewRank?.value || 'species',
      sexPredictions: lastSexPredictions.value
    })

    // B. Reset Pagination and Update State
    allMatches.value = results
    displayedCount.value = PAGE_SIZE
    isFiltered.value = true
  }
  const applyFilters = (...args) => {
    runFilters(...args)
    queryCount.value++
  }

  // 2. Pagination Trigger
  const loadMore = () => {
    displayedCount.value += PAGE_SIZE
  }

  // --- Computed ---

  // Returns only the slice of data we should render
  const paginatedData = computed(() => {
    return allMatches.value.slice(0, displayedCount.value)
  })

  const hasMore = computed(() => {
    return displayedCount.value < allMatches.value.length
  })

  watch(
    () => [sortBy.value, sortOrder.value, stage?.value, lifeStageMap?.value, onlyPhotos.value, onePerSubspecies.value],
    () => {
      if (isFiltered.value && lastFilterFn.value) {
        runFilters(lastFilterFn.value)
      }
    }
  )

  return {
    isFiltered,
    allMatches,
    paginatedData,
    hasMore,
    loadMore,
    applyFilters,
    queryCount
  }
}
