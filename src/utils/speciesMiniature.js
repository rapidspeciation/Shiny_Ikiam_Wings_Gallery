// The small wing picture beside a predicted species: a calibrated dorsal photo of ANOTHER specimen
// of that species, else a field photo. Pure ranking; loading is in composables/useSpeciesMiniature.js.
import { canonicalTaxon, recordedTaxonomy, predictionRank } from './taxonomy.js'
import { parseWireEntry } from './colorCalibration.js'
import { selectSplitPair } from './wingComposite.js'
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

export const miniatureKey = (taxon) => canonicalTaxon(taxon).toLowerCase()
