import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import {
  containCrop, ensureEnvelopes, envelopeCrop, envelopeFor, forgetGrid, isValidCrop, parseEnvelopeEntry, reportGrid,
  resetEnvelopesForTest, specimenEnvelope, useEnvelopeCrop, stripCrop
} from '../src/composables/useEnvelopeCrop.js'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'
import { ENVELOPE_SIDE, isFocusedView, isSplitSide } from '../src/utils/galleryViews.js'

const sizes = [[1600, 1200]]
const manifest = { sizes, photos: { Xd: ['F1', 0.1, 0.2, 0.3, 0.6, 0], Xv: ['F2', 0.1, 0.2, 0.3, 0.6, 0, 180], Bad: ['F3', 0.5, 0.2, 0.3, 0.6, 0] } }
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} vs ${b}`))

test('only finite, ordered boxes inside the photo are accepted', () => {
  assert.equal(isValidCrop([0, 0, 1, 1]), true)
  for (const bad of [[0.3, 0, 0.1, 1], [0, 0.5, 1, 0.5], [-0.1, 0, 1, 1], [0, 0, 1.01, 1], [0, 0, NaN, 1], [0, 0, 1], ['0', 0, 1, 1], null]) {
    assert.equal(isValidCrop(bad), false, JSON.stringify(bad))
  }
  assert.equal(parseEnvelopeEntry(['F', 0, 0, 1, 1, 7], sizes), null)          // unknown photo shape
  assert.equal(parseEnvelopeEntry(['F', 0, 0, 1, 1, 0], [[0, 1200]]), null)
  assert.equal(parseEnvelopeEntry(['F', 0, 0, 1, 1, 0, 90], sizes), null)      // only a checked half turn
  assert.equal(parseEnvelopeEntry(['', 0, 0, 1, 1, 0], sizes), null)
})

test('an envelope belongs to one file: a replaced photo has none', () => {
  assert.deepEqual(envelopeFor(manifest, 'Xd.JPG', 'F1'), { file: 'F1', box: [0.1, 0.2, 0.3, 0.6], size: [1600, 1200], turn: 0 })
  assert.equal(envelopeFor(manifest, 'Xv.JPG', 'F2').turn, 180)
  assert.ok(envelopeFor(manifest, 'Xd.JPG'))            // no file ID to compare
  assert.equal(envelopeFor(manifest, 'Xd.JPG', 'NEW'), null)
  for (const name of ['Bad.JPG', 'Unknown.JPG', 'constructor.JPG', '', null]) assert.equal(envelopeFor(manifest, name), null)
  assert.equal(envelopeFor(null, 'Xd.JPG'), null)
  const photo = (Name, id) => ({ Name, URL_to_view: `https://drive.google.com/uc?id=${id}` })
  assert.equal(specimenEnvelope(manifest, [photo('Xd.JPG', 'NEW'), photo('Xv.JPG', 'F2')]).photo.Name, 'Xv.JPG')
  assert.equal(specimenEnvelope(manifest, [photo('Xd.JPG', 'NEW')]), null)
  assert.equal(specimenEnvelope(manifest, undefined), null)
})

test('the crop gets a 2 % margin inside the photo, and needs a photo of the shape that was read', () => {
  const entry = envelopeFor(manifest, 'Xd.JPG')
  near(envelopeCrop(entry, { width: 2000, height: 1500 }), [0.096, 0.192, 0.304, 0.608])
  near(envelopeCrop({ ...entry, box: [0, 0, 1, 0.99] }, { width: 2000, height: 1500 }), [0, 0, 1, 1])
  assert.equal(envelopeCrop(entry, { width: 1500, height: 2000 }), null)
  for (const bad of [null, {}, { width: 0, height: 10 }, { width: NaN, height: 10 }]) assert.equal(envelopeCrop(entry, bad), null)
  assert.equal(envelopeCrop(null, { width: 2000, height: 1500 }), null)
})

