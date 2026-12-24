import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import {
  SPECIMEN_CODE_RE, approvedMiniature, approvedPair, publicationFacts, publicationPreview, publicationRequested, publicationSpecimens, setPublicationForTest
} from '../src/composables/usePublicationView.js'
import { useTaxonDrawer } from '../src/composables/useTaxonDrawer.js'
import { usePhotoLightbox } from '../src/composables/usePhotoLightbox.js'
import { predictionPreview } from '../src/utils/predictionPreview.js'
import { filterIdForKey } from '../src/utils/colorCalibration.js'

const photo = (Name, id) => ({ Name, URL_to_view: `https://drive.google.com/uc?id=${id}` })
const clip = [0.2, 0.2, 0.8, 0.8]
const approved = { pairs: [{ dorsal: { file: 'D1', clip }, ventral: { file: 'V1', clip } }], miniatures: { 'Aa one': { file: 'M1', crop: [0.1, 0.2, 0.3, 0.4] } } }

test('any value but an explicit no turns Publication view on', () => {
  for (const on of ['?publication=1', '?publication', '?publication=true', '?side=Dorsal&publication=yes']) assert.equal(publicationRequested(on), true, on)
  for (const off of ['', '?view=1', '?publication=0', '?publication=false', undefined]) assert.equal(publicationRequested(off), false)
})

test('the compare drawer and the lightbox refuse to open in Publication view', () => {
  const drawer = useTaxonDrawer(), box = usePhotoLightbox()
  setPublicationForTest(true)
  drawer.openDrawer({ item: { CAM_ID: 'S1' }, pred: {}, taxon: 'Aa one', recorded: null })
  box.openLightbox({ src: 'x.jpg', alt: 'x' })
  assert.deepEqual([drawer.state.open, drawer.state.item, box.state.open, box.state.photos.length], [false, null, false, 0])
  setPublicationForTest(false)
  box.openLightbox({ src: 'x.jpg', alt: 'x' })
  assert.equal(box.state.open, true)
  box.closeLightbox()
})

test('only an approved pair of files, with valid clips, is drawn', () => {
  assert.deepEqual(approvedPair(approved, photo('a', 'D1'), photo('b', 'V1')), { dorsal: clip, ventral: clip })
  assert.equal(approvedPair(approved, photo('a', 'D1'), photo('b', 'OTHER')), null)
  assert.equal(approvedPair({ pairs: [{ dorsal: { file: 'D1' }, ventral: { file: 'V1', clip } }] }, photo('a', 'D1'), photo('b', 'V1')), null)
  for (const none of [null, {}, { pairs: 'x' }]) assert.equal(approvedPair(none, photo('a', 'D1'), photo('b', 'V1')), null)
  assert.deepEqual([approvedMiniature(approved, 'Aa one'), approvedMiniature(approved, 'Aa two'), approvedMiniature(null, 'Aa one'), approvedMiniature(approved, 'constructor')],
    [{ file: 'M1', crop: [0.1, 0.2, 0.3, 0.4] }, null, null, null])
  for (const bad of ['M1', { file: 'M1' }, { crop: clip }, { file: '', crop: clip }, ...[[0.3, 0.2, 0.1, 0.4], [0, 0, 1.1, 1], [0, 0, 1], [0, 0, NaN, 1], 'x'].map(crop => ({ file: 'M1', crop }))]) {
    assert.equal(approvedMiniature({ miniatures: { 'Aa one': bad } }, 'Aa one'), null, JSON.stringify(bad))
  }
  const rows = [{ all_photos: [photo('S1d.JPG', 'X'), photo('S1v.JPG', 'Y')] }, { all_photos: [photo('S2d.JPG', 'D1'), photo('S2v.JPG', 'V1')] }, {}]
  assert.deepEqual(publicationSpecimens(rows, approved).map(s => s.dorsal.Name), ['S2d.JPG'])
  assert.deepEqual(publicationSpecimens(rows, null), [])
})

