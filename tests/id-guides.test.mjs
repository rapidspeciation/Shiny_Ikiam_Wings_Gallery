// ID guides on the gallery cards: when a guide is offered, which plate, and never in Publication view.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { closeCall, guideQuestions, guidesApply, specimenGuides } from '../src/utils/idGuides.js'

const manifest = JSON.parse(readFileSync('public/confirmar/confirmar_visual_manifest.json', 'utf8'))
const pred = (...species) => ({ species })
const item = (Species, over = {}) => ({ Species, Country: 'Ecuador', Side_Andes: 'East', ...over })
const guides = (it, p) => specimenGuides(manifest, it, p, { baseUrl: '/' })
const cards = (it, p) => guides(it, p).map(g => g.cardId)
const ERATO = 'Heliconius erato', MELPOMENE = 'Heliconius melpomene', DORIS = 'Heliconius doris', BURNEYI = 'Heliconius burneyi'

test('recorded against predicted: H. doris f. red read as H. burneyi', () => {
  const [g, ...rest] = guides(item(DORIS, { Subspecies_Form: 'f. red' }), pred([BURNEYI, 0.4506], [DORIS, 0.3957], ['Heliconius hierax', 0.0206]))
  assert.deepEqual([g.cardId, g.speciesA, g.speciesB, g.region, rest.length], ['w8b_01', DORIS, BURNEYI, null, 0])   // the close pair is the same guide
  assert.match(g.imageUrl, /^\/confirmar\/cards\/en\/w8b_01\.webp\?v=/)
  assert.match(g.altText, /doris.*burneyi/)
  // however sure the model is
  assert.deepEqual(cards(item(DORIS), pred([BURNEYI, 0.99], ['Heliconius hierax', 0.01])), ['w8b_01'])
  // a subspecies or form written in the species field does not matter
  assert.deepEqual(cards(item('Heliconius doris ssp. f. red'), pred([BURNEYI, 0.99])), ['w8b_01'])
})

test('no guide for the first choice: the second one, from 10 %', () => {
  const other = 'Morpho helenor'
  assert.deepEqual(cards(item(DORIS), pred([other, 0.8], [BURNEYI, 0.1])), ['w8b_01'])
  assert.deepEqual(cards(item(DORIS), pred([other, 0.8], [BURNEYI, 0.09])), [])
  assert.deepEqual(cards(item(DORIS), pred([other, 0.8])), [])
})

test('two close predictions, also when the first is the recorded species', () => {
  const close = [[0.45, 0.4], [0.55, 0.35], [0.55, 0.25], [0.6, 0.1]], clear = [[0.99, 0.01], [0.8, 0.15], [0.7, 0.14], [0.6, 0.09]]
  for (const [a, b] of close) {
    assert.equal(closeCall({ score: a }, { score: b }), true, `${a} ${b}`)
    assert.deepEqual(cards(item(DORIS), pred([DORIS, a], [BURNEYI, b])), ['w8b_01'])
    assert.deepEqual(cards(item(null), pred([DORIS, a], [BURNEYI, b])), ['w8b_01'])   // nothing recorded
  }
  for (const [a, b] of clear) {
    assert.equal(closeCall({ score: a }, { score: b }), false, `${a} ${b}`)
    assert.deepEqual(cards(item(DORIS), pred([DORIS, a], [BURNEYI, b])), [])
  }
  assert.equal(closeCall({ score: 1 }, undefined), false)
})

test('at most two guides, the recorded species first', () => {
  const two = guides(item('Thyridia psidii'), pred(['Methona grandior', 0.4562], ['Methona confusa', 0.3]))
  assert.deepEqual(two.map(g => [g.speciesA, g.speciesB].sort()), [['Methona grandior', 'Thyridia psidii'], ['Methona confusa', 'Methona grandior']])
  assert.equal(guideQuestions(item('Thyridia psidii'), pred(['Methona grandior', 0.4], ['Methona confusa', 0.3])).length, 2)
})

