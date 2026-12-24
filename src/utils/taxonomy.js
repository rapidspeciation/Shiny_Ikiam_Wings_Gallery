// Shared taxonomy comparison rules for candidate-D review.  The immutable
// recorded fields and model fields stay separate; this module only supplies
// canonical labels for comparison and display.

export const REVIEW_RANKS = ['genus', 'species', 'subspecies']
export const AUDIT_RANKS = ['family', 'subfamily', 'tribe', ...REVIEW_RANKS]

export const TAXON_ALIASES = Object.freeze({
  'vanessa brasiliensis': 'Vanessa braziliensis',
  'oleria onega jaranilla': 'Oleria onega janarilla'
})

function clean(value) {
  if (value === null || value === undefined) return ''
  const text = String(value).trim().replace(/\s+/g, ' ')
  return ['', 'na', 'none', 'null'].includes(text.toLowerCase()) ? '' : text
}

/** "Genus epithet", not a family or tribe, a bare genus, or "Genus sp." */
export function isSpeciesName(value) {
  const parts = clean(value).split(' ')
  return parts.length >= 2 && !/[()]/.test(parts.join('')) && !/^(sp|spp)\.?$/i.test(parts[1])
}

/** Family, subfamily and tribe names are not set in italics. */
export const isAboveGenus = (value) => /\((family|subfamily|tribe)\)|^\S+(idae|inae|ini)$/i.test(clean(value))

export function canonicalTaxon(value) {
  const text = clean(value)
  return TAXON_ALIASES[text.toLowerCase()] || text
}

function firstValue(item, ...keys) {
  for (const key of keys) {
    const value = clean(item?.[key])
    if (value) return value
  }
  return ''
}

// Collection, insectary, and CRISPR rows use slightly different field names.
// This fallback is intentionally record-only: it never reads model truth.
export function recordedTaxonomy(item = {}) {
  const full = firstValue(item, 'SPECIES', 'Stock_of_origin')
  const fullParts = full.split(/\s+/)
  let species = firstValue(item, 'Species')
  let subspecies = firstValue(item, 'Subspecies_Form')
  if (!species && fullParts.length >= 2) species = fullParts.slice(0, 2).join(' ')
  if (!subspecies && fullParts.length >= 3) subspecies = fullParts.slice(2).join(' ')
  let genus = firstValue(item, 'Genus') || species.split(/\s+/)[0] || fullParts[0] || ''
  genus = canonicalTaxon(genus)
  species = canonicalTaxon(species)
  subspecies = canonicalTaxon(subspecies)
  if (species && genus && species.toLowerCase().startsWith(`${genus.toLowerCase()} `)) {
    species = `${genus} ${species.slice(genus.length + 1).trim()}`
  }
  if (subspecies && species && !subspecies.toLowerCase().startsWith(`${species.toLowerCase()} `)) {
    subspecies = `${species} ${subspecies}`
  }
  // Apply full-name overlays after expanding a bare recorded epithet.
  subspecies = canonicalTaxon(subspecies)
  return {
    family: canonicalTaxon(firstValue(item, 'Family', ' Family')),
    subfamily: canonicalTaxon(firstValue(item, 'Subfamily')),
    tribe: canonicalTaxon(firstValue(item, 'Tribe')),
    genus,
    species,
    subspecies
  }
}

export function predictionRank(pred, rank) {
  if (!pred) return null
  const verified = pred.rank_predictions?.[rank]
  if (verified && typeof verified === 'object' && !Array.isArray(verified)) {
    return {
      label: canonicalTaxon(verified.prediction),
      rawLabel: clean(verified.prediction),
      confidence: typeof verified.confidence === 'number' ? verified.confidence : null,
      top5Correct: verified.top5_correct === true,
      top5Available: verified.top5_available === true,
      top5LabelsAvailable: verified.top5_labels_available === true
    }
  }
  const row = Array.isArray(pred[rank]) ? pred[rank][0] : null
  if (!Array.isArray(row) || !row[0]) return null
  return {
    label: canonicalTaxon(row[0]),
    rawLabel: clean(row[0]),
    confidence: typeof row[1] === 'number' ? row[1] : null,
    top5Correct: null,
    top5Available: false,
    top5LabelsAvailable: false
  }
}