test('the facts are a whitelist, and a text with a specimen code is dropped', () => {
  const facts = publicationFacts({ CAM_ID: 'CAM000001', Insectary_ID: 'F1', Species: 'Aa one', Sex: 'male', Side_Andes: 'East', Collector: 'x', Notes: 'CAM000001' })
  assert.deepEqual(facts, { species: 'Aa one', subspecies: '', sex: 'male', andes: 'East' })
  assert.equal(publicationFacts({ Species: 'Aa one', Sex: 'see CAM 000002', Side_Andes: 'Center' }).sex, '')
  assert.equal(publicationFacts({ Species: 'Aa one', Side_Andes: 'NOT_FOUND' }).andes, '')
  assert.equal(SPECIMEN_CODE_RE.test('FS-0001'), true)
})

test('one unprintable name, predicted or recorded, refuses the whole specimen', () => {
  const species = [['Aa one', 0.6], ['Aa two', 0.2]]
  const ok = publicationPreview(predictionPreview({ Species: 'Aa five' }, { species }))
  assert.deepEqual(ok.rows.map(r => r.taxon), ['Aa one', 'Aa two', 'Aa five'])
  for (const bad of ['CAM000001', 'Aa CAM 000001', 'Aa one FS-0001', 'Aa one 12', '<b>Aa one</b>', 'aa one', 'see notes']) {
    assert.equal(publicationPreview(predictionPreview({ Species: 'Aa one' }, { species: [...species, [bad, 0.1]] })), null, `predicted ${bad}`)
    assert.equal(publicationPreview({ rows: [{ taxon: 'Aa one' }, { taxon: bad, recorded: true, pinned: true }] }), null, `recorded ${bad}`)
    assert.equal(publicationFacts({ Species: bad }).species, '', `title ${bad}`)
  }
  assert.equal(publicationPreview(predictionPreview({ Species: 'Aa CAM000001' }, { species })), null)
  assert.equal(publicationPreview({ rows: [] }), null)
  const view = readFileSync('src/components/PublicationView.vue', 'utf8')
  assert.match(view, /publicationPreview\(predictionPreview\([\s\S]*if \(!facts\.species \|\| !preview\) \{ status\.value = 'blocked'; return \}/)
  assert.match(readFileSync('src/components/PredictionPreview.vue', 'utf8'), /interactive \? props\.preview\.rows : publicationPreview\(props\.preview\)/)
})

test('the published approval list is complete and valid', () => {
  const list = JSON.parse(readFileSync('public/data/publication_approved.json', 'utf8'))
  for (const taxon of Object.keys(list.miniatures)) assert.ok(approvedMiniature(list, taxon), taxon)
  assert.doesNotMatch(JSON.stringify({ ...list, pairs: [], miniatures: Object.keys(list.miniatures) }), SPECIMEN_CODE_RE)
})

test('no element id is built from a specimen code', () => {
  const id = filterIdForKey('CAM000001d')
  assert.doesNotMatch(id, SPECIMEN_CODE_RE)
  assert.match(id, /^wg-cc-[a-z0-9]+$/)
  const keys = Object.keys(JSON.parse(readFileSync('public/data/color_luts.json', 'utf8')).p)
  assert.equal(new Set(keys.map(filterIdForKey)).size, keys.length, 'filter ids stay unique')
  const panel = parse(readFileSync('src/components/PredictionPanel.vue', 'utf8')).descriptor.template.content
  assert.doesNotMatch(panel, /(?::id|aria-controls|:label|:aria-label)="[^"]*camid/i)
})

test('Publication view replaces the gallery and holds no control, link or envelope', () => {
  const app = parse(readFileSync('src/App.vue', 'utf8')).descriptor
  assert.match(app.template.content, /^\s*<PublicationView v-if="publication" \/>\s*<div v-else>/)
  const view = parse(readFileSync('src/components/PublicationView.vue', 'utf8')).descriptor
  compileScript(view, { id: 'publication' })
  assert.doesNotMatch(view.template.content, /<(?:a|button|input|select|textarea|details)\b|href|@click|EnvelopeCrop|CAM_ID|shown\.id\s*}}/)
  assert.match(view.template.content, /:interactive="false" :enable-panzoom="false"/)
  assert.match(view.template.content, /:dorsal-clip="shown\.clips\.dorsal" :ventral-clip="shown\.clips\.ventral"/)
})