test('the plate of the side of the Andes, named only when it says something', () => {
  const p = pred([ERATO, 0.5], [MELPOMENE, 0.4])
  const of = (over, more = {}) => guides(item(ERATO, over), { ...p, ...more }).map(g => [g.cardId, g.region])[0]
  assert.deepEqual(of({ Side_Andes: 'West' }), ['p01_west', 'West Ecuador'])
  assert.deepEqual(of({ Side_Andes: 'East' }), ['p01_east_napo', 'East · Napo & Amazonia'])
  assert.deepEqual(of({ Side_Andes: null }, { side: 'East' }), ['p01_east_napo', 'East · Napo & Amazonia'])   // as the model was told
  assert.deepEqual(of({ Side_Andes: 'NOT_FOUND' }), ['p01_west', 'West Ecuador'])                              // not known: the pair's default
  // a plate for the East only: said when the side is not known, none for a western specimen
  const doris = (Side_Andes) => guides(item(DORIS, { Side_Andes }), pred([BURNEYI, 0.9])).map(g => g.region)
  assert.deepEqual([doris('East'), doris(null), doris('West')], [[null], ['East Ecuador'], []])
})

test('none without a question, a guide or an Ecuadorian specimen', () => {
  const p = pred([BURNEYI, 0.6], [DORIS, 0.3])
  for (const Country of ['Peru', 'Panama', 'Brazil', 'French-Guiana']) assert.deepEqual(cards(item(DORIS, { Country }), p), [], Country)
  for (const Country of ['Ecuador', null, undefined, '', 'NOT_FOUND']) assert.equal(guidesApply({ Country }), true)
  assert.deepEqual(cards(item('Heliconius sp.'), pred([BURNEYI, 0.9], [DORIS, 0.05])), [])   // only a genus is recorded
  assert.deepEqual(cards(item('Morpho helenor'), pred(['Morpho achilles', 0.5], [DORIS, 0.4])), [])
  for (const bad of [null, {}, { species: [] }]) assert.deepEqual(guides(item(DORIS), bad), [])
  for (const none of [null, {}]) assert.deepEqual(specimenGuides(none, item(DORIS), p), [])
  // a pair with only a note ("cannot be told apart in photos") has no plate to show
  const held = Object.values(manifest.pairs).find(x => x.routes.every(r => r.status !== 'active') && !/ .* /.test(x.species_a + ' '))
  if (held) assert.deepEqual(cards(item(held.species_a), pred([held.species_b, 0.9])), [])
})

test('the strip renders on a card and never in Publication view', async () => {
  const vite = await createServer({ root: process.cwd(), logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
  const realFetch = globalThis.fetch
  let fetched = 0
  globalThis.fetch = async () => { fetched++; return { ok: true, json: async () => manifest } }
  try {
    const { default: Strip } = await vite.ssrLoadModule('/src/components/IdGuideStrip.vue')
    const publication = await vite.ssrLoadModule('/src/composables/usePublicationView.js')
    const props = { item: item(DORIS), pred: pred([BURNEYI, 0.45], [DORIS, 0.4]) }
    const html = (p) => renderToString(createSSRApp({ render: () => h(Strip, p) }))
    await html({ ...props, pred: pred([DORIS, 0.99], [BURNEYI, 0.01]) })
    await html({ ...props, item: item(DORIS, { Country: 'Peru' }) })
    await html({ ...props, nearViewport: false })
    assert.equal(fetched, 0)                       // no question, no download
    publication.setPublicationForTest(true)
    await html(props)
    assert.equal(fetched, 0)
    publication.setPublicationForTest(false)
    await html(props)
    assert.equal(fetched, 1)
    await new Promise(r => setTimeout(r))
    const card = await html(props)
    assert.match(card, /aria-label="Open the ID guide: Heliconius doris vs Heliconius burneyi"/)
    assert.match(card, /<img src="\/[^"]*confirmar\/cards\/en\/w8b_01\.webp\?v=/)
    assert.equal(fetched, 1)
    assert.doesNotMatch(await html({ ...props, pred: pred([DORIS, 0.99], [BURNEYI, 0.01]) }), /id-guide/)
    publication.setPublicationForTest(true)
    assert.doesNotMatch(await html(props), /id-guide|ID guide/)
    publication.setPublicationForTest(false)
  } finally {
    globalThis.fetch = realFetch
    await vite.close()
  }
  const publicationView = readFileSync('src/components/PublicationView.vue', 'utf8')
  assert.doesNotMatch(publicationView, /IdGuideStrip|PredictionPanel|idGuides/)
  assert.match(readFileSync('src/components/PredictionPanel.vue', 'utf8'), /<PredictionPreview [^>]*\/>\s*<IdGuideStrip /)
})