test('the crop is shown whole, in proportion', () => {
  const got = containCrop([0.1, 0.2, 0.3, 0.6], { width: 2000, height: 1500 }, { width: 200, height: 300 })
  near([got.window.width, got.window.height, got.image.width, got.image.left, got.image.top], [200, 300, 1000, -100, -150])
  assert.equal(containCrop([0.1, 0.2, 0.3, 0.6], { width: 2000, height: 1500 }, { width: 0, height: 300 }), null)
})

test('the envelope view is offered only while a specimen on the page has one', async () => {
  resetEnvelopesForTest()
  const { offered, status } = useEnvelopeCrop()
  assert.equal(offered.value, false)
  ensureEnvelopes(async () => ({}))
  await new Promise(r => setTimeout(r))
  assert.deepEqual([status.value, offered.value], ['empty', false])
  resetEnvelopesForTest(manifest)
  assert.equal(offered.value, true)
  reportGrid('a', false)
  assert.equal(offered.value, false)
  reportGrid('b', true)
  assert.equal(offered.value, true)
  forgetGrid('b'); forgetGrid('a')
  assert.equal(offered.value, true)
  resetEnvelopesForTest()
})

test('the envelope view is shareable, split, and always one specimen across', () => {
  const url = new URL(writeView('https://example.org/collection', { ...VIEW_DEFAULTS, side: ENVELOPE_SIDE }, VIEW_DEFAULTS))
  assert.equal(readView(url.search, VIEW_DEFAULTS).side, ENVELOPE_SIDE)
  assert.deepEqual([ENVELOPE_SIDE, 'Split (D | V)', 'Dorsal and Ventral', 'Dorsal'].map(isSplitSide), [true, true, false, false])
  assert.deepEqual([isFocusedView(ENVELOPE_SIDE, '2'), isFocusedView('Split (D | V)', 1), isFocusedView('Split (D | V)', 'Auto'), isFocusedView('Dorsal and Ventral', '1')], [true, true, false, false])
})

test('the published manifest is small, valid throughout and carries geometry only', () => {
  const path = 'public/data/envelope_boxes.json'
  assert.ok(statSync(path).size < 2e6)
  const data = JSON.parse(readFileSync(path, 'utf8'))
  assert.deepEqual(Object.keys(data).sort(), ['photos', 'sizes', 'version'])
  const rows = Object.values(data.photos)
  assert.ok(rows.length > 10000)
  assert.equal(rows.filter(row => !parseEnvelopeEntry(row, data.sizes)).length, 0)
  assert.equal(rows.filter(row => row.length > 7 || row.slice(1).some(v => typeof v !== 'number')).length, 0)
  assert.equal(rows.filter(row => row[6] === 180).length, 7)

  // most of the Collection's photographed specimens have one, matched by file identity
  const photographed = JSON.parse(readFileSync('public/data/collection.json', 'utf8')).filter(r => r.all_photos?.length)
  assert.ok(photographed.filter(r => specimenEnvelope(data, r.all_photos)).length / photographed.length > 0.9)
})

test('the phone strip fills its width a little above the middle of the envelope, also in turned photos', () => {
  const natural = { width: 2000, height: 1000 }, frame = { width: 344, height: 110 }
  const tall = [0.1, 0.1, 0.3, 0.9]
  const strip = stripCrop(tall, natural, frame)
  const fit = containCrop(strip, natural, frame)
  assert.ok(Math.abs(fit.window.width - 344) < 0.01 && Math.abs(fit.window.height - 110) < 0.01)
  const above = strip[1] - tall[1], below = tall[3] - strip[3]                  // a little above the middle
  assert.ok(above > 0 && above < below && Math.abs(above / (above + below) - 0.35) < 1e-9)
  const turned = stripCrop(tall, natural, frame, 180)
  assert.ok(Math.abs((tall[3] - turned[3]) - above) < 1e-9)                      // same place, seen upright
  assert.deepEqual(stripCrop([0.1, 0.1, 0.9, 0.2], natural, frame), [0.1, 0.1, 0.9, 0.2])
  assert.equal(stripCrop(tall, natural, { width: 0, height: 110 }), null)
})
