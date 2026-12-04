// Smooth Beta display calibration of the AI Identifier: the formula and its sealed
// golden values, parameter parsing, the recalculation after the location prior
// (raw shares and order unchanged), the legacy fallback, the /metadata fallback in
// predictOne, and the calibrated low-confidence banner text.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { lowConfidenceMessage } from '../src/utils/aiCandidates.js'

// the sealed calibration of the served head (species and genus)
const CAL = {
  species_slot1_frozen: { a: 0.88064, b: 0.979115, c: 0.944051 },
  genus_slot1_frozen: { a: 1.167092, b: 1.144634, c: 2.180142 },
}
const fileFetch = async (u) => new Response(await readFile(u))

let vite, predict, spatial, gp
test.before(async () => {
  vite = await createServer({ configFile: 'vite.config.js', server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  predict = await vite.ssrLoadModule('/src/utils/aiPredict.js')
  spatial = await vite.ssrLoadModule('/src/utils/geoSpatial.js')
  gp = await new spatial.GeoPrior('public/data/geo_prior', fileFetch).load()
})
test.after(async () => { await vite?.close() })

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`)

test('evalBetaDisplay matches the sealed golden values', () => {
  const cal = predict.parseBetaDisplayCal(CAL)
  close(predict.evalBetaDisplay(0.5, cal.species), 0.733472)
  close(predict.evalBetaDisplay(0.5, cal.genus), 0.897023)
  close(predict.evalBetaDisplay(0.7, cal.species), 0.859214)
  close(predict.evalBetaDisplay(0.8, cal.genus), 0.977289)
  // clamped at the ends, never NaN or exactly 0 / 1
  for (const p of [0, 1, -1, 2]) {
    const v = predict.evalBetaDisplay(p, cal.species)
    assert.ok(Number.isFinite(v) && v > 0 && v < 1, `${p} -> ${v}`)
  }
})

test('the calibration is strictly increasing in the probability', () => {
  const cal = predict.parseBetaDisplayCal(CAL)
  for (const params of [cal.species, cal.genus]) {
    let prev = -1
    for (let i = 1; i < 1000; i++) {
      const v = predict.evalBetaDisplay(i / 1000, params)
      assert.ok(v > prev, `not increasing at ${i / 1000}`)
      prev = v
    }
  }
})

test('parseBetaDisplayCal validates both pairs and keeps the method', () => {
  const cal = predict.parseBetaDisplayCal(CAL)
  assert.deepEqual(cal.species, CAL.species_slot1_frozen)
  assert.deepEqual(cal.genus, CAL.genus_slot1_frozen)
  assert.equal(cal.method, 'v3_11_beta_slot1')
  const plain = predict.parseBetaDisplayCal({ species: { a: 1, b: 1, c: 0 }, genus: { a: '2', b: 0.5, c: -1 }, method: 'custom' })
  assert.deepEqual(plain, { species: { a: 1, b: 1, c: 0 }, genus: { a: 2, b: 0.5, c: -1 }, method: 'custom' })
  // the frozen pair wins over the plain one
  assert.deepEqual(predict.parseBetaDisplayCal({ ...CAL, species: { a: 9, b: 9, c: 9 } }).species, CAL.species_slot1_frozen)
  for (const bad of [null, undefined, 'x', 3, {}, { species: CAL.species_slot1_frozen },
    { species: { a: 0.04, b: 1, c: 0 }, genus: CAL.genus_slot1_frozen },
    { species: { a: 1, b: 0.01, c: 0 }, genus: CAL.genus_slot1_frozen },
    { species: { a: 1, b: 1, c: NaN }, genus: CAL.genus_slot1_frozen },
    { species: { a: 1, b: 1, c: Infinity }, genus: CAL.genus_slot1_frozen },
    { species: { a: 1, b: 1 }, genus: CAL.genus_slot1_frozen }]) {
    assert.equal(predict.parseBetaDisplayCal(bad), null, JSON.stringify(bad))
  }
})

test('computeDisplayConfidence: top species and its genus, rounded to 4 decimals', () => {
  const ge = new Map([['Mechanitis', 0.8], ['Melinaea', 0.15], ['Oleria', 0.05]])
  const dc = predict.computeDisplayConfidence(CAL, { name: 'Mechanitis messenoides', p: 0.7 }, ge)
  assert.equal(dc.species, 0.8592)
  assert.equal(dc.genus, 0.9773)
  assert.equal(dc.genusName, 'Mechanitis')
  assert.equal(dc.method, 'v3_11_beta_slot1')
  assert.deepEqual(Object.keys(dc.genera), ['Mechanitis', 'Melinaea', 'Oleria'])
  // array entry works the same; a genus missing from the map falls back to the species probability
  assert.deepEqual(predict.computeDisplayConfidence(CAL, ['Mechanitis messenoides', 0.7], ge), dc)
  assert.equal(predict.computeDisplayConfidence(CAL, { name: 'Napeogenes inachia', p: 0.5 }, ge).genus, 0.897)
  assert.equal(predict.computeDisplayConfidence(null, { name: 'A b', p: 0.5 }, ge), null)
  assert.equal(predict.computeDisplayConfidence(CAL, null, ge), null)
})

const LEAVES = [
  ['Heliconius erato lativitta', 0.40], ['Heliconius erato cyrbia', 0.05],
  ['Heliconius melpomene malleti', 0.25],
  ['Papilio machaon britannicus', 0.20],                                          // Europe
  ['Mechanitis messenoides messenoides', 0.10],
]
const withoutCal = ({ display_confidence, ...rest }) => rest

test('rankLeaves recomputes the calibrated confidence after the location prior, never the raw shares', async () => {
  const none = predict.rankLeaves(LEAVES, {}, { topK: 10 })
  assert.equal(none.display_confidence, null, 'no calibration: null')
  const any = predict.rankLeaves(LEAVES, {}, { topK: 10, betaCal: CAL })
  // the raw simplex, its order and every list are exactly the uncalibrated ones
  assert.deepEqual(withoutCal(any), withoutCal(none))
  const { spMap, geMap } = predict.scoreLeaves(LEAVES, {}, {})
  close(any.display_confidence.species, Math.round(predict.evalBetaDisplay(spMap.get('Heliconius erato'), CAL.species_slot1_frozen) * 1e4) / 1e4, 1e-9)
  close(any.display_confidence.genus, Math.round(predict.evalBetaDisplay(geMap.get('Heliconius'), CAL.genus_slot1_frozen) * 1e4) / 1e4, 1e-9)

  const seen = new Map()
  for (const [label, q] of [['Ecuador', { country: 'EC' }], ['Costa', { ecRegion: 'Costa' }],
    ['Oriente', { ecRegion: 'Oriente' }], ['coordinates near Tena', { lat: -0.99, lon: -77.81 }]]) {
    const prior = await gp.prior(q)
    const plain = predict.rankLeaves(LEAVES, {}, { topK: 10, prior })
    const cal = predict.rankLeaves(LEAVES, {}, { topK: 10, prior, betaCal: CAL })
    assert.deepEqual(withoutCal(cal), withoutCal(plain), `${label}: raw lists unchanged`)
    const s = predict.scoreLeaves(LEAVES, {}, { prior })
    const top = [...s.spMap.entries()].sort((a, b) => b[1] - a[1])[0]
    assert.equal(cal.species[0][0], top[0])
    close(cal.display_confidence.species, Math.round(predict.evalBetaDisplay(top[1], CAL.species_slot1_frozen) * 1e4) / 1e4, 1e-9)
    close(cal.display_confidence.genus,
      Math.round(predict.evalBetaDisplay(s.geMap.get(top[0].split(' ')[0]), CAL.genus_slot1_frozen) * 1e4) / 1e4, 1e-9)
    seen.set(label, cal.display_confidence.species)
  }
  // a European species loses weight in Ecuador, so the top species' calibrated confidence rises
  assert.ok(seen.get('Ecuador') > any.display_confidence.species, 'Ecuador raises the calibrated confidence')
  assert.ok(new Set(seen.values()).size > 1, 'locations give different calibrated values')
})

test('predictOne carries the calibration from the response or from /metadata', async () => {
  const realFetch = globalThis.fetch
  process.env.VITE_AIID_API = 'https://space.example'
  const server = await createServer({ configFile: 'vite.config.js', server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  const calls = []
  let respond = {}
  globalThis.fetch = async (url) => {
    const u = String(url)
    calls.push(u)
    if (u.endsWith('/predict_raw')) return new Response(JSON.stringify(respond), { status: 200 })
    if (u.endsWith('/metadata')) return new Response(JSON.stringify({ beta_calibration: CAL }), { status: 200 })
    return new Response('', { status: 404 })
  }
  try {
    const mod = await server.ssrLoadModule('/src/utils/aiPredict.js')
    assert.equal(mod.HAS_BACKEND, true)
    const leaves = [['Mechanitis messenoides messenoides', 1]]
    // in the response itself
    respond = { mock: false, results: [{ leaves, beta_calibration: CAL, display_confidence: { species: 0.9, genus: 0.95 } }] }
    let raw = await mod.predictOne({ name: 'a.jpg', blob: new Blob(['x']) })
    assert.deepEqual(raw.beta_calibration.species, CAL.species_slot1_frozen)
    assert.deepEqual(raw.display_confidence, { species: 0.9, genus: 0.95 })
    assert.equal(calls.filter((u) => u.endsWith('/metadata')).length, 0)
    // from /metadata, fetched once per session
    respond = { mock: false, results: [{ leaves }] }
    raw = await mod.predictOne({ name: 'b.jpg', blob: new Blob(['x']) })
    assert.deepEqual(raw.beta_calibration.genus, CAL.genus_slot1_frozen)
    assert.equal(raw.display_confidence, null)
    await mod.predictOne({ name: 'c.jpg', blob: new Blob(['x']) })
    assert.equal(calls.filter((u) => u.endsWith('/metadata')).length, 1)
    // an older Space without a calibration: null, and a failed /metadata is retried later
    mod.resetMetadataCache()
    globalThis.fetch = async (url) => {
      const u = String(url)
      calls.push(u)
      if (u.endsWith('/predict_raw')) return new Response(JSON.stringify(respond), { status: 200 })
      if (u.endsWith('/metadata')) throw new TypeError('Failed to fetch')
      return new Response('', { status: 404 })
    }
    raw = await mod.predictOne({ name: 'd.jpg', blob: new Blob(['x']) })
    assert.equal(raw.beta_calibration, null)
    assert.equal(await mod.getMetadata(), null)
    const before = calls.filter((u) => u.endsWith('/metadata')).length
    await mod.getMetadata()
    assert.equal(calls.filter((u) => u.endsWith('/metadata')).length, before + 1, 'retried after a failure')
  } finally {
    globalThis.fetch = realFetch
    delete process.env.VITE_AIID_API
    await server.close()
  }
})

test('legacy and demo results keep the old banner; calibrated ones name the calibrated number', () => {
  const at = (p, dc) => ({ species: [['Agrotis deprivata', p, 0, []]], display_confidence: dc })
  assert.equal(lowConfidenceMessage(at(0.16, null)), 'Uncertain: the top guess is only 16%. Compare the candidates below.')
  assert.equal(lowConfidenceMessage(at(0.16, undefined)), 'Uncertain: the top guess is only 16%. Compare the candidates below.')
  assert.equal(lowConfidenceMessage(at(0.16, { species: 0.3778, genus: 0.6 })), 'Uncertain: 38% calibrated confidence. Compare the candidates below.')
  assert.equal(lowConfidenceMessage(at(0.5, { species: 0.73, genus: 0.9 })), '')
  assert.doesNotMatch(lowConfidenceMessage(at(0.16, { species: 0.3778, genus: 0.6 })), /—/)
})
