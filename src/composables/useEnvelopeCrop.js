// The specimen's paper envelope, cut from its own photo.
//
// public/data/envelope_boxes.json (scripts/export-envelope-boxes.py; new photos every week, scripts/sync_envelope_boxes.py):
//   { sizes: [[W, H], ...], photos: { "<photo>": [file ID, left, top, right, bottom, size index, turn?] } }
// Boxes are fractions of the photo as shown. A photo without a valid box, or whose file or shape is
// not the one the box was read on, simply has no envelope: nothing is ever guessed from the wings.
import { computed, ref, shallowRef } from 'vue'
import { boxKeyFromName, driveFileId } from './useCurationData.js'

export const ENVELOPE_PADDING = 0.02
const SHAPE_TOLERANCE = 0.02

const clamp01 = (v) => Math.min(1, Math.max(0, v))
const positive = (v) => Number.isFinite(v) && v > 0

export function isValidCrop(box) {
  return Array.isArray(box) && box.length === 4 && box.every(v => Number.isFinite(v) && v >= 0 && v <= 1) &&
    box[0] < box[2] && box[1] < box[3]
}

/** One manifest row -> { file, box, size, turn }, or null when anything in it is unusable. */
export function parseEnvelopeEntry(row, sizes) {
  if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) return null
  const box = row.slice(1, 5)
  const size = sizes?.[row[5]]
  if (!isValidCrop(box) || !Array.isArray(size) || !positive(size[0]) || !positive(size[1])) return null
  const turn = row[6] ?? 0
  return turn === 0 || turn === 180 ? { file: row[0], box, size, turn } : null
}

/** The envelope of one photo, or null. A reading made on another file than the one shown is stale. */
export function envelopeFor(manifest, name, fileId = null) {
  const key = boxKeyFromName(name)
  if (!manifest?.photos || !key || !Object.hasOwn(manifest.photos, key)) return null
  const entry = parseEnvelopeEntry(manifest.photos[key], manifest.sizes)
  return entry && (!fileId || entry.file === fileId) ? entry : null
}

/** The first of a specimen's photos with an envelope (they come dorsal first): { photo, entry } or null. */
export function specimenEnvelope(manifest, photos) {
  for (const photo of photos || []) {
    const entry = envelopeFor(manifest, photo?.Name, driveFileId(photo?.URL_to_view))
    if (entry) return { photo, entry }
  }
  return null
}

/** The part of the decoded photo to show, [left, top, right, bottom] with a margin; null when the
 *  photo no longer has the shape the box was read on (turned or cropped since). */
export function envelopeCrop(entry, natural, padding = ENVELOPE_PADDING) {
  if (!entry || !isValidCrop(entry.box) || !positive(natural?.width) || !positive(natural?.height)) return null
  const read = entry.size[0] / entry.size[1]
  if (Math.abs(natural.width / natural.height / read - 1) > SHAPE_TOLERANCE) return null
  const [l, t, r, b] = entry.box
  const dx = (r - l) * padding, dy = (b - t) * padding
  return [clamp01(l - dx), clamp01(t - dy), clamp01(r + dx), clamp01(b + dy)]
}

// Where the strip sits between the envelope's upper (0) and lower (1) end. Upright writing starts near
// the top, sideways writing sits around the middle; a strip a little above the middle meets both.
export const STRIP_POSITION = 0.35

/** The part of an envelope that fills a wide, low strip edge to edge, placed where the writing is.
 *  Whole when the envelope is itself wide and low. */
export function stripCrop(crop, natural, frame, turn = 0) {
  if (!isValidCrop(crop) || ![natural?.width, natural?.height, frame?.width, frame?.height].every(positive)) return null
  const [l, t, r, b] = crop, whole = b - t
  const height = (r - l) * natural.width * (frame.height / frame.width) / natural.height
  if (height >= whole) return crop
  const skip = (whole - height) * STRIP_POSITION
  return turn === 180 ? [l, b - skip - height, r, b - skip] : [l, t + skip, r, t + skip + height]
}

/** Fits a crop whole inside a frame: the clipping window and the enlarged image behind it, in px. */
export function containCrop(crop, natural, frame) {
  if (!isValidCrop(crop) || ![natural?.width, natural?.height, frame?.width, frame?.height].every(positive)) return null
  const cw = (crop[2] - crop[0]) * natural.width, ch = (crop[3] - crop[1]) * natural.height
  const scale = Math.min(frame.width / cw, frame.height / ch)
  return {
    window: { width: cw * scale, height: ch * scale },
    image: {
      width: natural.width * scale, height: natural.height * scale,
      left: -crop[0] * natural.width * scale, top: -crop[1] * natural.height * scale
    }
  }
}

// ---- the manifest, fetched once ----
const manifest = shallowRef(null)
const status = ref('idle')   // idle | loading | ready | empty (not published) | error

async function fetchManifest() {
  const res = await fetch(`${import.meta.env?.BASE_URL ?? '/'}data/envelope_boxes.json`)
  if (!res.ok) throw new Error('envelope_boxes.json')
  return res.json()
}

export function ensureEnvelopes(loader = fetchManifest) {
  if (['loading', 'ready', 'empty'].includes(status.value)) return
  status.value = 'loading'
  Promise.resolve().then(loader).then((data) => {
    const usable = data?.photos && typeof data.photos === 'object' && Array.isArray(data.sizes) && Object.keys(data.photos).length > 0
    manifest.value = usable ? Object.freeze(data) : null
    status.value = usable ? 'ready' : 'empty'
  }).catch(() => { status.value = 'error' })
}

// ---- is the envelope view worth offering? Only when a specimen on the page has one. ----
const grids = ref({})   // photo grid -> whether it shows a specimen with an envelope
export function reportGrid(id, hasEnvelope) { grids.value = { ...grids.value, [id]: hasEnvelope } }
export function forgetGrid(id) {
  const { [id]: _gone, ...rest } = grids.value
  grids.value = rest
}
const offered = computed(() => {
  if (status.value !== 'ready') return false
  const shown = Object.values(grids.value)
  return !shown.length || shown.some(Boolean)
})

export function resetEnvelopesForTest(data = null) {
  manifest.value = data
  status.value = data ? 'ready' : 'idle'
  grids.value = {}
}

export function useEnvelopeCrop() {
  return { manifest, status, offered, ensureEnvelopes }
}
