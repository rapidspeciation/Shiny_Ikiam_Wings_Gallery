// Shared state for the photo lightbox (PhotoLightbox.vue, mounted once in App.vue).
// A gallery photo opens it large with the card's other photos (dorsal, ventral, extras) one
// arrow key away — and optional Split (D | V) composite toggle when both sides qualify;
// closing returns focus to that photo.
import { reactive, computed } from 'vue'
import { isPublication } from './usePublicationView.js'

const state = reactive({
  open: false,
  photos: [],
  index: 0,
  returnFocus: null,
  splitPair: null,
  viewMode: 'photo',
  crop: null   // { crop, turn, label }: open on one part of the photo; the rest is one click away
})

const current = computed(() => state.photos[state.index] || { src: '', alt: '', caption: '' })

export function usePhotoLightbox() {
  // photos: [{ src, alt, caption }]; a single { src, alt, caption } also works
  function openLightbox({ photos, index = 0, src, alt = '', caption = '', splitPair = null, initialView = 'photo', crop = null }) {
    if (isPublication()) return
    const list = (photos && photos.length ? photos : [{ src, alt, caption }]).filter(p => p && p.src)
    if (!list.length) return
    const validSplit = Boolean(splitPair?.dorsal && splitPair?.ventral && splitPair.canSplit !== false)
    const viewMode = validSplit && initialView === 'split' ? 'split' : 'photo'
    state.returnFocus = typeof document !== 'undefined' ? document.activeElement : null
    Object.assign(state, {
      photos: list,
      index: Math.min(Math.max(index, 0), list.length - 1),
      splitPair: validSplit ? splitPair : null,
      viewMode,
      crop,
      open: true
    })
  }

  function showWholePhoto() { state.crop = null }

  function setViewMode(mode) {
    state.crop = null
    if (mode === 'split' && state.splitPair) {
      state.viewMode = 'split'
      return
    }
    state.viewMode = 'photo'
    if (mode === 'dorsal' && state.splitPair?.dorsal?.Name) {
      const idx = state.photos.findIndex(p => p.name === state.splitPair.dorsal.Name)
      if (idx >= 0) state.index = idx
    } else if (mode === 'ventral' && state.splitPair?.ventral?.Name) {
      const idx = state.photos.findIndex(p => p.name === state.splitPair.ventral.Name)
      if (idx >= 0) state.index = idx
    }
  }

  function invalidateSplitPair() {
    state.splitPair = null
    if (state.viewMode === 'split') state.viewMode = 'photo'
  }

  function step(delta) {
    state.crop = null
    const n = state.photos.length
    if (state.viewMode === 'split' && state.splitPair) {
      setViewMode(delta < 0 ? 'dorsal' : 'ventral')
      return
    }
    if (n > 1) state.index = (state.index + delta + n) % n
  }

  function closeLightbox() {
    if (!state.open) return
    state.open = false
    state.splitPair = null
    state.viewMode = 'photo'
    state.crop = null
    const el = state.returnFocus
    state.returnFocus = null
    // the opener may have unmounted meanwhile (e.g. the photo changed): only refocus it when still on the page
    if (el?.isConnected) el.focus?.({ preventScroll: true })
  }

  return { state, current, openLightbox, setViewMode, showWholePhoto, invalidateSplitPair, step, closeLightbox }
}
