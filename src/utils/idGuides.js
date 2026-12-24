// Which identification guides a gallery card offers: the checked comparison plates of the AI
// Identifier (public/confirmar/) for the two names somebody has to choose between.
//   1. the recorded species against the model's first choice, when they differ (against its second
//      choice when the first has no guide);
//   2. the model's first two choices, when they are close.
// Pure; the plate and its region come from confirmarVisualRouter.js.
import { findPairForSpecies, resolveRegionalRoute } from './confirmarVisualRouter.js'
import { rankedSpecies } from './predictionPreview.js'
import { canonicalTaxon, isSpeciesName, recordedTaxonomy } from './taxonomy.js'

export const MAX_GUIDES = 2
const RUNNER_UP_MIN = 0.10    // a second choice worth comparing with the recorded species
const CLOSE_MIN = 0.15        // two close choices: the second has at least this ...
const CLOSE_GAP = 0.30        // ... and is at most this far behind the first
const UNSURE_TOP = 0.70       // below this first choice, a second one from RUNNER_UP_MIN is a rival too

const EPSILON = 1e-9          // 0.55 - 0.25 is a little over 0.30 in binary
const binomial = (name) => canonicalTaxon(canonicalTaxon(name).split(' ').slice(0, 2).join(' '))
const same = (a, b) => a.toLowerCase() === b.toLowerCase()

/** The model hesitates between its first two species. */
export function closeCall(top1, top2) {
  if (!top1 || !top2) return false
  return (top2.score >= CLOSE_MIN && top1.score - top2.score <= CLOSE_GAP + EPSILON) ||
    (top1.score < UNSURE_TOP && top2.score >= RUNNER_UP_MIN)
}

/** The pairs of species worth a guide, best first, before looking for one:
 *  groups of [a, b]; within a group only the first pair that has a guide is used. */
export function guideQuestions(item, pred) {
  const [top1, top2] = rankedSpecies(pred).map(row => ({ ...row, taxon: binomial(row.taxon) }))
  if (!top1) return []
  const named = recordedTaxonomy(item || {}).species
  const recorded = isSpeciesName(named) ? binomial(named) : ''
  const groups = []
  if (recorded && !same(recorded, top1.taxon)) {
    const pairs = [[recorded, top1.taxon]]
    if (top2 && top2.score >= RUNNER_UP_MIN && !same(top2.taxon, recorded)) pairs.push([recorded, top2.taxon])
    groups.push(pairs)
  }
  if (closeCall(top1, top2) && !same(top1.taxon, top2.taxon)) groups.push([[top1.taxon, top2.taxon]])
  return groups
}

/** The plates are about Ecuador's butterflies: none for a specimen recorded in another country. */
export function guidesApply(item) {
  const country = String(item?.Country ?? '').trim().toLowerCase()
  return ['', 'ecuador', 'na', 'not_found'].includes(country)
}

/** Side of the Andes: as recorded, else as the model was told. */
const sideOf = (item, pred) => [item?.Side_Andes, pred?.side].find(s => s === 'East' || s === 'West') || null

/**
 * At most MAX_GUIDES guides for a card, the recorded species' first:
 *   { pairId, cardId, speciesA, speciesB, region, imageUrl, imageWidth, imageHeight, altText }
 * region: only when it says something: the pair has a plate per region, or the plate is for one side
 * and the specimen's side is not known.
 */
export function specimenGuides(manifest, item, pred, { baseUrl } = {}) {
  if (!manifest?.pairs || !guidesApply(item)) return []
  const sideAndes = sideOf(item, pred)
  const guides = []
  const guideFor = ([a, b]) => {
    const pair = findPairForSpecies(manifest, { name: a }, { name: b })?.pair
    if (!pair) return null
    const card = resolveRegionalRoute(manifest, { pairId: pair.pair_id, sideAndes, locale: 'en', baseUrl })
    if (card.status !== 'active' || !card.imageUrl) return null
    return {
      pairId: card.pairId, cardId: card.cardId, speciesA: pair.species_a, speciesB: pair.species_b,
      region: card.alternateCards.length > 1 || (card.regionFallback && card.guideSide) ? card.regionBadge : null,
      imageUrl: card.imageUrl, imageWidth: card.imageWidth, imageHeight: card.imageHeight, altText: card.altText
    }
  }
  for (const pairs of guideQuestions(item, pred)) {
    let guide = null
    for (const pair of pairs) if ((guide = guideFor(pair))) break
    if (guide && !guides.some(g => g.pairId === guide.pairId)) guides.push(guide)
  }
  return guides.slice(0, MAX_GUIDES)
}
