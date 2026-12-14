// Pure formatting and summary helpers for PredictionPanel.vue (curation card
// headers, subspecies suggestions, missing-reason sanitization, and recorded
// taxon tree context). No Vue reactivity or I/O.
import { speciesOf } from './taxonTree.js'
import { recordedPredictionEvidence, recordedTaxonomy } from './taxonomy.js'
import { fmtPct } from './aiCandidates.js'

// A subspecies suggestion only makes sense when the model's top subspecies belongs
// to its top predicted species AND has real confidence. The flat subspecies list
// always holds *some* trinomial, so without this guard a confident species-level
// call (e.g. Echydna punctata 99.7%, a species with no subspecies) would wrongly
// "suggest" an unrelated ~0% subspecies.
export const SUGGEST_MIN = 0.05

/**
 * Combine recorded species and subspecies into one display name, avoiding
 * duplicating the binomial prefix when subspecies is already a full trinomial.
 */
export function formatRecordedTaxon(species, subspecies) {
  if (species && subspecies) {
    return subspecies.startsWith(species) ? subspecies : `${species} ${subspecies}`
  }
  return species || ''
}

/**
 * Format calibrated top-species confidence if present and finite, else ''.
 */
export function formatCalibratedPct(pred) {
  const c = pred?.display_confidence?.species
  return typeof c === 'number' && Number.isFinite(c) ? fmtPct(c) : ''
}

/**
 * Build the "differs from recorded" badge text naming species, sex, or both.
 */
export function formatDiffersText({ ready, speciesDiffers, sexDiffers }) {
  const sp = Boolean(ready && speciesDiffers)
  const sx = Boolean(sexDiffers)
  if (sp && sx) return 'species and sex differ from recorded'
  if (sp) return 'species differs from recorded'
  if (sx) return 'sex differs from recorded'
  return ''
}

/**
 * Replace internal model terminology with user-facing copy in missing-prediction reasons.
 */
export function publicMissingReason(reason) {
  return String(reason || '')
    .replaceAll('candidate-D', 'corrected model')
    .replaceAll('OOF', 'held-out')
}

/**
 * Return the suggested trinomial subspecies name when it meets the confidence floor
 * and belongs to the top predicted species, or '' otherwise.
 */
export function suggestedSubspecies(pred, topSpeciesName, minProb = SUGGEST_MIN) {
  const top = pred?.subspecies?.[0]
  if (!top) return ''
  const [name, prob] = top
  if (!(prob >= minProb)) return ''
  if (speciesOf(name).toLowerCase() !== String(topSpeciesName || '').toLowerCase()) return ''
  return name
}

/**
 * Format chip text for a suggested subspecies (epithet + formatted probability).
 */
export function formatSuggestedSubspecies(pred, topSpeciesName, minProb = SUGGEST_MIN) {
  const name = suggestedSubspecies(pred, topSpeciesName, minProb)
  if (!name) return ''
  const prob = pred?.subspecies?.[0]?.[1]
  return `suggests ssp. ${name.split(/\s+/).pop()}${typeof prob === 'number' ? ' · ' + fmtPct(prob) : ''}`
}

/**
 * Build the `recorded` context object passed into `TaxonTree` so the recorded
 * taxon always appears in the prediction tree with any matching model evidence.
 */
export function buildRecordedTreeContext(item, pred) {
  const { species, subspecies: recordedSubsp } = recordedTaxonomy(item)
  if (!species) return null
  const subspecies = recordedSubsp ? formatRecordedTaxon(species, recordedSubsp) : ''
  return {
    species,
    subspecies,
    evidence: {
      genus: recordedPredictionEvidence(item, pred, 'genus'),
      species: recordedPredictionEvidence(item, pred, 'species'),
      subspecies: subspecies ? recordedPredictionEvidence(item, pred, 'subspecies') : null
    }
  }
}
