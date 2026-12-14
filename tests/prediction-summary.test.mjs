import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SUGGEST_MIN,
  formatRecordedTaxon,
  formatCalibratedPct,
  formatDiffersText,
  publicMissingReason,
  suggestedSubspecies,
  formatSuggestedSubspecies,
  buildRecordedTreeContext
} from '../src/utils/predictionSummary.js'

test('formatRecordedTaxon combines binomial and epithet without duplicating the species prefix', () => {
  assert.equal(formatRecordedTaxon('Heliconius erato', 'lativitta'), 'Heliconius erato lativitta')
  assert.equal(formatRecordedTaxon('Heliconius erato', 'Heliconius erato lativitta'), 'Heliconius erato lativitta')
  assert.equal(formatRecordedTaxon('Heliconius erato', ''), 'Heliconius erato')
  assert.equal(formatRecordedTaxon('', 'lativitta'), '')
})

test('formatCalibratedPct formats valid calibrated confidence and returns empty otherwise', () => {
  assert.equal(formatCalibratedPct({ display_confidence: { species: 0.914 } }), '91%')
  assert.equal(formatCalibratedPct({ display_confidence: { species: 0.998 } }), '>99%')
  assert.equal(formatCalibratedPct({ display_confidence: { species: NaN } }), '')
  assert.equal(formatCalibratedPct({}), '')
  assert.equal(formatCalibratedPct(null), '')
})

test('publicMissingReason sanitizes internal model jargon for public display', () => {
  assert.equal(publicMissingReason('No candidate-D OOF score available'), 'No corrected model held-out score available')
  assert.equal(publicMissingReason(''), '')
  assert.equal(publicMissingReason(null), '')
})

test('suggestedSubspecies and formatSuggestedSubspecies gate on species match and confidence floor', () => {
  assert.equal(SUGGEST_MIN, 0.05)
  const matching = { subspecies: [['Heliconius erato lativitta', 0.42]] }
  assert.equal(suggestedSubspecies(matching, 'Heliconius erato'), 'Heliconius erato lativitta')
  assert.equal(formatSuggestedSubspecies(matching, 'Heliconius erato'), 'suggests ssp. lativitta · 42%')

  // Unrelated species trinomial is ignored
  assert.equal(suggestedSubspecies(matching, 'Mechanitis polymnia'), '')
  assert.equal(formatSuggestedSubspecies(matching, 'Mechanitis polymnia'), '')

  // Below confidence floor is ignored
  const weak = { subspecies: [['Heliconius erato lativitta', 0.04]] }
  assert.equal(suggestedSubspecies(weak, 'Heliconius erato'), '')
  assert.equal(formatSuggestedSubspecies(weak, 'Heliconius erato'), '')
})

test('buildRecordedTreeContext produces null without recorded species and preserves evidence when present', () => {
  assert.equal(buildRecordedTreeContext({}, {}), null)

  const item = { Genus: 'Morpho', Species: 'Morpho helenor', Subspecies_Form: 'theodorus' }
  const pred = {
    species: [['Morpho aega', 0.7, 0]],
    rec: { species: 'Morpho helenor', species_p: 0.17, subsp: 'Morpho helenor theodorus', subsp_p: 0.08, oor: 1 }
  }
  const ctx = buildRecordedTreeContext(item, pred)
  assert.equal(ctx.species, 'Morpho helenor')
  assert.equal(ctx.subspecies, 'Morpho helenor theodorus')
  assert.deepEqual(ctx.evidence.species, { confidence: 0.17, oor: true })
  assert.deepEqual(ctx.evidence.subspecies, { confidence: 0.08, oor: true })

  // Species-only record leaves subspecies evidence null
  const spOnly = buildRecordedTreeContext({ Genus: 'Morpho', Species: 'Morpho helenor' }, pred)
  assert.equal(spOnly.subspecies, '')
  assert.equal(spOnly.evidence.subspecies, null)
})

test('formatDiffersText covers all ready/species/sex combinations', () => {
  assert.equal(formatDiffersText({ ready: true, speciesDiffers: true, sexDiffers: true }), 'species and sex differ from recorded')
  assert.equal(formatDiffersText({ ready: true, speciesDiffers: true, sexDiffers: false }), 'species differs from recorded')
  assert.equal(formatDiffersText({ ready: true, speciesDiffers: false, sexDiffers: true }), 'sex differs from recorded')
  assert.equal(formatDiffersText({ ready: false, speciesDiffers: true, sexDiffers: false }), '')
})
