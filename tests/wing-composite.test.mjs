import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { h, nextTick, createRenderer } from 'vue/dist/vue.esm-bundler.js'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createServer } from 'vite'
import {
  canUseSplitComposite,
  computePhotoSplitMeta,
  clampSplitPan,
  computeSplitCompositeLayout,
  splitPanArea,
  DEFAULT_SEAM_X,
  evaluateSplitEligibility,
  HEIGHT_SCALE_MAX,
  HEIGHT_SCALE_MIN,
  parseOutlinePathBox,
  resolveSideSplitMeta,
  selectSplitPair,
  splitMetaFromOutlines
} from '../src/utils/wingComposite.js'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'
import { getDefaultSide, MOBILE_SPLIT_MEDIA_QUERY } from '../src/composables/useGlobalGalleryOptions.js'
import { usePhotoLightbox } from '../src/composables/usePhotoLightbox.js'

const approx = (actual, expected, tol = 0.25, msg = '') => {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg} expected ${actual} ≈ ${expected} (±${tol})`)
}

function createMiniRenderer() {
  function createNode(tag) {
    const listeners = new Map()
    const node = {
      tag,
      props: {},
      style: {
        setProperty(k, v) { this[k] = v }
      },
      children: [],
      parent: null,
      parentElement: null,
      text: '',
      clientWidth: 600,
      clientHeight: 400,
      offsetWidth: 600,
      offsetHeight: 400,
      naturalWidth: 2000,
      naturalHeight: 1333,
      src: '',
      currentSrc: '',
      value: '',
      checked: false,
      selected: false,
      get options() { return this.children.filter(c => c.tag === 'option') },
      isConnected: true,
      focus() {},
      closest() { return null },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn)
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev)
      },
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { top: 0, left: 0, width: 600, height: 400 } }
    }
    return node
  }

  const bodyNode = createNode('body')
  const { createApp } = createRenderer({
    patchProp(el, key, _prev, next) {
      if (key === 'src') {
        el.src = next || ''
        el.currentSrc = ''
      }
      el.props[key] = next
    },
    insert(child, parent, anchor) {
      if (child.parent) {
        const idx = child.parent.children.indexOf(child)
        if (idx >= 0) child.parent.children.splice(idx, 1)
      }
      child.parent = parent
      child.parentElement = parent
      const anchorIdx = anchor ? parent.children.indexOf(anchor) : -1
      if (anchorIdx >= 0) parent.children.splice(anchorIdx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child.parent) return
      const idx = child.parent.children.indexOf(child)
      if (idx >= 0) child.parent.children.splice(idx, 1)
      child.parent = null
      child.parentElement = null
    },
    createElement: (tag) => createNode(tag),
    createText: (text) => ({ tag: '#text', text: String(text), children: [], parent: null, props: {} }),
    createComment: (text) => ({ tag: '#comment', text: String(text), children: [], parent: null, props: {} }),
    setText(node, text) { node.text = String(text) },
    setElementText(el, text) {
      el.children = text ? [{ tag: '#text', text: String(text), children: [], parent: el, props: {} }] : []
    },
    parentNode: (node) => node.parent,
    nextSibling(node) {
      if (!node.parent) return null
      const idx = node.parent.children.indexOf(node)
      return idx >= 0 ? node.parent.children[idx + 1] || null : null
    },
    querySelector: (sel) => (sel === 'body' ? bodyNode : null)
  })

  function findAll(root, predicate, out = []) {
    if (predicate(root)) out.push(root)
    for (const c of root.children || []) findAll(c, predicate, out)
    return out
  }
  function textOf(node) {
    if (node.tag === '#text') return node.text
    return (node.children || []).map(textOf).join('')
  }
  return { createApp, createNode, bodyNode, findAll, textOf }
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

  approx(layout.left.tx + layout.left.seamX * layout.left.width, 500, 0.2, 'left seam')
  approx(layout.right.tx + layout.right.seamX * layout.right.width, 0, 0.2, 'right seam')

  const cyD = (0.35 + 0.597) / 2
  const cyV = (0.327 + 0.6) / 2
  approx(layout.left.ty + cyD * layout.left.height, 300, 0.2, 'dorsal cy')
  approx(layout.right.ty + cyV * layout.right.height, 300, 0.2, 'ventral cy')

  const renderedHD = (0.597 - 0.35) * layout.left.height
  const renderedHV = (0.6 - 0.327) * layout.right.height
  approx(renderedHV, renderedHD, 0.5, 'matched vertical span')

  const leftTipX = layout.left.tx + 0.37 * layout.left.width
  const rightTipX = layout.right.tx + 0.603 * layout.right.width
  assert.ok(leftTipX >= 45 && leftTipX < 500)
  assert.ok(rightTipX > 0 && rightTipX <= 455)

  // Unsplit ('u') side returns null directly from computeSplitCompositeLayout
  assert.equal(computeSplitCompositeLayout({
    containerWidth: 1000,
    containerHeight: 600,
    dorsal: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'u' } },
    ventral: { naturalWidth: 2000, naturalHeight: 1333, meta: { layout: 'lr', seam_x: 0.49 } }
  }), null)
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

test('zooming out of "Zoom to wings" ends at the whole photos, with the seam in the middle', () => {
  // Stage 1000 x 600. Left photo 1500 x 1000 px from x = -300; right photo 1500 x 1000 from the seam -700
  const layout = {
    left: { tx: -300, ty: -200, width: 1500, height: 1000, mirror: false },
    right: { tx: -700, ty: -250, width: 1500, height: 1000, mirror: false }
  }
  // left reaches 800 px from the seam, right 800; top -250, bottom 800
  assert.deepEqual(splitPanArea(layout, 1000, 600), { left: -300, right: 1300, top: -250, bottom: 800, reach: 800, minScale: 600 / 1050 })
  // the same photos mirrored about the seam cover the same area
  const mirrored = {
    left: { ...layout.left, tx: 1200, mirror: true },
    right: { ...layout.right, tx: 800, mirror: true }
  }
  assert.deepEqual(splitPanArea(mirrored, 1000, 600), splitPanArea(layout, 1000, 600))
  // photos that already fit cannot shrink into an empty frame
  const whole = { left: { tx: 0, ty: 50, width: 1000, height: 500, mirror: false }, right: { tx: -500, ty: 50, width: 1000, height: 500, mirror: false } }
  assert.deepEqual(splitPanArea(whole, 1000, 600), { left: 0, right: 1000, top: 0, bottom: 600, reach: 500, minScale: 1 })
  assert.equal(splitPanArea(null, 1000, 600), null)
  assert.equal(splitPanArea(layout, 0, 0), null)
})

test('the photos can be moved over the stage but not off it', () => {
  const area = { left: -300, right: 1300, top: -250, bottom: 800, reach: 800, minScale: 600 / 1050 }
  const at = (scale, x, y) => clampSplitPan(area, 1000, 600, { scale, x, y })
  assert.deepEqual(at(1, 0, 0), { x: 0, y: 0 })              // the opening view is always allowed
  assert.deepEqual(at(1, 120, -80), { x: 120, y: -80 })      // and moves with the pointer
  assert.deepEqual(at(1, 9999, 9999), { x: 300, y: 250 })    // up to the photos' edges
  assert.deepEqual(at(1, -9999, -9999), { x: -300, y: -200 })
  assert.deepEqual(at(2, 9999, -9999), { x: 550, y: -350 })
  const out = at(area.minScale, 400, 400)                    // all of it in view: centred
  approx(out.x, 0, 1e-9)
  approx(out.y, 25, 1e-9)
  // a left photo much shorter than the right one (600 and 1200 px from the seam) stays in the frame too
  const uneven = { left: -100, right: 1700, top: 0, bottom: 600, reach: 1200, minScale: 500 / 1200 }
  const x = (scale, to) => clampSplitPan(uneven, 1000, 600, { scale, x: to, y: 0 }).x
  assert.equal(x(2, 9999), 350)                              // its outer edge meets the frame's
  assert.equal(x(2, -9999), -950)
  assert.equal(x(1, 9999), 100)
  approx(x(uneven.minScale, 9999), 0, 1e-9)                  // fully out: the seam in the middle
  // a left photo that ends 100 px inside the opening frame: zoomed in, its edge still stops at the frame's
  assert.equal(clampSplitPan({ ...uneven, left: 100 }, 1000, 600, { scale: 2, x: 9999, y: 0 }).x, 150)
  assert.deepEqual(clampSplitPan(null, 1000, 600, { scale: 1, x: 5, y: 6 }), { x: 5, y: 6 })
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

test('strict seam-containment invariant: regression fixtures return u and 0 of all eligible shipped pairs clip a wing', () => {
  const outlinesDoc = JSON.parse(readFileSync(resolve('public/data/wing_outlines.json'), 'utf8'))
  const photos = outlinesDoc.photos

  // Exact regression fixtures that previously clipped inner wing edges:
  // - CAM078520v: negative inter-wing gap (left max 0.460 > right min 0.428)
  // - CAM073666d: negative inter-wing gap
  // - M6369d: single-sided clamp at 0.220 crossed inside right box starting at 0.163
  assert.equal(computePhotoSplitMeta(photos.CAM078520v).layout, 'u')
  assert.equal(computePhotoSplitMeta(photos.CAM073666d).layout, 'u')
  assert.equal(computePhotoSplitMeta(photos.M6369d).layout, 'u')

  // 4-wing centered tray: CAM042388
  const d4 = splitMetaFromOutlines(photos, 'CAM042388d', '1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5')
  const v4 = splitMetaFromOutlines(photos, 'CAM042388v', '1XCeI3KsNk8Zufy2QvB2Tnbs_eoG6Ui1c')
  assert.equal(d4.layout, 'lr')
  assert.equal(v4.layout, 'lr')
  assert.ok(d4.seam_x >= d4.l_box[2] && d4.seam_x <= d4.r_box[0])
  assert.ok(v4.seam_x >= v4.l_box[2] && v4.seam_x <= v4.r_box[0])
  assert.equal(splitMetaFromOutlines(photos, 'CAM042388d', '1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5'), d4)
  assert.equal(splitMetaFromOutlines(photos, 'CAM042388d', 'DIFFERENT_FILE_ID'), null)

  // 4-wing left-shifted tray: CAM042067
  const dShift = splitMetaFromOutlines(photos, 'CAM042067d')
  const vShift = splitMetaFromOutlines(photos, 'CAM042067v')
  assert.equal(dShift.layout, 'lr')
  assert.equal(vShift.layout, 'lr')
  assert.ok(dShift.seam_x > 0.35 && dShift.seam_x < 0.41)
  assert.ok(vShift.seam_x > 0.35 && vShift.seam_x < 0.41)

  // 2-wing specimens: CAM071807 (l/r unmirrored) & CAM071804 (r/l mirrored)
  assert.equal(splitMetaFromOutlines(photos, 'CAM071807d').layout, 'l')
  assert.equal(splitMetaFromOutlines(photos, 'CAM071807v').layout, 'r')
  assert.equal(splitMetaFromOutlines(photos, 'CAM071804d').layout, 'r')
  assert.equal(splitMetaFromOutlines(photos, 'CAM071804v').layout, 'l')

  // 1-wing close-up specimen (CAM074002) is classified as 'u'
  assert.equal(splitMetaFromOutlines(photos, 'CAM074002d').layout, 'u')

  // Full containment invariant sweep over ALL paired d/v photos in shipped wing_outlines.json
  const byCam = new Map()
  for (const [key, entry] of Object.entries(photos)) {
    if (key.endsWith('d')) {
      const id = key.slice(0, -1)
      if (!byCam.has(id)) byCam.set(id, {})
      byCam.get(id).d = entry
    } else if (key.endsWith('v')) {
      const id = key.slice(0, -1)
      if (!byCam.has(id)) byCam.set(id, {})
      byCam.get(id).v = entry
    }
  }

  let eligibleCount = 0
  const violations = []
  for (const [id, pair] of byCam.entries()) {
    if (!pair.d || !pair.v) continue
    const dm = computePhotoSplitMeta(pair.d)
    const vm = computePhotoSplitMeta(pair.v)
    if (dm.layout === 'u' || vm.layout === 'u') continue
    eligibleCount++

    const dMeta = resolveSideSplitMeta({ splitMeta: dm })
    const vMeta = resolveSideSplitMeta({ splitMeta: vm })
    const dBox = dMeta.layout === 'r' ? dMeta.r_box : dMeta.l_box
    const vBox = vMeta.layout === 'l' ? vMeta.l_box : vMeta.r_box

    if (dMeta.layout === 'r' ? dMeta.seam_x > dBox.x1 : dMeta.seam_x < dBox.x2) {
      violations.push(`${id}:d`)
    }
    if (vMeta.layout === 'l' ? vMeta.seam_x < vBox.x2 : vMeta.seam_x > vBox.x1) {
      violations.push(`${id}:v`)
    }
  }
  assert.ok(eligibleCount > 6000, `expected >6000 eligible pairs, got ${eligibleCount}`)
  assert.deepEqual(violations, [], `expected 0 containment violations across ${eligibleCount} eligible pairs`)
})

test('selectSplitPair anchors side suffix to stem end and preserves extra d2/v2 photos', () => {
  const d = { Name: 'CAM042423d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D1' }
  const d2 = { Name: 'CAM042423d2.JPG', URL_to_view: 'https://drive.google.com/uc?id=D2' }
  const v = { Name: 'CAM042423v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V1' }
  const v2 = { Name: 'CAM042423v2.JPG', URL_to_view: 'https://drive.google.com/uc?id=V2' }

  const pair = selectSplitPair([d, d2, v, v2])
  assert.deepEqual(pair, { dorsal: d, ventral: v, extras: [d2, v2] })
  assert.equal(selectSplitPair([d]), null)
  assert.equal(selectSplitPair([v]), null)
  assert.equal(selectSplitPair([]), null)

  // Non-side English words ending in 'd'/'v' must NOT match dorsal/ventral
  assert.equal(selectSplitPair([
    { Name: 'specimen_edited.jpg', URL_to_view: 'https://example.org/1.jpg' },
    { Name: 'specimen_rev.jpg', URL_to_view: 'https://example.org/2.jpg' }
  ]), null)

  const noBox = resolveSideSplitMeta({ boxes: [] })
  assert.equal(noBox.layout, 'lr')
  assert.equal(noBox.seam_x, DEFAULT_SEAM_X)
})

test('evaluateSplitEligibility enforces Drive guard, pending deferral, outline errors, u disqualification, and mirrored full-tray fallback', () => {
  const driveD = { Name: 'CAM071804d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D1' }
  const driveV = { Name: 'CAM071804v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V1' }
  const fieldD = { Name: 'CAM999001d.JPG', URL_to_view: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/large.jpg' }
  const fieldV = { Name: 'CAM999001v.JPG', URL_to_view: 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/large.jpg' }

  // Field photo without Drive ID is immediately ineligible even while outlines are loading
  assert.equal(evaluateSplitEligibility({ dorsal: fieldD, ventral: fieldV, outlineStatus: 'loading' }).status, 'ineligible')
  // Drive pair defers cleanly while outlines are loading
  assert.equal(evaluateSplitEligibility({ dorsal: driveD, ventral: driveV, outlineStatus: 'loading' }).status, 'pending')
  // Outline fetch error or empty falls back cleanly (never stuck split)
  assert.equal(evaluateSplitEligibility({ dorsal: driveD, ventral: driveV, outlineStatus: 'error' }).status, 'ineligible')
  assert.equal(evaluateSplitEligibility({ dorsal: driveD, ventral: driveV, outlineStatus: 'empty' }).status, 'ineligible')

  // Mirrored 2-wing pair (CAM071804): eligible when zoomWings=true, falls back when zoomWings=false
  const outlines = {
    CAM071804d: { file: 'D1', w: [['fw', 'r', 'm350 320l100 0 0 100 -100 0z'], ['hw', 'r', 'm360 460l90 0 0 110 -90 0z']] },
    CAM071804v: { file: 'V1', w: [['fw', 'l', 'm350 320l100 0 0 100 -100 0z'], ['hw', 'l', 'm360 460l90 0 0 110 -90 0z']] }
  }
  const zoomedMir = evaluateSplitEligibility({ dorsal: driveD, ventral: driveV, outlinePhotos: outlines, outlineStatus: 'ready', zoomWings: true })
  assert.equal(zoomedMir.status, 'eligible')
  assert.equal(zoomedMir.needsMirror, true)
  const fullTrayMir = evaluateSplitEligibility({ dorsal: driveD, ventral: driveV, outlinePhotos: outlines, outlineStatus: 'ready', zoomWings: false })
  assert.equal(fullTrayMir.status, 'ineligible')
  assert.equal(fullTrayMir.reason, 'mirrored_full_tray')
})

test('VIEW_DEFAULTS defaults side to Dorsal and Ventral and shareView round-trips all 4 Side choices', () => {
  assert.equal(VIEW_DEFAULTS.side, 'Dorsal and Ventral')

  // Default desktop state omits side= in the URL, and legacy ?view=1 restores Dorsal and Ventral
  const defUrl = new URL(writeView('https://example.org/gallery/collection', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(defUrl.searchParams.has('side'), false)
  assert.equal(readView('?view=1', VIEW_DEFAULTS).side, 'Dorsal and Ventral')

  // Sharing from Split (D | V) explicitly serializes side= so any device restores Split (D | V)
  const splitUrl = new URL(writeView('https://example.org/gallery/collection', { ...VIEW_DEFAULTS, side: 'Split (D | V)' }, VIEW_DEFAULTS))
  assert.equal(splitUrl.searchParams.get('side'), 'Split (D | V)')
  assert.equal(readView(splitUrl.search, VIEW_DEFAULTS).side, 'Split (D | V)')

  for (const sideChoice of ['Dorsal and Ventral', 'Split (D | V)', 'Dorsal', 'Ventral']) {
    const url = writeView('https://example.org/gallery/collection', { ...VIEW_DEFAULTS, side: sideChoice }, VIEW_DEFAULTS)
    assert.equal(readView(new URL(url).search, VIEW_DEFAULTS).side, sideChoice)
  }

  assert.equal(readView('?side=InvalidSide', VIEW_DEFAULTS).side, 'Dorsal and Ventral')
})

test('getDefaultSide resolves Split (D | V) on mobile, Dorsal and Ventral on desktop, and respects explicit URL params', () => {
  const queriesSeen = []
  const makeWin = ({ mobile, search = '' }) => ({
    location: { search },
    matchMedia(q) {
      queriesSeen.push(q)
      return { matches: mobile && q === MOBILE_SPLIT_MEDIA_QUERY }
    }
  })

  assert.equal(MOBILE_SPLIT_MEDIA_QUERY, '(max-width: 767.98px)')
  assert.equal(getDefaultSide(makeWin({ mobile: false })), 'Dorsal and Ventral')
  assert.equal(getDefaultSide(makeWin({ mobile: true })), 'Split (D | V)')
  assert.ok(queriesSeen.includes('(max-width: 767.98px)'))
  assert.equal(getDefaultSide(undefined), 'Dorsal and Ventral')
  assert.equal(getDefaultSide({}), 'Dorsal and Ventral')

  // Explicit URL ?side= or legacy ?view=1 must NEVER be overridden by mobile default
  assert.equal(getDefaultSide(makeWin({ mobile: true, search: '?view=1' })), 'Dorsal and Ventral')
  assert.equal(getDefaultSide(makeWin({ mobile: true, search: '?side=Dorsal+and+Ventral' })), 'Dorsal and Ventral')
  assert.equal(getDefaultSide(makeWin({ mobile: true, search: '?side=Dorsal' })), 'Dorsal')
  assert.equal(getDefaultSide(makeWin({ mobile: true, search: '?side=Ventral' })), 'Ventral')
  assert.equal(getDefaultSide(makeWin({ mobile: false, search: '?view=1&side=Split+%28D+%7C+V%29' })), 'Split (D | V)')
  assert.equal(getDefaultSide(makeWin({ mobile: true, search: '?side=InvalidSide' })), 'Dorsal and Ventral')
})

test('usePhotoLightbox supports Split | Dorsal | Ventral toggling, invalidation, and single-photo fallback', () => {
  const { state, current, openLightbox, setViewMode, invalidateSplitPair, step, closeLightbox } = usePhotoLightbox()
  const dorsal = { Name: 'CAM042388d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D1' }
  const ventral = { Name: 'CAM042388v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V1' }
  const photos = [
    { src: 'https://cdn/d.jpg', originalUrl: dorsal.URL_to_view, name: dorsal.Name, alt: 'd', caption: 'CAM042388 dorsal' },
    { src: 'https://cdn/v.jpg', originalUrl: ventral.URL_to_view, name: ventral.Name, alt: 'v', caption: 'CAM042388 ventral' }
  ]

  openLightbox({ photos, index: 0, splitPair: { dorsal, ventral, camId: 'CAM042388' }, initialView: 'split' })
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

  setViewMode('split')
  invalidateSplitPair()
  assert.equal(state.splitPair, null)
  assert.equal(state.viewMode, 'photo')

  closeLightbox()
  assert.equal(state.open, false)
})

test('mounted PhotoCard, SplitWingCard, and PhotoLightbox handle extra d2/v2 photos, delayed u disqualification, outline failure, mirrored full-tray, and failed URLs', async () => {
  const stubPlugin = {
    name: 'test-split-sfc-client',
    enforce: 'pre',
    resolveId(source) {
      if (source === './PredictionPanel.vue' || source.endsWith('/PredictionPanel.vue')) return '\0stub:PredictionPanel'
      if (source === '@panzoom/panzoom') return '\0stub:Panzoom'
      return null
    },
    load(id) {
      if (id === '\0stub:PredictionPanel') {
        return `
          import { h } from 'vue'
          export default { name: 'PredictionPanelStub', props: ['item', 'nearViewport'], render() { return h('div') } }
        `
      }
      if (id === '\0stub:Panzoom') {
        return `
          export default function Panzoom(el) {
            let scale = 1
            let opts = { disablePan: true, touchAction: 'pan-y', cursor: 'zoom-in' }
            return {
              getScale: () => scale,
              getOptions: () => opts,
              setOptions(next) { opts = { ...opts, ...next } },
              zoom(s) { scale = s },
              zoomToPoint(s) { scale = s; el.dispatchEvent?.({ type: 'panzoomzoom', detail: { scale } }) },
              zoomWithWheel() { scale = 2; el.dispatchEvent?.({ type: 'panzoomzoom', detail: { scale } }) },
              pan() {},
              reset() { scale = 1; el.dispatchEvent?.({ type: 'panzoomreset', detail: { scale: 1 } }) },
              handleDown() {},
              handleMove() {},
              handleUp() {},
              destroy() {}
            }
          }
        `
      }
      if (id.endsWith('.vue') && !id.includes('node_modules')) {
        const src = readFileSync(id, 'utf8')
        const { descriptor } = parse(src, { filename: id })
        const compiled = compileScript(descriptor, {
          id,
          inlineTemplate: true,
          templateOptions: { ssr: false }
        })
        return compiled.content
      }
      return null
    }
  }

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevFetch = globalThis.fetch
  const prevResizeObserver = globalThis.ResizeObserver
  const prevIntersectionObserver = globalThis.IntersectionObserver

  const { createApp, createNode, bodyNode, findAll, textOf } = createMiniRenderer()
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  }
  globalThis.document = {
    body: bodyNode,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector: (sel) => (sel === 'body' ? bodyNode : null)
  }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ isIntersecting: true }]) }
    unobserve() {}
    disconnect() {}
  }
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })

  const vite = await createServer({
    configFile: false,
    root: resolve('.'),
    server: { middlewareMode: true, hmr: false, ws: false },
    ssr: { noExternal: ['@panzoom/panzoom'] },
    plugins: [stubPlugin],
    logLevel: 'silent'
  })

  try {
    const [
      { default: PhotoCard },
      { default: SplitWingCard },
      { default: PhotoLightbox },
      { default: GalleryOptionsBar },
      { resetWingOutlinesForTest },
      { useGlobalGalleryOptions },
      { usePhotoLightbox: useLb }
    ] = await Promise.all([
      vite.ssrLoadModule('/src/components/PhotoCard.vue'),
      vite.ssrLoadModule('/src/components/SplitWingCard.vue'),
      vite.ssrLoadModule('/src/components/PhotoLightbox.vue'),
      vite.ssrLoadModule('/src/components/GalleryOptionsBar.vue'),
      vite.ssrLoadModule('/src/composables/useWingOutlines.js'),
      vite.ssrLoadModule('/src/composables/useGlobalGalleryOptions.js'),
      vite.ssrLoadModule('/src/composables/usePhotoLightbox.js')
    ])

    const { side, zoomWings } = useGlobalGalleryOptions()
    const lb = useLb()
    zoomWings.value = true

    // 0. GalleryOptionsBar defaults to Dorsal and Ventral on desktop and 1-click toggles Split (D | V) <-> Dorsal and Ventral
    assert.equal(side.value, 'Dorsal and Ventral')
    const optsRoot = createNode('div')
    const optsApp = createApp({ render: () => h(GalleryOptionsBar, { currentTab: 'Collection' }) })
    optsApp.mount(optsRoot)
    await nextTick()
    const toggleDefaultBtn = findAll(optsRoot, n => n.props['data-testid'] === 'side-toggle-default')[0]
    const toggleSplitBtn = findAll(optsRoot, n => n.props['data-testid'] === 'side-toggle-split')[0]
    assert.ok(toggleDefaultBtn && toggleSplitBtn, 'expected 1-click quick view toggle buttons')
    assert.equal(toggleDefaultBtn.props['aria-pressed'], true)
    assert.equal(toggleSplitBtn.props['aria-pressed'], false)
    toggleSplitBtn.props.onClick()
    await nextTick()
    assert.equal(side.value, 'Split (D | V)')
    assert.equal(toggleDefaultBtn.props['aria-pressed'], false)
    assert.equal(toggleSplitBtn.props['aria-pressed'], true)
    toggleDefaultBtn.props.onClick()
    await nextTick()
    assert.equal(side.value, 'Dorsal and Ventral')
    assert.equal(toggleDefaultBtn.props['aria-pressed'], true)
    assert.equal(toggleSplitBtn.props['aria-pressed'], false)
    optsApp.unmount()

    const outlinesReady = {
      CAM042423d: { file: 'D42423', w: [['fw', 'l', 'm360 320l100 0 0 110 -100 0z'], ['hw', 'l', 'm380 460l80 0 0 120 -80 0z'], ['fw', 'r', 'm510 320l100 0 0 110 -100 0z'], ['hw', 'r', 'm510 460l80 0 0 120 -80 0z']] },
      CAM042423v: { file: 'V42423', w: [['fw', 'l', 'm360 320l100 0 0 110 -100 0z'], ['hw', 'l', 'm380 460l80 0 0 120 -80 0z'], ['fw', 'r', 'm510 320l100 0 0 110 -100 0z'], ['hw', 'r', 'm510 460l80 0 0 120 -80 0z']] },
      CAM074002d: { file: 'D74002', w: [['fw', 'l', 'm100 100l500 0 0 400 -500 0z']] },
      CAM074002v: { file: 'V74002', w: [['fw', 'l', 'm100 100l500 0 0 400 -500 0z']] },
      CAM071804d: { file: 'D71804', w: [['fw', 'r', 'm350 320l100 0 0 100 -100 0z'], ['hw', 'r', 'm360 460l90 0 0 110 -90 0z']] },
      CAM071804v: { file: 'V71804', w: [['fw', 'l', 'm350 320l100 0 0 100 -100 0z'], ['hw', 'l', 'm360 460l90 0 0 110 -90 0z']] }
    }

    // 1. Specimen with d, d2, v, v2 shows "+2 photos" chip and opens Lightbox on first extra photo
    resetWingOutlinesForTest(outlinesReady, 'ready')
    const extraItem = {
      CAM_ID: 'CAM042423',
      Species: 'Mechanitis polymnia',
      all_photos: [
        { Name: 'CAM042423d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D42423' },
        { Name: 'CAM042423d2.JPG', URL_to_view: 'https://drive.google.com/uc?id=D42423_2' },
        { Name: 'CAM042423v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V42423' },
        { Name: 'CAM042423v2.JPG', URL_to_view: 'https://drive.google.com/uc?id=V42423_2' }
      ]
    }
    const cardRoot1 = createNode('div')
    const cardApp1 = createApp({ render: () => h(PhotoCard, { item: extraItem, side: 'Split (D | V)' }) })
    cardApp1.mount(cardRoot1)
    await nextTick()

    assert.equal(findAll(cardRoot1, n => n.props['data-testid'] === 'split-wing-card').length, 1)
    // One keyboard tab stop per split card (on .split-stage, not duplicated on halves)
    const tabStops = findAll(cardRoot1, n => n.props['data-testid'] === 'split-wing-card' || n.props['data-half'])
      .filter(n => n.props.tabindex === 0)
    assert.equal(tabStops.length, 1)

    const chip = findAll(cardRoot1, n => n.props['data-testid'] === 'split-extras-chip')[0]
    assert.ok(chip, 'expected +2 photos chip for d, d2, v, v2 specimen')
    assert.match(textOf(chip), /\+2 photos/)
    chip.props.onClick()
    await nextTick()
    assert.equal(lb.state.open, true)
    assert.equal(lb.state.viewMode, 'photo')
    assert.equal(lb.state.photos.length, 4)
    assert.equal(lb.current.value.name, 'CAM042423d2.JPG')
    lb.closeLightbox()
    cardApp1.unmount()

    // 2. Delayed metadata & 'u' disqualification on BOTH mounted PhotoCard and mounted PhotoLightbox
    resetWingOutlinesForTest(null, 'loading')
    const unsplitItem = {
      CAM_ID: 'CAM074002',
      Species: 'Heliconius',
      all_photos: [
        { Name: 'CAM074002d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D74002' },
        { Name: 'CAM074002v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V74002' }
      ]
    }
    const cardRoot2 = createNode('div')
    const cardApp2 = createApp({ render: () => h(PhotoCard, { item: unsplitItem, side: 'Split (D | V)' }) })
    cardApp2.mount(cardRoot2)
    await nextTick()

    // While loading, PhotoCard holds split cleanly behind pending placeholder (no premature split)
    assert.equal(findAll(cardRoot2, n => n.props['data-testid'] === 'split-pending-placeholder').length, 1)
    assert.equal(findAll(cardRoot2, n => n.props['data-testid'] === 'split-wing-card').length, 0)

    // Mount PhotoLightbox and force-open CAM074002 in split while outlines are loading
    const lbRoot = createNode('div')
    const lbApp = createApp({ render: () => h(PhotoLightbox) })
    lbApp.mount(lbRoot)
    lb.openLightbox({
      photos: [
        { src: 'https://cdn/d.jpg', originalUrl: unsplitItem.all_photos[0].URL_to_view, name: 'CAM074002d.JPG', alt: 'd', caption: 'CAM074002 dorsal' },
        { src: 'https://cdn/v.jpg', originalUrl: unsplitItem.all_photos[1].URL_to_view, name: 'CAM074002v.JPG', alt: 'v', caption: 'CAM074002 ventral' }
      ],
      index: 0,
      splitPair: { dorsal: unsplitItem.all_photos[0], ventral: unsplitItem.all_photos[1], camId: 'CAM074002' },
      initialView: 'split'
    })
    await nextTick()
    assert.equal(findAll(bodyNode, n => n.props['data-testid'] === 'lb-split-pending').length, 1)

    // Outlines settle with 'u': BOTH PhotoCard and PhotoLightbox immediately disqualify split!
    resetWingOutlinesForTest(outlinesReady, 'ready')
    await nextTick()
    await nextTick()
    assert.equal(findAll(cardRoot2, n => n.props['data-testid'] === 'split-wing-card').length, 0)
    assert.equal(findAll(cardRoot2, n => n.props.class === 'img-wrapper' || String(n.props.class || '').includes('img-wrapper')).length, 2)
    assert.equal(lb.state.viewMode, 'photo')
    assert.equal(lb.state.splitPair, null)
    assert.equal(findAll(bodyNode, n => n.props['data-testid'] === 'lightbox-view-toggle').length, 0)
    lb.closeLightbox()
    cardApp2.unmount()

    // 3. Outline fetch failure ('error') falls back cleanly to side-by-side on card and photo mode in lightbox
    resetWingOutlinesForTest(null, 'error')
    const cardRoot3 = createNode('div')
    const cardApp3 = createApp({ render: () => h(PhotoCard, { item: extraItem, side: 'Split (D | V)' }) })
    cardApp3.mount(cardRoot3)
    await nextTick()
    assert.equal(findAll(cardRoot3, n => n.props['data-testid'] === 'split-wing-card').length, 0)
    assert.equal(findAll(cardRoot3, n => String(n.props.class || '').includes('img-wrapper')).length, 4)
    cardApp3.unmount()

    // 4. Mirrored 2-wing pair (CAM071804): split when zoomWings=true, falls back to side-by-side when zoomWings=false;
    //    Lightbox hides "Show split tray" for mirrored pair and keeps clean CAM ID caption
    resetWingOutlinesForTest(outlinesReady, 'ready')
    const mirroredItem = {
      CAM_ID: 'CAM071804',
      Species: 'Heliconius melpomene',
      all_photos: [
        { Name: 'CAM071804d.JPG', URL_to_view: 'https://drive.google.com/uc?id=D71804' },
        { Name: 'CAM071804v.JPG', URL_to_view: 'https://drive.google.com/uc?id=V71804' }
      ]
    }
    const cardRoot4 = createNode('div')
    const cardApp4 = createApp({ render: () => h(PhotoCard, { item: mirroredItem, side: 'Split (D | V)' }) })
    cardApp4.mount(cardRoot4)
    await nextTick()
    assert.equal(findAll(cardRoot4, n => n.props['data-testid'] === 'split-wing-card').length, 1)

    zoomWings.value = false
    await nextTick()
    assert.equal(findAll(cardRoot4, n => n.props['data-testid'] === 'split-wing-card').length, 0)
    assert.equal(findAll(cardRoot4, n => String(n.props.class || '').includes('img-wrapper')).length, 2)
    zoomWings.value = true
    cardApp4.unmount()

    lb.openLightbox({
      photos: [
        { src: 'https://cdn/d.jpg', originalUrl: mirroredItem.all_photos[0].URL_to_view, name: 'CAM071804d.JPG', alt: 'd', caption: 'CAM071804 dorsal' },
        { src: 'https://cdn/v.jpg', originalUrl: mirroredItem.all_photos[1].URL_to_view, name: 'CAM071804v.JPG', alt: 'v', caption: 'CAM071804 ventral' }
      ],
      index: 0,
      splitPair: { dorsal: mirroredItem.all_photos[0], ventral: mirroredItem.all_photos[1], camId: 'CAM071804' },
      initialView: 'split'
    })
    await nextTick()
    assert.equal(findAll(bodyNode, n => n.props['data-testid'] === 'lb-split-tray-btn').length, 0)
    const capEl = findAll(bodyNode, n => n.props['data-testid'] === 'lb-caption')[0]
    assert.equal(textOf(capEl), 'CAM071804')
    const dlgEl = findAll(bodyNode, n => n.props.role === 'dialog')[0]
    assert.equal(dlgEl.props['aria-label'], 'CAM071804 split (D | V)')
    lb.closeLightbox()
    lbApp.unmount()

    // 5. Failed non-HEIC photo after all proxy tiers shows visible error panel + Retry + Open original
    const splitRoot = createNode('div')
    const splitApp = createApp({
      render: () => h(SplitWingCard, {
        dorsal: extraItem.all_photos[0],
        ventral: extraItem.all_photos[2],
        camId: 'CAM042423'
      })
    })
    splitApp.mount(splitRoot)
    await nextTick()

    const vImg = findAll(splitRoot, n => n.tag === 'img' && n.props['data-side'] === 'Ventral')[0]
    assert.ok(vImg)
    // Exhaust every proxy fallback tier
    for (let attempt = 0; attempt < 8; attempt++) {
      if (findAll(splitRoot, n => n.props['data-testid'] === 'split-error-ventral').length) break
      vImg.props.onError({ target: vImg })
      await nextTick()
    }
    const errPanel = findAll(splitRoot, n => n.props['data-testid'] === 'split-error-ventral')[0]
    assert.ok(errPanel, 'expected visible error panel after exhausting fallback tiers')
    assert.match(textOf(errPanel), /Ventral failed to load/)
    const retryBtn = findAll(errPanel, n => n.tag === 'button')[0]
    const origLink = findAll(errPanel, n => n.tag === 'a')[0]
    assert.ok(retryBtn && origLink)
    retryBtn.props.onClick({ stopPropagation() {} })
    await nextTick()
    assert.equal(findAll(splitRoot, n => n.props['data-testid'] === 'split-error-ventral').length, 0)
    splitApp.unmount()

    resetWingOutlinesForTest(null, 'idle')
  } finally {
    await vite.close()
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    globalThis.fetch = prevFetch
    globalThis.ResizeObserver = prevResizeObserver
    globalThis.IntersectionObserver = prevIntersectionObserver
  }
})

test('SplitWingCard, PhotoCard, PhotoLightbox, GalleryOptionsBar, and App compile cleanly with Round 2 polish', () => {
  const compSrc = readFileSync('src/utils/wingComposite.js', 'utf8')
  assert.doesNotMatch(compSrc, /detectSeamFromImage|getImageData/)

  const splitCard = parse(readFileSync('src/components/SplitWingCard.vue', 'utf8'), { filename: 'SplitWingCard.vue' }).descriptor
  compileScript(splitCard, { id: 'split-wing-card' })
  assert.match(splitCard.scriptSetup.content, /new AbortController\(\)/)
  assert.match(splitCard.scriptSetup.content, /splitMetaFromOutlines/)
  assert.match(splitCard.scriptSetup.content, /computeSplitCompositeLayout/)
  assert.match(splitCard.template.content, /data-badge="Dorsal"/)
  assert.match(splitCard.template.content, /data-badge="Ventral"/)
  assert.match(splitCard.template.content, /:title="dorsalMirrorTitle"/)
  assert.match(splitCard.template.content, /:title="ventralMirrorTitle"/)
  assert.match(splitCard.template.content, /:data-mirrored="layout\?\.right\?\.mirror \? 'true' : undefined"/)
  assert.match(splitCard.template.content, /class="wing-overlay"[\s\S]*viewBox="0 0 1000 1000"/)

  const photoCard = parse(readFileSync('src/components/PhotoCard.vue', 'utf8'), { filename: 'PhotoCard.vue' }).descriptor
  compileScript(photoCard, { id: 'photo-card-split' })
  assert.match(photoCard.template.content, /<SplitWingCard/)
  assert.match(photoCard.template.content, /data-testid="split-extras-chip"/)
  assert.match(photoCard.scriptSetup.content, /evaluateSplitEligibility/)

  const lightbox = parse(readFileSync('src/components/PhotoLightbox.vue', 'utf8'), { filename: 'PhotoLightbox.vue' }).descriptor
  compileScript(lightbox, { id: 'photo-lightbox-split' })
  assert.match(lightbox.template.content, /<SplitWingCard/)
  assert.match(lightbox.template.content, /:enable-panzoom="true"/)
  assert.match(lightbox.template.content, /Show split tray/)
  assert.match(lightbox.template.content, /data-testid="lightbox-view-toggle"/)

  const optsBar = parse(readFileSync('src/components/GalleryOptionsBar.vue', 'utf8'), { filename: 'GalleryOptionsBar.vue' }).descriptor
  compileScript(optsBar, { id: 'opts-bar-split' })
  assert.match(optsBar.template.content, /<option value="">Both<\/option>\s*<option value="Dorsal">Dorsal only<\/option>\s*<option value="Ventral">Ventral only<\/option>\s*<\/select>/)
  assert.match(optsBar.template.content, /data-testid="side-quick-toggle"/)
  assert.match(optsBar.template.content, /data-testid="side-toggle-default"/)
  assert.match(optsBar.template.content, /data-testid="side-toggle-split"/)

  const app = parse(readFileSync('src/App.vue', 'utf8'), { filename: 'App.vue' }).descriptor
  compileScript(app, { id: 'app-split' })
  assert.match(app.scriptSetup.content, /currentSide === 'Split \(D \| V\)'/)
})
