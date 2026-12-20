import { ref, shallowRef } from 'vue'
import { loadOutlines } from './useCurationData.js'

// The wing-outlines map, shared by every card. Fetched the first time Wing outlines
// or Split (D | V) needs it; kept in a shallowRef so Vue never walks ~14,000 photos.
const outlinePhotos = shallowRef(null)
// idle | loading | ready | empty (not published yet) | error
const outlineStatus = ref('idle')

export function ensureOutlines(loader = loadOutlines, { force = false } = {}) {
  if (!force && ['loading', 'ready', 'empty', 'error'].includes(outlineStatus.value)) return
  outlineStatus.value = 'loading'
  Promise.resolve()
    .then(() => loader())
    .then(photos => {
      const normalized = photos && typeof photos === 'object' ? photos : {}
      outlinePhotos.value = normalized
      outlineStatus.value = Object.keys(normalized).length ? 'ready' : 'empty'
    })
    .catch(() => { outlineStatus.value = 'error' })
}

export function resetWingOutlinesForTest(mockPhotos = null, status = null) {
  outlinePhotos.value = mockPhotos
  if (status) {
    outlineStatus.value = status
  } else if (mockPhotos === null) {
    outlineStatus.value = 'idle'
  } else {
    outlineStatus.value = Object.keys(mockPhotos).length ? 'ready' : 'empty'
  }
}

export function useWingOutlines() {
  return { outlinePhotos, outlineStatus, ensureOutlines }
}
