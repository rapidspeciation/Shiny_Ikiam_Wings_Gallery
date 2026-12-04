// Small pure helpers for the reference photo carousel (AIReferencePanel): which photos
// still show after some failed to load, which one is current, what the tile shows,
// and the source switch labels.

export const photoKey = (p) => p?.thumb || p?.url

// photos whose image has not failed (broken: a Set of photoKey values)
export function visiblePhotos(photos, broken) {
  return (photos || []).filter((p) => !broken?.has(photoKey(p)))
}

// keep the index on a photo that still exists: after the last photo fails, step back one
export function clampIndex(i, n) {
  return n > 0 ? Math.min(Math.max(0, i | 0), n - 1) : 0
}

// what the reference tile shows: 'loading' | 'photo' | 'error' | 'empty'
// ('empty' also when every photo of a loaded set failed, so the tile is never blank)
export function refTileState(set, visibleCount) {
  if (set?.state === 'loading') return 'loading'
  if (visibleCount > 0) return 'photo'
  return set?.state === 'error' ? 'error' : 'empty'
}

const loaded = (set) => set?.state === 'ready' || set?.state === 'empty'

// "Museum" while loading, "Museum (12)" once loaded
export function sourceLabel(name, set, visibleCount) {
  return loaded(set) ? `${name} (${visibleCount})` : name
}
