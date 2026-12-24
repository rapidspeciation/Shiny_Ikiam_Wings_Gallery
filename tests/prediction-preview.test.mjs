import test from 'node:test'
import assert from 'node:assert/strict'
import { disclosureLabel, predictionPreview, rankedSpecies } from '../src/utils/predictionPreview.js'
import { isAboveGenus } from '../src/utils/taxonomy.js'
import { sexStrip } from '../src/utils/sexPrediction.js'
import { indexBySpecies, rankExamples, usableWingBox } from '../src/utils/speciesMiniature.js'

const item = (Species, extra = {}) => ({ Species, ...extra })
const names = (p) => p.rows.map(r => r.taxon)

test('the leader and at most two rivals at 5 % or more show, best first, scores untouched', () => {
  const p = predictionPreview(item('Aa one'), { species: [['Aa two', 0.2], ['Aa one', 0.5], ['Aa three', 0.05], ['Aa four', 0.05], ['Aa five', 0.01]] })
  assert.deepEqual(p.rows.map(r => [r.taxon, r.score]), [['Aa one', 0.5], ['Aa two', 0.2], ['Aa three', 0.05]])
  assert.equal(p.hidden, 2)
  assert.equal(p.differs, false)
  assert.deepEqual([p.rows[0].predicted, p.rows[0].recorded], [true, true])
})

test('the 5 % rule is applied before rounding, and ties keep the stored order', () => {
  assert.deepEqual(names(predictionPreview(item('Aa one'), { species: [['Aa one', 0.9], ['Aa two', 0.0499]] })), ['Aa one'])
  assert.deepEqual(names(predictionPreview(item('Bb x'), { species: [['Bb x', 0.3], ['Bb y', 0.3], ['Bb z', 0.3], ['Bb w', 0.1]] })), ['Bb x', 'Bb y', 'Bb z'])
})

test('a specimen recorded above species is not called a disagreement', () => {
  const pred = { species: [['Aa one', 0.5], ['Aa two', 0.2]] }
  for (const name of ['Lycaenidae (family)', 'Riodinidae', 'Hypothyris sp.', '']) {
    const p = predictionPreview(item(name), pred)
    assert.equal(p.differs, false, name)
    assert.deepEqual(names(p), ['Aa one', 'Aa two'], name)
  }
  assert.equal(predictionPreview(item('Aa three'), pred).differs, true)
  assert.deepEqual(['Lycaenidae (family)', 'Riodinidae', 'Satyrini (tribe)', 'Hypothyris sp.', 'Mechanitis polymnia'].map(isAboveGenus), [true, true, true, false, false])
})

test('unusable scores are dropped', () => {
  const pred = { species: [['Aa one', NaN], ['Aa two', 1.2], ['', 0.4], ['Aa three', -0.1], null, ['Aa four', 0.4], ['Aa five', '0.9']] }
  assert.deepEqual(rankedSpecies(pred), [{ taxon: 'Aa four', score: 0.4 }])
  for (const empty of [null, undefined, {}, { species: [] }]) {
    assert.deepEqual(predictionPreview(item('Aa one'), empty), { rows: [], hidden: 0, weak: false, differs: false, leader: null })
  }
})

test('a recorded species that differs is always a row: tagged, pinned with its score, or "not in top 5"', () => {
  const species = [['Aa one', 0.5], ['Aa two', 0.2], ['Aa three', 0.1], ['Aa four', 0.08], ['Aa five', 0.01]]
  const inside = predictionPreview(item('Aa two'), { species })
  assert.deepEqual(names(inside), ['Aa one', 'Aa two', 'Aa three'])
  assert.deepEqual(inside.rows.map(r => r.recorded), [false, true, false])
  assert.equal(inside.hidden, 2)

  const below = predictionPreview(item('Aa five'), { species })
  assert.deepEqual(below.rows.at(-1), { taxon: 'Aa five', score: 0.01, predicted: false, recorded: true, pinned: true })
  assert.equal(below.rows.length, 4)
  assert.equal(below.hidden, 1)

  const absent = predictionPreview(item('Zz nine'), { species })
  assert.deepEqual(absent.rows.at(-1), { taxon: 'Zz nine', score: null, predicted: false, recorded: true, pinned: true })
  assert.equal(absent.hidden, 2)
})

