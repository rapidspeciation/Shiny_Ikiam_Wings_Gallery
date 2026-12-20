import { reactive, toRefs } from 'vue'

import { VIEW_DEFAULTS, readView } from '../utils/shareView.js'

export const MOBILE_SPLIT_MEDIA_QUERY = '(max-width: 767.98px)'

export function getDefaultSide(win = globalThis.window) {
  const search = win?.location?.search
  if (search) {
    const params = new URLSearchParams(search)
    if (params.has('side') || params.has('view')) {
      return readView(search, VIEW_DEFAULTS).side
    }
  }
  return win?.matchMedia?.(MOBILE_SPLIT_MEDIA_QUERY)?.matches
    ? 'Split (D | V)'
    : VIEW_DEFAULTS.side
}

const state = reactive({
  ...VIEW_DEFAULTS,
  side: getDefaultSide()
})

export function useGlobalGalleryOptions() {
  return toRefs(state)
}
