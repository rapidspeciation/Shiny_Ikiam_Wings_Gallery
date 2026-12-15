import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { normalizeLifeStage, lifeStageNote, LIFE_STAGE_NOTES } from '../src/utils/lifeStage.js'
import { applyGlobalPipeline } from '../src/utils/galleryPipeline.js'
import { VIEW_DEFAULTS } from '../src/utils/shareView.js'

test('AI Identifier lifeStage helpers remain intact while gallery Stage filter is removed', () => {
  assert.equal(typeof normalizeLifeStage, 'function')
  assert.equal(typeof lifeStageNote, 'function')
  assert.ok(LIFE_STAGE_NOTES.immature)
  assert.equal('stage' in VIEW_DEFAULTS, false)
  assert.equal(existsSync('src/composables/usePhotoLifeStage.js'), false)

  for (const file of [
    'src/App.vue',
    'src/components/GalleryOptionsBar.vue',
    'src/components/PhotoCard.vue',
    'src/components/PhotoGrid.vue',
    'src/components/GalleryTabShell.vue',
    'src/components/CollectionTab.vue',
    'src/components/InsectaryTab.vue',
    'src/components/CrisprTab.vue',
    'src/components/SearchTab.vue',
    'src/composables/useGalleryTab.js',
    'src/composables/useGallery.js',
    'src/composables/useCurationData.js',
    'src/utils/galleryPipeline.js'
  ]) {
    const src = readFileSync(file, 'utf8')
    assert.doesNotMatch(src, /photo_lifestage|usePhotoLifeStage/, `${file} must not fetch photo_lifestage.json`)
  }
})

test('navbar swaps Calibrate colors in and GalleryOptionsBar groups Wing outlines beside Wing boxes without Stage', () => {
  const app = parse(readFileSync('src/App.vue', 'utf8'), { filename: 'App.vue' }).descriptor
  compileScript(app, { id: 'app-ux' })
  assert.match(app.template.content, /id="navZoomWings"[\s\S]*id="navCalibrateColors"[\s\S]*id="navShowPred"/)
  assert.doesNotMatch(app.template.content, /Wing outlines|navShowOutlines/)

  const opts = parse(readFileSync('src/components/GalleryOptionsBar.vue', 'utf8'), { filename: 'GalleryOptionsBar.vue' }).descriptor
  compileScript(opts, { id: 'opts-ux' })
  assert.doesNotMatch(opts.template.content, /id="opt-stage"|\bStage\b|Calibrate colors|chkCalibrateColors/)
  assert.match(opts.template.content, /id="chkShowBoxes"[\s\S]*id="chkShowOutlines"/)
  assert.match(opts.scriptSetup.content, /if \(showOutlines\.value\) parts\.push\('Wing outlines'\)/)
  assert.doesNotMatch(opts.scriptSetup.content, /parts\.push\('Calibrated'\)/)
})

test('PhotoCard, PredictionPanel, and TaxonTree retain lifecycle guards and viewport-aware fast prediction rendering', () => {
  const card = parse(readFileSync('src/components/PhotoCard.vue', 'utf8'), { filename: 'PhotoCard.vue' }).descriptor
  compileScript(card, { id: 'card-ux' })
  assert.match(card.scriptSetup.content, /new AbortController\(\)/)
  assert.match(card.scriptSetup.content, /pz\._ac\?\.abort\(\)/)
  assert.match(card.scriptSetup.content, /if \(gen !== boxGen\) return/)
  assert.match(card.scriptSetup.content, /originalUrl:\s*p\.URL_to_view/)
  assert.match(card.template.content, /<PredictionPanel :item="item" :near-viewport="nearViewport" \/>/)

  const panel = parse(readFileSync('src/components/PredictionPanel.vue', 'utf8'), { filename: 'PredictionPanel.vue' }).descriptor
  compileScript(panel, { id: 'panel-ux' })
  assert.match(panel.scriptSetup.content, /shallowRef\(null\)/)
  assert.match(panel.template.content, /v-if="open && bodyMounted"/)
  assert.doesNotMatch(panel.scriptSetup.content, /rankMissingReasons/)

  const tree = parse(readFileSync('src/components/TaxonTree.vue', 'utf8'), { filename: 'TaxonTree.vue' }).descriptor
  compileScript(tree, { id: 'tree-ux' })
  assert.match(tree.script.content, /const sharedChecklist = shallowRef\(null\)/)
})

