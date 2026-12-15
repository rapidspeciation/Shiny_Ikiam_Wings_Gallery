import { computed, provide } from 'vue'
import { useDataset } from './useDataset.js'
import { useGallery } from './useGallery.js'
import { useGlobalGalleryOptions } from './useGlobalGalleryOptions.js'
import { usePhotoLifeStage } from './usePhotoLifeStage.js'

/**
 * Shared state wiring for dataset-backed gallery tabs (Collection, Insectary, CRISPR):
 * loads the dataset, publishes `filterDataReady` for FilterSelect auto-hiding,
 * binds global gallery options, and initializes pagination/sorting via `useGallery`.
 *
 * @param {string} slug
 * @param {string} dataUrl
 */
export function useGalleryTab(slug, dataUrl) {
  const { data: rawData, loading, error, ensureLoaded } = useDataset(slug, dataUrl)
  // filters whose option list is still empty once the data is in hide themselves (FilterSelect)
  provide('filterDataReady', computed(() => (rawData.value?.length ?? 0) > 0))

  const globalOptions = useGlobalGalleryOptions()
  const { columns, sortBy, sortOrder, side, stage, onlyPhotos, onePerSubspecies } = globalOptions
  const { lifeStageMap } = usePhotoLifeStage()

  const gallery = useGallery(rawData, { sortBy, sortOrder, side, stage, lifeStageMap, onlyPhotos, onePerSubspecies })

  return {
    rawData,
    loading,
    error,
    ensureLoaded,
    columns,
    sortBy,
    sortOrder,
    side,
    stage,
    onlyPhotos,
    onePerSubspecies,
    ...gallery
  }
}
