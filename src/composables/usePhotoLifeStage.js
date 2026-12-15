import { shallowRef } from 'vue'
import { getPhotoLifeStage } from './useCurationData.js'

// Module-wide reactive holder for the sparse photo_lifestage.json tags map.
// Kept in a shallowRef so Vue never wraps entries in proxies; resolves to {} if absent.
const lifeStageMap = shallowRef({})
let started = false

export function ensurePhotoLifeStage() {
  if (started) return
  started = true
  getPhotoLifeStage()
    .then(tags => { lifeStageMap.value = tags || {} })
    .catch(() => { lifeStageMap.value = {} })
}

export function usePhotoLifeStage() {
  ensurePhotoLifeStage()
  return { lifeStageMap, ensurePhotoLifeStage }
}