test('applyGlobalPipeline filters onlyPhotos, onePerSubspecies, and sorts cleanly without stage filtering', () => {
  const items = [
    { CAM_ID: 'SPEC_01', Subspecies_Form: 'alpha', Sex: 'female', Preservation_date_formatted: '2026-05-02', URLd: 'https://example.org/1.jpg' },
    { CAM_ID: 'SPEC_02', Subspecies_Form: 'alpha', Sex: 'female', Preservation_date_formatted: '2026-05-01', URLd: 'https://example.org/2.jpg' },
    { CAM_ID: 'SPEC_03', Subspecies_Form: 'beta', Sex: 'male', Preservation_date_formatted: '2026-05-03' }
  ]
  const out = applyGlobalPipeline(items, {
    onlyPhotos: true,
    onePerSubspecies: true,
    sortBy: 'Preservation_date',
    sortOrder: 'desc'
  })
  assert.deepEqual(out.map(x => x.CAM_ID), ['SPEC_01'])
})

test('SettingsMenu renders always-visible 3-way Theme radio group synced with useTheme', () => {
  const menu = parse(readFileSync('src/components/SettingsMenu.vue', 'utf8'), { filename: 'SettingsMenu.vue' }).descriptor
  compileScript(menu, { id: 'settings-menu-ux' })
  assert.doesNotMatch(menu.template.content, /v-if="themeMode !== 'system'"/)
  assert.match(menu.template.content, /name="themeMode"/)
  assert.match(menu.template.content, /systemThemeLabel/)
  assert.match(menu.scriptSetup.content, /value:\s*'system',\s*label:\s*'Follow system'/)
  assert.match(menu.scriptSetup.content, /value:\s*'light',\s*label:\s*'Light'/)
  assert.match(menu.scriptSetup.content, /value:\s*'dark',\s*label:\s*'Dark'/)
})

test('PhotoCard opens lightbox on click even when zoomed to wings and uses custom panzoom reset', () => {
  const card = parse(readFileSync('src/components/PhotoCard.vue', 'utf8'), { filename: 'PhotoCard.vue' }).descriptor
  compileScript(card, { id: 'card-click-reset-ux' })
  assert.doesNotMatch(card.scriptSetup.content, /moved > 6 \|\| scale > 1\.05/)
  assert.match(card.scriptSetup.content, /register\(pz,\s*\(\)\s*=>\s*\{[\s\S]*if \(zoomWings\.value && photoState\[index\]\?\.loaded\)[\s\S]*applyWingFrame\(index\)/)
  assert.match(card.template.content, /@pointermove\.capture="onPointerMove"/)
})

test('usePanzoomRegistry invokes custom per-instance reset handlers and falls back to pz.reset', async () => {
  const { usePanzoomRegistry } = await import('../src/composables/usePanzoomRegistry.js')
  const { register, unregister, resetAll } = usePanzoomRegistry()
  let customCalls = 0
  let defaultCalls = 0
  const pzWithCustom = { reset() { defaultCalls += 100 } }
  const pzDefault = { reset(opts) { if (opts?.animate) defaultCalls += 1 } }
  register(pzWithCustom, () => { customCalls += 1 })
  register(pzDefault)
  try {
    resetAll()
    assert.equal(customCalls, 1)
    assert.equal(defaultCalls, 1)
  } finally {
    unregister(pzWithCustom)
    unregister(pzDefault)
  }
})

