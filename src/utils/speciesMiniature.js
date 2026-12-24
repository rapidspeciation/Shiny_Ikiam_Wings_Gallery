// The small wing picture beside a predicted species: a calibrated dorsal photo of ANOTHER specimen
// of that species, else a field photo. Pure ranking; loading is in composables/useSpeciesMiniature.js.
import { canonicalTaxon, recordedTaxonomy, predictionRank } from './taxonomy.js'
import { parseWireEntry } from './colorCalibration.js'
import { computePhotoSplitMeta, parseOutlinePathBox, selectSplitPair } from './wingComposite.js'
import { driveFileId } from './wingBoxes.js'

export const stemOf = (name) => String(name || '').replace(/\.[^.]*$/, '')

/** species (lower case) -> collection rows, built once per dataset. */
export function indexBySpecies(rows) {
  const index = new Map()
  for (const row of rows || []) {
    const species = recordedTaxonomy(row).species.toLowerCase()
    if (!species || !row.all_photos?.length) continue
    if (!index.has(species)) index.set(species, [])
    index.get(species).push(row)
  }
  return index
}

/** Best examples first: no calibration flag, then a specimen the model also calls this species. */
export function rankExamples(rows, { luts = {}, predictions = {} } = {}) {
  const out = []
  for (const row of rows || []) {
    const photo = selectSplitPair(row.all_photos)?.dorsal
    const file = driveFileId(photo?.URL_to_view)
    const lut = photo && luts[stemOf(photo.Name)]
    if (!file || !lut) continue
    const flagged = Boolean(parseWireEntry(lut)?.flags)
    const model = predictionRank(predictions[row.CAM_ID], 'species')?.label
    const agrees = Boolean(model) && model.toLowerCase() === recordedTaxonomy(row).species.toLowerCase()
    out.push({ camid: row.CAM_ID, name: photo.Name, url: photo.URL_to_view, file, rank: (flagged ? 2 : 0) + (agrees ? 0 : 1) })
  }
  return out.sort((a, b) => a.rank - b.rank || String(a.camid).localeCompare(String(b.camid)))
}

/** The union wing box is wide enough to read at 48 × 40 px and not a stray sliver. */
export function usableWingBox(rows) {
  const box = Array.isArray(rows) && rows.length === 1 ? rows[0]?.box : null
  if (!box || box.length !== 4 || !box.every(Number.isFinite)) return null
  const w = box[2] - box[0], h = box[3] - box[1]
  return w >= 0.12 && h >= 0.1 && w / h > 0.6 && w / h < 2.2 ? box : null
}

const HALF_MARGIN = 0.03

/** One forewing and its hindwing, [left, top, right, bottom], from a photo's wing outlines: the left
 *  pair when complete, else the right one. Never crosses the seam. Null without a seam or a full pair. */
export function halfWingBox(entry, file) {
  if (!entry || entry.file !== file) return null
  const { layout, seam_x: seam } = computePhotoSplitMeta(entry)
  if (layout === 'u' || !Number.isFinite(seam)) return null
  const pairs = ['l', 'r'].map(side => entry.w.filter(w => w[1] === side))
    .filter(ws => ws.length === 2 && ws.some(w => w[0] === 'fw') && ws.some(w => w[0] === 'hw'))
    .map(ws => ws.map(w => parseOutlinePathBox(w[2]))).filter(boxes => boxes.every(Boolean))
    .map(b => [Math.min(b[0][0], b[1][0]), Math.min(b[0][1], b[1][1]), Math.max(b[0][2], b[1][2]), Math.max(b[0][3], b[1][3])])
    .sort((a, b) => a[0] - b[0])
  if (!pairs.length) return null
  const [l, t, r, b] = pairs[0], dx = (r - l) * HALF_MARGIN, dy = (b - t) * HALF_MARGIN
  const left = r <= seam
  const box = [Math.max(left ? 0 : seam, l - dx), Math.max(0, t - dy), Math.min(left ? seam : 1, r + dx), Math.min(1, b + dy)]
    .map(v => Math.round(v * 1e4) / 1e4)
  return box[2] - box[0] >= 0.06 && box[3] - box[1] >= 0.1 ? box : null
}

/** Publication view: the approved file of a species with its approved crop, never a live wing box. */
export function approvedExampleOf(rows, approval, { luts = {}, exclude = '' } = {}) {
  if (!approval) return null
  const example = rankExamples(rows, { luts }).find(e => e.file === approval.file)
  return example && example.camid !== exclude ? { ...example, box: approval.crop, source: 'museum' } : null
}

export const miniatureKey = (taxon) => canonicalTaxon(taxon).toLowerCase()
