import test from 'node:test'
import assert from 'node:assert/strict'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'

test('shared view round-trips arrays, unicode, booleans and CAMIDs', () => {
  const defaults = { ...VIEW_DEFAULTS, species: [], subspecies: [], sex: 'male and female', camids: '' }
  const state = {
    ...defaults,
    species: ['Ithomia salapia', 'A & B'],
    subspecies: ['é / x'],
    onlyPhotos: false,
    zoomWings: false,
    calibrateColors: false,
    expandPredictions: true,
    sortBy: 'SexConfidence',
    camids: 'CAM070978\nCAM042012'
  }
  const url = writeView('https://example.org/gallery/search', state, defaults)
  assert.deepEqual(readView(new URL(url).search, defaults), state)
  assert.equal(new URL(url).pathname, '/gallery/search')
})

test('zoomWings and calibrateColors default ON, round-trip OFF as 0, and stay compatible with legacy =1 URLs', () => {
  assert.equal(VIEW_DEFAULTS.zoomWings, true)
  assert.equal(VIEW_DEFAULTS.calibrateColors, true)
  assert.equal('stage' in VIEW_DEFAULTS, false)

  const defUrl = new URL(writeView('https://example.org/gallery/collection', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(defUrl.searchParams.has('zoomWings'), false)
  assert.equal(defUrl.searchParams.has('calibrateColors'), false)

  const offUrl = new URL(writeView(
    'https://example.org/gallery/collection',
    { ...VIEW_DEFAULTS, zoomWings: false, calibrateColors: false },
    VIEW_DEFAULTS
  ))
  assert.equal(offUrl.searchParams.get('zoomWings'), '0')
  assert.equal(offUrl.searchParams.get('calibrateColors'), '0')
  const restoredOff = readView(offUrl.search, VIEW_DEFAULTS)
  assert.equal(restoredOff.zoomWings, false)
  assert.equal(restoredOff.calibrateColors, false)

  // Legacy shared links passing explicit =1 or =true remain compatible
  const legacyOn = readView('?view=1&zoomWings=1&calibrateColors=1&stage=Larvae', VIEW_DEFAULTS)
  assert.equal(legacyOn.zoomWings, true)
  assert.equal(legacyOn.calibrateColors, true)
  assert.equal('stage' in legacyOn, false)
  assert.equal(readView('?zoomWings=true&calibrateColors=true', VIEW_DEFAULTS).zoomWings, true)
})

test('invalid enum and boolean values restore safe defaults', () => {
  assert.deepEqual(
    readView('?columns=99&sortBy=bad&onlyPhotos=nope&zoomWings=nope&calibrateColors=invalid', VIEW_DEFAULTS),
    VIEW_DEFAULTS
  )
  assert.equal(readView('?onlyPhotos=0', VIEW_DEFAULTS).onlyPhotos, false)
})

test('default view has explicit marker and removes stale tab filters', () => {
  const url = new URL(writeView('https://example.org/gallery/crispr?insectaryId=old&stage=Larvae', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(url.search, '?view=1')
})

test('side defaults to Dorsal and Ventral while Split (D | V) serializes explicitly for cross-device sharing', () => {
  assert.equal(VIEW_DEFAULTS.side, 'Dorsal and Ventral')
  assert.equal(readView('?view=1', VIEW_DEFAULTS).side, 'Dorsal and Ventral')
  const splitHref = writeView('https://example.org/gallery/collection', { ...VIEW_DEFAULTS, side: 'Split (D | V)' }, VIEW_DEFAULTS)
  const splitUrl = new URL(splitHref)
  assert.equal(splitUrl.searchParams.get('side'), 'Split (D | V)')
  assert.equal(readView(splitUrl.search, VIEW_DEFAULTS).side, 'Split (D | V)')
})
