// Small helpers for the AI Identifier results view, built from rankLeaves()
// output (so they already reflect the current geographic re-rank). The tree
// itself lives in taxonTree.js. Unit tested in tests/ai-candidates.test.mjs.

// Below this top-species probability the results show the "Uncertain" banner
// (uncalibrated and demo predictions).
export const LOW_CONFIDENCE = 0.5
// With a calibrated head: below this raw top-species probability the call is
// uncertain. The ithomiini_database identifier uses the same cut (0.70), which the
// smooth Beta calibration maps to about 86% calibrated confidence.
export const CALIBRATED_SPECIES_CUT = 0.7
// Calibrated confidence boundary between "Moderate confidence" and "Low confidence" hints.
export const MODERATE_CONFIDENCE = 0.6

// Rounded percentage; never "100%" (a rounded 100 reads as certainty), so ">99%".
export function fmtPct(p) {
  if (typeof p !== 'number' || Number.isNaN(p)) return ''
  if (p > 0 && p < 0.005) return '<1%'
  if (p >= 0.995) return '>99%'
  return `${Math.round(p * 100)}%`
}

// Probability + off-region flag of a genus, species or subspecies in the ranked prediction.
export function taxonInfo(pred, taxon) {
  if (!pred || !taxon) return null
  for (const [sp, p, oor, subs] of pred.species || []) {
    if (sp === taxon) return { taxon, prob: p, oor: !!oor, rank: 'species' }
    for (const [ss, sp2, o2] of subs || []) if (ss === taxon) return { taxon, prob: sp2, oor: !!o2, rank: 'subspecies' }
  }
  for (const [ss, p, oor] of pred.subspecies_all || pred.subspecies || []) if (ss === taxon) return { taxon, prob: p, oor: !!oor, rank: 'subspecies' }
  for (const [sp, p, oor] of pred.species_all || []) if (sp === taxon) return { taxon, prob: p, oor: !!oor, rank: 'species' }
  for (const [g, p, oor] of pred.genus_all || pred.genus || []) if (g === taxon) return { taxon, prob: p, oor: !!oor, rank: 'genus' }
  return null
}

// Banner text when the top species is a weak call ('' when it is not). The location
// advice is not repeated here: the "Where taken?" chips above already say it.
// With a calibrated confidence (pred.display_confidence) the banner names that
// number, so it never contradicts the "Top match" card.
export function lowConfidenceMessage(pred, hasLocation = false) {
  const top = pred?.species?.[0]
  if (!top || typeof top[1] !== 'number') return ''
  const cal = pred?.display_confidence?.species
  if (typeof cal === 'number' && Number.isFinite(cal)) {
    if (!(top[1] < CALIBRATED_SPECIES_CUT)) return ''
    return `Uncertain: ${fmtPct(cal)} calibrated confidence. Compare the candidates below.`
  }
  if (!(top[1] < LOW_CONFIDENCE)) return ''
  return `Uncertain: the top guess is only ${fmtPct(top[1])}. Compare the candidates below.`
}
