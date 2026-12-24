// Which species rows a gallery card shows: the model's leader, close rivals, and always the
// recorded species when the two disagree. Pure; scores are never rescaled.
import { canonicalTaxon, isSpeciesName, recordedTaxonomy } from './taxonomy.js'

export const PREVIEW_MIN_SCORE = 0.05   // rivals below this stay behind the disclosure
export const PREVIEW_MAX_ROWS = 3

const same = (a, b) => canonicalTaxon(a).toLowerCase() === canonicalTaxon(b).toLowerCase()

/** The stored species with a usable score, best first (ties keep the stored order). */
export function rankedSpecies(pred) {
  return (Array.isArray(pred?.species) ? pred.species : [])
    .filter(row => Array.isArray(row) && canonicalTaxon(row[0]) && Number.isFinite(row[1]) && row[1] >= 0 && row[1] <= 1)
    .map(([taxon, score]) => ({ taxon: canonicalTaxon(taxon), score }))
    .sort((a, b) => b.score - a.score)
}

/**
 * { rows, hidden, weak, differs, leader }
 *   rows: { taxon, score | null, predicted, recorded, pinned } in order; score null = not in the model's list
 *   hidden: stored species not among the rows
 */
export function predictionPreview(item, pred) {
  const ranked = rankedSpecies(pred)
  if (!ranked.length) return { rows: [], hidden: 0, weak: false, differs: false, leader: null }
  // a specimen recorded only to family, tribe or genus cannot disagree about the species
  const named = recordedTaxonomy(item || {}).species
  const recorded = isSpeciesName(named) ? named : ''
  const leader = ranked[0]
  const weak = leader.score < PREVIEW_MIN_SCORE
  const differs = Boolean(recorded) && !same(leader.taxon, recorded)

  const shown = weak ? [] : ranked.filter((row, i) => i === 0 || row.score >= PREVIEW_MIN_SCORE).slice(0, PREVIEW_MAX_ROWS)
  const rows = shown.map((row, i) => ({
    ...row, predicted: i === 0, recorded: Boolean(recorded) && same(row.taxon, recorded), pinned: false
  }))
  if (differs && !rows.some(row => row.recorded)) {
    const stored = ranked.find(row => same(row.taxon, recorded))
    rows.push({ taxon: canonicalTaxon(recorded), score: stored ? stored.score : null, predicted: false, recorded: true, pinned: true })
  }
  const hidden = ranked.length - rows.filter(row => row.score !== null).length
  return { rows, hidden, weak, differs, leader }
}

/** Label of the button under the rows; '' when there is nothing more to show. */
export function disclosureLabel({ hidden, weak }, open = false) {
  if (!hidden) return ''
  if (open) return 'Hide full list'   // it opens the whole tree, not only the hidden rows
  const noun = weak ? 'candidate' : 'lower prediction'
  return `Show ${hidden} ${noun}${hidden === 1 ? '' : 's'}`
}
