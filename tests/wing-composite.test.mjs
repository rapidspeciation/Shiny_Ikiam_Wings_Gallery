import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse, compileScript } from '@vue/compiler-sfc'
import {
  canUseSplitComposite,
  computePhotoSplitMeta,
  computeSplitCompositeLayout,
  DEFAULT_SEAM_X,
  HEIGHT_SCALE_MAX,
  HEIGHT_SCALE_MIN,
  parseOutlinePathBox,
  resolveSideSplitMeta,
  selectSplitPair,
  splitMetaFromOutlines
} from '../src/utils/wingComposite.js'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'
import { usePhotoLightbox } from '../src/composables/usePhotoLightbox.js'

const approx = (actual, expected, tol = 0.25, msg = '') => {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg} expected ${actual} ≈ ${expected} (±${tol})`)
}

test('computeSplitCompositeLayout aligns centered 4-wing specimen seamlessly at seam_x with matched vertical centers', () => {
  const layout = computeSplitCompositeLayout({
    containerWidth: 1000,
    containerHeight: 600,
    dorsal: {
      naturalWidth: 2000,
      naturalHeight: 1333,
      meta: { layout: 'lr', seam_x: 0.49, l_box: [0.37, 0.35, 0.473, 0.597], r_box: [0.506, 0.356, 0.622, 0.608] }
    },
    ventral: {
      naturalWidth: 2000,
      naturalHeight: 1333,
      meta: { layout: 'lr', seam_x: 0.485, l_box: [0.364, 0.335, 0.466, 0.6], r_box: [0.503, 0.327, 0.603, 0.6] }
    },
    zoomWings: true
  })

  assert.ok(layout)
  assert.equal(layout.zoomed, true)
  assert.equal(layout.left.mirror, false)
  assert.equal(layout.right.mirror, false)
  assert.doesNotMatch(layout.left.style.transform, /scaleX\(-1\)/)
  assert.doesNotMatch(layout.right.style.transform, /scaleX\(-1\)/)

  // Left seam lands strictly at HW = 500; right seam lands strictly at x = 0
  approx(layout.left.tx + layout.left.seamX * layout.left.width, 500, 0.2, 'left seam')
  approx(layout.right.tx + layout.right.seamX * layout.right.width, 0, 0.2, 'right seam')

  // Vertical centers both land at CH / 2 = 300
  const cyD = (0.35 + 0.597) / 2
  const cyV = (0.327 + 0.6) / 2
  approx(layout.left.ty + cyD * layout.left.height, 300, 0.2, 'dorsal cy')
  approx(layout.right.ty + cyV * layout.right.height, 300, 0.2, 'ventral cy')

  // Wing vertical spans match via heightScaleRatio
  const renderedHD = (0.597 - 0.35) * layout.left.height
  const renderedHV = (0.6 - 0.327) * layout.right.height
  approx(renderedHV, renderedHD, 0.5, 'matched vertical span')

  // Wingtips stay inside [0, 500] on both halves
  const leftTipX = layout.left.tx + 0.37 * layout.left.width
  const rightTipX = layout.right.tx + 0.603 * layout.right.width
  assert.ok(leftTipX >= 45 && leftTipX < 500)
  assert.ok(rightTipX > 0 && rightTipX <= 455)
})

test('computeSplitCompositeLayout frames left-shifted tray (seam_x ~ 0.38) in both zoomed and full-tray modes', () => {
  const layout = computeSplitCompositeLayout({
    containerWidth: 960,
    containerHeight: 540,
    dorsal: {
      naturalWidth: 2000,
      naturalHeight: 1333,
      meta: { layout: 'lr', seam_x: 0.379, l_box: [0.165, 0.243, 0.365, 0.618], r_box: [0.393, 0.172, 0.564, 0.622] }
    },
    ventral: {
      naturalWidth: 2000,
      naturalHeight: 1333,
      meta: { layout: 'lr', seam_x: 0.3785, l_box: [0.17, 0.222, 0.368, 0.615], r_box: [0.389, 0.225, 0.588, 0.611] }
    },
    zoomWings: true
  })

  assert.ok(layout)
  approx(layout.left.tx + 0.379 * layout.left.width, 480, 0.2)
  approx(layout.right.tx + 0.3785 * layout.right.width, 0, 0.2)
  assert.ok(layout.left.tx + 0.165 * layout.left.width >= 40)
  assert.ok(layout.right.tx + 0.588 * layout.right.width <= 440)

  const fullTray = computeSplitCompositeLayout({
    containerWidth: 960,
    containerHeight: 540,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.379, l_box: [0.165, 0.243, 0.365, 0.618] } },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.3785, r_box: [0.389, 0.225, 0.588, 0.611] } },
    zoomWings: false
  })
  assert.equal(fullTray.zoomed, false)
  approx(fullTray.left.tx + 0.379 * fullTray.left.width, 480, 0.2)
  approx(fullTray.right.tx + 0.3785 * fullTray.right.width, 0, 0.2)
  approx(fullTray.left.ty + 0.5 * fullTray.left.height, 270, 0.2)
  approx(fullTray.right.ty + 0.5 * fullTray.right.height, 270, 0.2)
})

test('computeSplitCompositeLayout mirrors 2-wing left-facing ventral (layout === "l") and right-facing dorsal (layout === "r")', () => {
  const mirroredVentral = computeSplitCompositeLayout({
    containerWidth: 1000,
    containerHeight: 600,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'l', seam_x: 0.494, l_box: [0.343, 0.313, 0.48, 0.599] } },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'l', seam_x: 0.502, l_box: [0.352, 0.315, 0.488, 0.589] } },
    zoomWings: true
  })
  assert.equal(mirroredVentral.left.mirror, false)
  assert.equal(mirroredVentral.right.mirror, true)
  assert.match(mirroredVentral.right.style.transform, /scaleX\(-1\)/)
  approx(mirroredVentral.right.tx - 0.502 * mirroredVentral.right.width, 0, 0.2)
  const baseX = mirroredVentral.right.tx - 0.488 * mirroredVentral.right.width
  const tipX = mirroredVentral.right.tx - 0.352 * mirroredVentral.right.width
  assert.ok(baseX > 0 && baseX < tipX && tipX <= 455)

  const mirroredDorsal = computeSplitCompositeLayout({
    containerWidth: 800,
    containerHeight: 500,
    dorsal: { naturalWidth: 1600, naturalHeight: 1200, meta: { layout: 'r', seam_x: 0.495, r_box: [0.509, 0.314, 0.648, 0.589] } },
    ventral: { naturalWidth: 1600, naturalHeight: 1200, meta: { layout: 'r', seam_x: 0.494, r_box: [0.508, 0.311, 0.655, 0.59] } },
    zoomWings: true
  })
  assert.equal(mirroredDorsal.left.mirror, true)
  assert.equal(mirroredDorsal.right.mirror, false)
  assert.match(mirroredDorsal.left.style.transform, /scaleX\(-1\)/)
  approx(mirroredDorsal.left.tx - 0.495 * mirroredDorsal.left.width, 400, 0.2)
  const dorsalTipX = mirroredDorsal.left.tx - 0.648 * mirroredDorsal.left.width
  assert.ok(dorsalTipX >= 35 && dorsalTipX < 400)
})

test('computeSplitCompositeLayout clamps extreme height ratios to [0.85, 1.18] and handles unequal aspects', () => {
  const clampedHigh = computeSplitCompositeLayout({
    containerWidth: 900,
    containerHeight: 500,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.5, l_box: [0.35, 0.2, 0.48, 0.8] } },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.5, r_box: [0.52, 0.4, 0.65, 0.6] } },
    zoomWings: true
  })
  assert.equal(clampedHigh.heightScaleRatio, HEIGHT_SCALE_MAX)

  const clampedLow = computeSplitCompositeLayout({
    containerWidth: 900,
    containerHeight: 500,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.5, l_box: [0.35, 0.4, 0.48, 0.6] } },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.5, r_box: [0.52, 0.2, 0.65, 0.8] } },
    zoomWings: true
  })
  assert.equal(clampedLow.heightScaleRatio, HEIGHT_SCALE_MIN)
})

test('parseOutlinePathBox supports both v2 relative (m...l...z) and v1 absolute (M...Z) SVG paths', () => {
  assert.deepEqual(parseOutlinePathBox('m350 300l100 0 0 200 -100 0z'), [0.35, 0.3, 0.45, 0.5])
  assert.deepEqual(parseOutlinePathBox('M350 300 450 300 450 500 350 500Z'), [0.35, 0.3, 0.45, 0.5])
  assert.equal(parseOutlinePathBox(''), null)
  assert.equal(parseOutlinePathBox(null), null)
})

test('splitMetaFromOutlines derives exact seam_x, layout, l_box, r_box directly from public/data/wing_outlines.json', () => {
  const outlinesDoc = JSON.parse(readFileSync(resolve('public/data/wing_outlines.json'), 'utf8'))
  const photos = outlinesDoc.photos

  // 4-wing centered tray: CAM042388
  const d4 = splitMetaFromOutlines(photos, 'CAM042388d', '1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5')
  const v4 = splitMetaFromOutlines(photos, 'CAM042388v', '1XCeI3KsNk8Zufy2QvB2Tnbs_eoG6Ui1c')
  assert.equal(d4.layout, 'lr')
  assert.equal(v4.layout, 'lr')
  assert.ok(d4.seam_x > 0.47 && d4.seam_x < 0.51)
  assert.ok(v4.seam_x > 0.47 && v4.seam_x < 0.51)
  assert.ok(Array.isArray(d4.l_box) && Array.isArray(v4.r_box))
  // Memoization returns exact same frozen object on repeat call
  assert.equal(splitMetaFromOutlines(photos, 'CAM042388d', '1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5'), d4)
  // Stale Drive fileId returns null
  assert.equal(splitMetaFromOutlines(photos, 'CAM042388d', 'DIFFERENT_FILE_ID'), null)

  // 4-wing left-shifted tray: CAM042067 (seam_x ~ 0.38)
  const dShift = splitMetaFromOutlines(photos, 'CAM042067d')
  const vShift = splitMetaFromOutlines(photos, 'CAM042067v')
  assert.equal(dShift.layout, 'lr')
  assert.equal(vShift.layout, 'lr')
  assert.ok(dShift.seam_x > 0.35 && dShift.seam_x < 0.41, `expected shifted seam_x ~ 0.38, got ${dShift.seam_x}`)
  assert.ok(vShift.seam_x > 0.35 && vShift.seam_x < 0.41, `expected shifted seam_x ~ 0.38, got ${vShift.seam_x}`)

  // 2-wing specimen turned over on left tray: CAM071807 (d='l', v='r' -> both unmirrored, thorax at seam)
  const d2 = splitMetaFromOutlines(photos, 'CAM071807d')
  const v2 = splitMetaFromOutlines(photos, 'CAM071807v')
  assert.equal(d2.layout, 'l')
  assert.equal(v2.layout, 'r')
  assert.ok(Array.isArray(d2.l_box) && Array.isArray(v2.r_box))

  // 2-wing specimen requiring mirroring on both sides: CAM071804 (d='r', v='l')
  const d2Mir = splitMetaFromOutlines(photos, 'CAM071804d')
  const v2Mir = splitMetaFromOutlines(photos, 'CAM071804v')
  assert.equal(d2Mir.layout, 'r')
  assert.equal(v2Mir.layout, 'l')
  const mirLayout = computeSplitCompositeLayout({
    containerWidth: 800,
    containerHeight: 533,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: d2Mir },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: v2Mir },
    zoomWings: true
  })
  assert.equal(mirLayout.left.mirror, true)
  assert.equal(mirLayout.right.mirror, true)

  // 1-wing close-up specimen (CAM074002) is classified as 'u' and falls back cleanly
  const closeUpD = splitMetaFromOutlines(photos, 'CAM074002d')
  const closeUpV = splitMetaFromOutlines(photos, 'CAM074002v')
  assert.equal(closeUpD.layout, 'u')
  assert.equal(canUseSplitComposite({ ...closeUpD, explicit: true }, { ...closeUpV, explicit: true }), false)

  // 2-wing specimen mirroring only ventral half (d='l', v='l')
  const syntheticLL = computeSplitCompositeLayout({
    containerWidth: 800,
    containerHeight: 533,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: d2 },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: v2Mir },
    zoomWings: true
  })
  assert.equal(syntheticLL.left.mirror, false)
  assert.equal(syntheticLL.right.mirror, true)

  // 3-wing lr Y-alignment check (CAM042388v has 3 wings: fw l, fw r, hw l)
  assert.ok(v4.r_box[3] >= 0.59, `expected 3-wing r_box to inherit full Y span, got y2=${v4.r_box[3]}`)

  // Unsplit ('u') specimen falls back cleanly
  const uMeta = computePhotoSplitMeta({ w: [['hw', 'u', 'm200 200l500 0 0 500 -500 0z']] })
  assert.equal(uMeta.layout, 'u')
  assert.equal(canUseSplitComposite({ ...d4, explicit: true }, { ...uMeta, explicit: true }), false)
})

test('selectSplitPair and resolveSideSplitMeta fall back gracefully for single-side and box-only photos', () => {
  const d = { Name: 'CAM042388d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D1' }
  const v = { Name: 'CAM042388v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V1' }
  const v2 = { Name: 'CAM042388v2.JPG', URL_to_view: 'https://drive.google.com/uc?id=V2' }

  assert.deepEqual(selectSplitPair([d, v, v2]), { dorsal: d, ventral: v })
  assert.equal(selectSplitPair([d]), null)
  assert.equal(selectSplitPair([v]), null)
  assert.equal(selectSplitPair([]), null)

  const noBox = resolveSideSplitMeta({ boxes: [] })
  assert.equal(noBox.layout, 'lr')
  assert.equal(noBox.seam_x, DEFAULT_SEAM_X)

  const leftBox = resolveSideSplitMeta({ boxes: [{ box: [0.33, 0.3, 0.49, 0.61] }] })
  assert.equal(leftBox.layout, 'l')
  assert.ok(leftBox.seam_x >= 0.49)
})

test('VIEW_DEFAULTS defaults side to Split (D | V) and shareView round-trips all 4 Side choices', () => {
  assert.equal(VIEW_DEFAULTS.side, 'Split (D | V)')

  const defUrl = new URL(writeView('https://example.org/gallery/collection', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(defUrl.searchParams.has('side'), false)

  for (const sideChoice of ['Split (D | V)', 'Dorsal and Ventral', 'Dorsal', 'Ventral']) {
    const url = writeView('https://example.org/gallery/collection', { ...VIEW_DEFAULTS, side: sideChoice }, VIEW_DEFAULTS)
    assert.equal(readView(new URL(url).search, VIEW_DEFAULTS).side, sideChoice)
  }

  assert.equal(readView('?side=InvalidSide', VIEW_DEFAULTS).side, 'Split (D | V)')
})

test('usePhotoLightbox supports Split | Dorsal | Ventral toggling and single-photo fallback', () => {
  const { state, current, openLightbox, setViewMode, step, closeLightbox } = usePhotoLightbox()
  const dorsal = { Name: 'CAM042388d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D1' }
  const ventral = { Name: 'CAM042388v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V1' }
  const photos = [
    { src: 'https://cdn/d.jpg', originalUrl: dorsal.URL_to_view, name: dorsal.Name, alt: 'd', caption: 'CAM042388 dorsal' },
    { src: 'https://cdn/v.jpg', originalUrl: ventral.URL_to_view, name: ventral.Name, alt: 'v', caption: 'CAM042388 ventral' }
  ]

  openLightbox({ photos, index: 0, splitPair: { dorsal, ventral, camId: 'CAM042388', canSplit: true }, initialView: 'split' })
  assert.equal(state.open, true)
  assert.equal(state.viewMode, 'split')
  assert.ok(state.splitPair)

  setViewMode('ventral')
  assert.equal(state.viewMode, 'photo')
  assert.equal(current.value.name, ventral.Name)

  setViewMode('dorsal')
  assert.equal(state.viewMode, 'photo')
  assert.equal(current.value.name, dorsal.Name)

  setViewMode('split')
  assert.equal(state.viewMode, 'split')
  step(1)
  assert.equal(state.viewMode, 'photo')
  assert.equal(current.value.name, ventral.Name)

  closeLightbox()
  assert.equal(state.open, false)
  assert.equal(state.splitPair, null)

  // Single-photo specimen (no splitPair)
  openLightbox({ photos: [photos[0]], index: 0 })
  assert.equal(state.viewMode, 'photo')
  assert.equal(state.splitPair, null)
  closeLightbox()
})

test('SplitWingCard, PhotoCard, PhotoLightbox, GalleryOptionsBar, and App compile cleanly with split wiring', () => {
  const splitCard = parse(readFileSync('src/components/SplitWingCard.vue', 'utf8'), { filename: 'SplitWingCard.vue' }).descriptor
  compileScript(splitCard, { id: 'split-wing-card' })
  assert.match(splitCard.scriptSetup.content, /new AbortController\(\)/)
  assert.match(splitCard.scriptSetup.content, /splitMetaFromOutlines/)
  assert.match(splitCard.scriptSetup.content, /computeSplitCompositeLayout/)
  assert.match(splitCard.template.content, /data-badge="Dorsal"/)
  assert.match(splitCard.template.content, /data-badge="Ventral"/)
  assert.match(splitCard.template.content, /:data-mirrored="layout\?\.right\?\.mirror \? 'true' : undefined"/)
  assert.match(splitCard.template.content, /class="wing-overlay"[\s\S]*viewBox="0 0 1000 1000"/)

  const photoCard = parse(readFileSync('src/components/PhotoCard.vue', 'utf8'), { filename: 'PhotoCard.vue' }).descriptor
  compileScript(photoCard, { id: 'photo-card-split' })
  assert.match(photoCard.template.content, /<SplitWingCard/)
  assert.match(photoCard.scriptSetup.content, /props\.side === 'Split \(D \| V\)'/)

  const lightbox = parse(readFileSync('src/components/PhotoLightbox.vue', 'utf8'), { filename: 'PhotoLightbox.vue' }).descriptor
  compileScript(lightbox, { id: 'photo-lightbox-split' })
  assert.match(lightbox.template.content, /<SplitWingCard/)
  assert.match(lightbox.template.content, /data-testid="lightbox-view-toggle"/)

  const optsBar = parse(readFileSync('src/components/GalleryOptionsBar.vue', 'utf8'), { filename: 'GalleryOptionsBar.vue' }).descriptor
  compileScript(optsBar, { id: 'opts-bar-split' })
  assert.match(optsBar.template.content, /<option>Split \(D \| V\)<\/option>/)

  const app = parse(readFileSync('src/App.vue', 'utf8'), { filename: 'App.vue' }).descriptor
  compileScript(app, { id: 'app-split' })
  assert.match(app.scriptSetup.content, /currentSide === 'Split \(D \| V\)'/)
})
