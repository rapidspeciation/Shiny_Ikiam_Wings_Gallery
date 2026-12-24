// Loads the wing miniature of a species (utils/speciesMiniature.js), cached by canonical name.
import { useDataset } from './useDataset.js'
import { boxKeyFromName, getAllPredictions, getBoxes, loadColorLuts, loadOutlines } from './useCurationData.js'
import { approvedMiniature, isPublication } from './usePublicationView.js'
import { fieldPhotos } from '../utils/inatPhotos.js'
import { loadTaxonNames, lookupOrder } from '../utils/taxonNames.js'
import { approvedExampleOf, halfWingBox, indexBySpecies, miniatureKey, rankExamples, usableWingBox } from '../utils/speciesMiniature.js'

const KEEP = 2      // one more than needed: the specimen on the card is never its own example
const TRY = 12      // boxes looked up per species at most

let indexPromise = null
const museumCache = new Map()
const fieldCache = new Map()

function collectionIndex() {
  indexPromise ||= useDataset('collection', './data/collection.json').ensureLoaded().then(indexBySpecies)
    .catch((error) => { indexPromise = null; throw error })
  return indexPromise
}

async function museumExamples(taxon) {
  const [index, luts, predictions, outlines] = await Promise.all([
    collectionIndex(), loadColorLuts(), getAllPredictions().catch(() => ({})), loadOutlines().catch(() => ({})), loadTaxonNames()
  ])
  const rows = lookupOrder(taxon).flatMap(name => index.get(name.toLowerCase()) || [])
  const out = []
  for (const example of rankExamples(rows, { luts, predictions }).slice(0, TRY)) {
    // one forewing and hindwing, so the pattern reads at this size; the whole wing box without outlines
    const box = halfWingBox(outlines[boxKeyFromName(example.name)], example.file) || usableWingBox(await getBoxes(example.name, 'current', example.file))
    if (box) out.push({ ...example, box, source: 'museum' })
    if (out.length >= KEEP) break
  }
  return out
}

function cached(cache, key, load) {
  if (!cache.has(key)) {
    cache.set(key, load().catch(() => { cache.delete(key); return null }))
  }
  return cache.get(key)
}

/** { source: 'museum', url, name, box } | { source: 'field', thumb, observer } | null */
export async function speciesMiniature(taxon, { exclude = '', approved = null } = {}) {
  const key = miniatureKey(taxon)
  if (!key) return null
  if (isPublication()) return approvedExample(taxon, exclude, approved)
  const museum = await cached(museumCache, key, () => museumExamples(taxon))
  const example = (museum || []).find(e => e.camid !== exclude)
  if (example) return example
  const field = await cached(fieldCache, key, () => fieldPhotos(taxon, { max: 1 }))
  const photo = field?.photos?.[0]
  return photo?.thumb && photo.observer ? { source: 'field', thumb: photo.thumb, observer: photo.observer } : null
}

async function approvedExample(taxon, exclude, approved) {
  const approval = approvedMiniature(approved, taxon)
  if (!approval) return null
  const [index, luts] = await Promise.all([collectionIndex(), loadColorLuts()])
  return approvedExampleOf(index.get(miniatureKey(taxon)) || [], approval, { luts, exclude })
}