export function recordedPredictionEvidence(item, pred, rank) {
  const recorded = recordedTaxonomy(item)[rank]
  if (!recorded || !pred) return null
  const arrayRow = Array.isArray(pred[rank])
    ? pred[rank].find(row => canonicalTaxon(row?.[0]).toLowerCase() === recorded.toLowerCase())
    : null
  if (arrayRow && Number.isFinite(arrayRow[1])) {
    return { confidence: arrayRow[1], oor: arrayRow[2] === 1 }
  }

  const embeddedKey = rank === 'subspecies' ? 'subsp' : rank
  const probabilityKey = rank === 'subspecies' ? 'subsp_p' : `${rank}_p`
  const embeddedLabel = canonicalTaxon(pred.rec?.[embeddedKey])
  if (!embeddedLabel || embeddedLabel.toLowerCase() !== recorded.toLowerCase()) return null
  const confidence = pred.rec?.[probabilityKey]
  if (!Number.isFinite(confidence)) return null
  return { confidence, oor: pred.rec?.oor === 1 }
}

export function rankComparison(item, pred, rank) {
  const itemRecorded = recordedTaxonomy(item)
  // Recorded truth always comes from the authoritative gallery row.  The
  // prediction payload is model output only and may contain stale evaluation
  // truth from a different CAMID join.
  const recorded = canonicalTaxon(itemRecorded[rank])
  let recordedRaw = clean(item?.[rank === 'subspecies' ? 'Subspecies_Form' : rank === 'species' ? 'Species' : rank === 'genus' ? 'Genus' : rank === 'family' ? 'Family' : rank === 'subfamily' ? 'Subfamily' : 'Tribe']) || recorded
  // The source records often store a bare subspecies epithet while the frozen
  // model call is a full trinomial.  Expand that formatting variant before
  // deciding whether a difference is a true synonym-only change.
  if (rank === 'subspecies' && recordedRaw && recordedRaw.split(/\s+/).length < 3) {
    const species = itemRecorded.species
    if (species && !recordedRaw.toLowerCase().startsWith(`${species.toLowerCase()} `)) {
      recordedRaw = `${species} ${recordedRaw}`
    }
  }
  const model = predictionRank(pred, rank)
  if (!model || !recorded) {
    return {
      rank,
      recorded,
      recordedRaw,
      predicted: model?.label || '',
      predictedRaw: model?.rawLabel || '',
      confidence: model?.confidence ?? null,
      top5Correct: model?.top5Correct ?? null,
      top5Available: model?.top5Available ?? false,
      top5LabelsAvailable: model?.top5LabelsAvailable ?? false,
      status: 'missing',
      canonicalEqual: false,
      synonymOnly: false
    }
  }
  const canonicalEqual = model.label.toLowerCase() === recorded.toLowerCase()
  const synonymOnly = canonicalEqual && model.rawLabel.toLowerCase() !== recordedRaw.toLowerCase()
  return {
    rank,
    recorded,
    recordedRaw,
    predicted: model.label,
    predictedRaw: model.rawLabel,
    confidence: model.confidence,
    top5Correct: model.top5Correct,
    top5Available: model.top5Available,
    top5LabelsAvailable: model.top5LabelsAvailable,
    status: synonymOnly ? 'synonym-only' : (canonicalEqual ? 'agreement' : 'disagreement'),
    canonicalEqual,
    synonymOnly
  }
}

// The card's chips and the "Model vs recorded" filter both use these two. A specimen recorded only
// to family, tribe or genus neither agrees nor disagrees about the species.
const comparable = (item, rank) => rank !== 'species' || isSpeciesName(recordedTaxonomy(item).species)

export function predictionDiffers(item, pred, rank = 'species') {
  return comparable(item, rank) && rankComparison(item, pred, rank).status === 'disagreement'
}

export function predictionMatches(item, pred, rank = 'species') {
  return comparable(item, rank) && ['agreement', 'synonym-only'].includes(rankComparison(item, pred, rank).status)
}

export function modelLabel(pred, rank = 'species') {
  return predictionRank(pred, rank)?.label || ''
}