test('a leader under 5 % collapses every candidate but still pins a differing recorded species', () => {
  const species = [['Aa one', 0.04], ['Aa two', 0.03]]
  const absent = predictionPreview(item('Zz nine'), { species })
  assert.equal(absent.weak, true)
  assert.deepEqual(names(absent), ['Zz nine'])
  assert.equal(disclosureLabel(absent), 'Show 2 candidates')
  const agrees = predictionPreview(item('Aa one'), { species })
  assert.deepEqual([agrees.rows.length, agrees.differs, agrees.hidden], [0, false, 2])
})

test('no recorded species means nothing differs; aliases count as the same species', () => {
  assert.equal(predictionPreview(item(null), { species: [['Aa one', 0.9]] }).differs, false)
  assert.equal(predictionPreview(item('Vanessa brasiliensis'), { species: [['Vanessa braziliensis', 0.9]] }).differs, false)
})

test('the disclosure names what it opens: plural, singular, nothing', () => {
  assert.equal(disclosureLabel({ hidden: 4, weak: false }), 'Show 4 lower predictions')
  assert.equal(disclosureLabel({ hidden: 1, weak: false }), 'Show 1 lower prediction')
  assert.equal(disclosureLabel({ hidden: 1, weak: true }, true), 'Hide 1 candidate')
  assert.equal(disclosureLabel({ hidden: 0, weak: false }), '')
})

test('the sex line only says "differs" for a recorded sex against a supported prediction', () => {
  const pred = (over = {}) => ({ sex: 'female', confidence: 0.92, supported: true, species: 'Aa one', ...over })
  const differs = sexStrip({ Sex: 'male' }, pred(), 'Aa one')
  assert.deepEqual([differs.recorded.text, differs.predicted.text, differs.differs], ['♂ Male', '♀ Female · 92%', true])
  assert.equal(sexStrip({ Sex: 'female' }, pred(), 'Aa one').differs, false)
  for (const over of [{ supported: false }, { confidence: 0.79 }, { species: 'Bb two' }, { conditioning_species: 'Bb two' }]) {
    const s = sexStrip({ Sex: 'male' }, pred(over), 'Aa one')
    assert.deepEqual([s.predicted.state, s.predicted.text, s.differs], ['uncertain', 'Uncertain', false], JSON.stringify(over))
  }
  const none = sexStrip({ Sex: 'male' }, null, 'Aa one')
  assert.deepEqual([none.predicted.text, none.differs], ['Unavailable', false])
  for (const Sex of [null, '', 'NA', 'NOT_COLLECTED']) {
    const s = sexStrip({ Sex }, pred(), 'Aa one')
    assert.deepEqual([s.recorded.text, s.differs], ['Not recorded', false])
  }
  assert.deepEqual([sexStrip({ Sex: 'male ?' }, pred(), 'Aa one').recorded.text, sexStrip({ Sex: 'male ?' }, pred(), 'Aa one').differs], ['♂ Male?', false])
})

test('miniatures: calibrated photos only, unflagged and model-agreeing specimens first', () => {
  const row = (id) => ({ CAM_ID: id, Species: 'Aa one', all_photos: ['d', 'v'].map(s => ({ Name: `${id}${s}.JPG`, URL_to_view: `https://drive.google.com/uc?id=${id}${s}` })) })
  const rows = [row('S1'), row('S2'), row('S3'), row('S4')]
  const luts = { S1d: ['x', 1], S2d: 'x', S4d: 'x' }
  const predictions = { S2: { species: [['Bb two', 0.9]] }, S4: { species: [['Aa one', 0.9]] } }
  assert.deepEqual(rankExamples(indexBySpecies(rows).get('aa one'), { luts, predictions }).map(e => e.camid), ['S4', 'S2', 'S1'])
  assert.deepEqual(usableWingBox([{ box: [0.3, 0.3, 0.6, 0.6] }]), [0.3, 0.3, 0.6, 0.6])
  for (const bad of [[], null, [{ box: [0.3, 0.3, 0.35, 0.6] }], [{ box: [0, 0, 1, NaN] }]]) assert.equal(usableWingBox(bad), null)
})
