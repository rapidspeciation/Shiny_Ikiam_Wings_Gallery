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
// Thresholds for naming a species' dominant predicted subspecies (matching ithomiini_database):
// the top subspecies leaf must carry at least 0.5% absolute probability and >= 20% of its species' score.
export const SSP_MIN = 0.005
export const SSP_SHARE = 0.2

// Rounded percentage; never "100%" (a rounded 100 reads as certainty), so ">99%".
export function fmtPct(p) {
  if (typeof p !== 'number' || Number.isNaN(p)) return ''
  if (p > 0 && p < 0.005) return '<1%'
  if (p >= 0.995) return '>99%'
  return `${Math.round(p * 100)}%`
}

// Subspecies epithet from a trinomial ("Heliconius erato lativitta" -> "lativitta"; "" otherwise).
export function subspeciesEpithet(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  return parts.length >= 3 ? parts.slice(2).join(' ') : ''
}

// Abbreviated genus form ("Heliconius erato lativitta" -> "H. erato lativitta").
export function shortTaxonName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  return parts.length >= 2 ? `${parts[0][0]}. ${parts.slice(1).join(' ')}` : (parts[0] || '')
}

// Dominant predicted subspecies for a selected species ('' when none clears SSP_MIN and SSP_SHARE).
export function preferredSubspeciesFor(pred, species) {
  const sp = String(species || '').trim()
  if (!pred || !sp || sp.split(/\s+/).length !== 2) return ''
  const lc = sp.toLowerCase()
  const row = (pred.species || []).find((r) => String(r[0] || '').toLowerCase() === lc)
  let spProb = row ? row[1] : null
  let subs = row ? (row[3] || []) : []
  if (!row) {
    const allRow = (pred.species_all || []).find((r) => String(r[0] || '').toLowerCase() === lc)
    if (!allRow) return ''
    spProb = allRow[1]
    const prefix = `${lc} `
    subs = (pred.subspecies_all || pred.subspecies || [])
      .filter((r) => String(r[0] || '').toLowerCase().startsWith(prefix) && String(r[0] || '').trim().split(/\s+/).length >= 3)
  }
  if (typeof spProb !== 'number' || !(spProb > 0) || !subs.length) return ''
  let best = null
  for (const s of subs) {
    if (s && typeof s[1] === 'number' && (!best || s[1] > best[1])) best = s
  }
  if (!best) return ''
  return best[1] >= SSP_MIN && best[1] >= SSP_SHARE * spProb ? best[0] : ''
}

// Dominant predicted subspecies for the top predicted species, for the "Top match" card (null if none).
export function topMatchSubspecies(pred) {
  const top = pred?.species?.[0]
  if (!top || typeof top[1] !== 'number' || !(top[1] > 0)) return null
  const name = preferredSubspeciesFor(pred, top[0])
  if (!name) return null
  const subs = top[3] || []
  const hit = subs.find((s) => s[0] === name) || (pred.subspecies_all || pred.subspecies || []).find((s) => s[0] === name)
  if (!hit || typeof hit[1] !== 'number') return null
  return {
    name,
    shortName: shortTaxonName(name),
    epithet: subspeciesEpithet(name),
    prob: hit[1],
    share: hit[1] / top[1],
  }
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
