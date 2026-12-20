import { extractGoogleDriveFileId } from './imageProxy.js'

// Life-stage note of the AI Identifier (since 14 October 2026).
//
// The Space adds `life_stage` to each /predict_raw result: class probabilities from a small head on the same
// photo crop the identifier uses, P(not adult) and a flag ("immature", "label_or_preparation" or null) set when
// P(not adult) reaches the threshold fixed during validation. The note never changes the identification.
const FLAGS = new Set(['immature', 'label_or_preparation'])

export const LIFE_STAGE_NOTES = {
  immature: 'This photo may show an immature stage; names are trained on adults and may be unreliable.',
  label_or_preparation: 'This photo may show a specimen label or a preparation rather than a whole insect; names may be unreliable.',
}

export function normalizeLifeStage(value) {
  if (!value || typeof value !== 'object') return null
  const notAdult = value.not_adult
  if (typeof notAdult !== 'number' || !Number.isFinite(notAdult) || notAdult < 0 || notAdult > 1) return null
  const flag = FLAGS.has(value.flag) ? value.flag : null
  return { flag, notAdult }
}

// The short note for a result, or '' when the photo looks like an adult (or no life-stage answer came back).
export function lifeStageNote(value) {
  const stage = normalizeLifeStage(value)
  return stage?.flag ? LIFE_STAGE_NOTES[stage.flag] : ''
}

// --- Gallery life-stage filter (Adults default / Larvae / Pupae / All) ---

export const GALLERY_STAGES = Object.freeze(['Adults', 'Larvae', 'Pupae', 'All'])

const STAGE_TO_CANONICAL = {
  Adults: 'adult',
  Larvae: 'larva',
  Pupae: 'pupa',
}

function metadataStage(item) {
  const raw = String(item?.LIFESTAGE || '').trim().toLowerCase()
  if (!raw) return null
  if (/larv|instar/.test(raw)) return 'larva'
  if (/pupa/.test(raw)) return 'pupa'
  if (/\beggs?\b/.test(raw)) return 'egg'
  if (/adult/.test(raw)) return 'adult'
  return null
}

function tagEntryToStage(entry) {
  const code = Array.isArray(entry) ? entry[0] : entry
  const s = String(code || '').trim().toLowerCase()
  if (s === 'l' || s === 'larva') return 'larva'
  if (s === 'p' || s === 'pupa') return 'pupa'
  return null
}

function rawItemPhotos(item) {
  if (Array.isArray(item?.all_photos) && item.all_photos.length > 0) return item.all_photos
  const out = []
  if (item?.URLd) out.push({ URL_to_view: item.URLd, Name: `${item.CAM_ID || ''}d.JPG` })
  if (item?.URLv) out.push({ URL_to_view: item.URLv, Name: `${item.CAM_ID || ''}v.JPG` })
  return out
}

// Resolve a single photo's canonical life stage ('adult' | 'larva' | 'pupa' | 'egg').
// Priority:
//   1. Per-photo tag in photo_lifestage.json (keyed by Google Drive file ID).
//   2. Explicit specimen LIFESTAGE metadata fallback when the photo is untagged.
//   3. Default 'adult' (untagged photos remain visible in the default Adults view).
export function resolvePhotoStage(photo, item = null, tagMap = null) {
  if (tagMap && typeof tagMap === 'object' && photo?.URL_to_view) {
    const fileId = extractGoogleDriveFileId(photo.URL_to_view)
    if (fileId && Object.prototype.hasOwnProperty.call(tagMap, fileId)) {
      const tagged = tagEntryToStage(tagMap[fileId])
      if (tagged) return tagged
    }
  }
  return metadataStage(item) || 'adult'
}

export function filterPhotosByStage(photos, item = null, stage = 'Adults', tagMap = null, { side = 'Dorsal and Ventral' } = {}) {
  if (!Array.isArray(photos)) return []
  const target = stage && stage !== 'All' ? STAGE_TO_CANONICAL[stage] : null
  const applySide = stage !== 'Larvae' && stage !== 'Pupae' && side && side !== 'Dorsal and Ventral' && side !== 'Split (D | V)'
  return photos.filter(photo => {
    const resolved = resolvePhotoStage(photo, item, tagMap)
    if (target && resolved !== target) return false
    // Immature photos are not dorsal/ventral wing pairs: never hide them by d/v filename under All/Search.
    if (applySide && resolved === 'adult') {
      const viewName = String(photo?.Name || '').toLowerCase()
      if (side === 'Dorsal' && !/[d]\d*\./.test(viewName)) return false
      if (side === 'Ventral' && !/[v]\d*\./.test(viewName)) return false
    }
    return true
  })
}

export function matchesStage(item, stage = 'Adults', tagMap = null, { onlyPhotos = true } = {}) {
  if (!stage || stage === 'All') return true
  const target = STAGE_TO_CANONICAL[stage]
  if (!target) return true
  const photos = rawItemPhotos(item)
  if (photos.length > 0) {
    return photos.some(photo => resolvePhotoStage(photo, item, tagMap) === target)
  }
  if (onlyPhotos) return false
  return (metadataStage(item) || 'adult') === target
}
