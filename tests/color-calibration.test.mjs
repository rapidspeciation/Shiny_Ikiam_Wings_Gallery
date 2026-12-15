import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import {
  CC_REF_SRGB_DESC,
  FLAG_CLIPPED_252,
  FLAG_TOP_PATCH_OOB,
  buildChannelLut256,
  decodeWireEntryToLuts,
  decodeWireEntryToSvgTables,
  parseWireEntry,
  filterIdForKey
} from '../src/utils/colorCalibration.js'
import {
  useColorCalibration,
  ensureColorLuts,
  retainColorFilter,
  releaseColorFilter,
  resetColorCalibrationForTest
} from '../src/composables/useColorCalibration.js'
import { loadColorLuts } from '../src/composables/useCurationData.js'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'

function packPatches(rows) {
  const bytes = Uint8Array.from(rows.flat())
  return Buffer.from(bytes).toString('base64')
}

// Representative real pilot wire payloads (anonymized, 0 specimen IDs; canonical string / [b64, flags])
const CLIPPED_OVEREXPOSED = ['////9ff24ePivsC/jI2PT05R', FLAG_CLIPPED_252]
const DARK_UNDEREXPOSED = 'w8PIo6WpfX6CUVBVKisvEhIU'
const COOL_WB_CAST = '2eDowszUo6y1dXyESExVHyMm'
const TOP_CROPPED_CC = ['2N3hvcTMmaCoaW10ODtCFhcb', 2]

test('decoder produces exact 256-node strictly monotone sRGB tables matching Munsell targets', () => {
  for (const raw of [CLIPPED_OVEREXPOSED, DARK_UNDEREXPOSED, COOL_WB_CAST, TOP_CROPPED_CC]) {
    const luts = decodeWireEntryToLuts(raw)
    assert.ok(luts, 'expected decoded LUTs')
    for (const ch of ['r', 'g', 'b']) {
      const arr = luts[ch]
      assert.equal(arr.length, 256)
      assert.equal(arr[0], 0)
      for (let i = 1; i < 256; i++) {
        assert.ok(arr[i] >= arr[i - 1], `${ch}[${i}] decreased: ${arr[i]} < ${arr[i - 1]}`)
        assert.ok(arr[i] >= 0 && arr[i] <= 1, `${ch}[${i}] out of [0,1]: ${arr[i]}`)
      }
    }
    const tables = decodeWireEntryToSvgTables(raw)
    for (const ch of ['r', 'g', 'b']) {
      const parts = tables[ch].split(' ')
      assert.equal(parts.length, 256)
      assert.ok(parts.every(v => Number.isFinite(Number(v))))
    }
  }

  // Cool white-balance cast: N5 raw RGB = [117, 124, 132] should neutralize to CC_REF_SRGB_DESC[3] (~0.4831)
  const cool = decodeWireEntryToLuts(COOL_WB_CAST)
  const rN5 = cool.r[117]
  const gN5 = cool.g[124]
  const bN5 = cool.b[132]
  assert.ok(Math.abs(rN5 - CC_REF_SRGB_DESC[3]) < 0.005, `rN5=${rN5}`)
  assert.ok(Math.abs(gN5 - CC_REF_SRGB_DESC[3]) < 0.005, `gN5=${gN5}`)
  assert.ok(Math.abs(bN5 - CC_REF_SRGB_DESC[3]) < 0.005, `bN5=${bN5}`)
  assert.ok(Math.abs(rN5 - bN5) < 0.005, 'R-B cast collapsed at N5')

  // Unclipped photos reach pure white (1.0, 1.0, 1.0) at x = 1.0
  const dark = decodeWireEntryToLuts(DARK_UNDEREXPOSED)
  assert.equal(dark.r[255], 1.0)
  assert.equal(dark.g[255], 1.0)
  assert.equal(dark.b[255], 1.0)
})

test('clipped white patch on ANY channel or top_patch_oob enforces shared neutral N9.5 ceiling across R/G/B', () => {
  // All 3 channels clipped at 255
  const allClipped = decodeWireEntryToLuts(CLIPPED_OVEREXPOSED)
  assert.equal(allClipped.r[255], CC_REF_SRGB_DESC[0])
  assert.equal(allClipped.g[255], CC_REF_SRGB_DESC[0])
  assert.equal(allClipped.b[255], CC_REF_SRGB_DESC[0])

  // Single-channel clip (only R >= 252; G and B unclipped): all three MUST still share N9.5 ceiling
  const singleChClipB64 = packPatches([
    [253, 248, 245], // N9.5: only R clipped
    [212, 206, 200], // N8
    [172, 166, 160], // N6.5
    [130, 125, 120], // N5
    [88, 84, 80],    // N3.5
    [48, 45, 42]     // N2
  ])
  const singleClip = decodeWireEntryToLuts(singleChClipB64)
  assert.ok(singleClip)
  assert.equal(singleClip.r[255], CC_REF_SRGB_DESC[0])
  assert.equal(singleClip.g[255], CC_REF_SRGB_DESC[0])
  assert.equal(singleClip.b[255], CC_REF_SRGB_DESC[0])
  assert.equal(singleClip.r[255], singleClip.g[255])
  assert.equal(singleClip.g[255], singleClip.b[255])

  // top_patch_oob flag set even when measured N9.5 < 252
  const oobEntry = [DARK_UNDEREXPOSED, FLAG_TOP_PATCH_OOB]
  const oob = decodeWireEntryToLuts(oobEntry)
  assert.ok(oob)
  assert.equal(oob.r[255], CC_REF_SRGB_DESC[0])
  assert.equal(oob.g[255], CC_REF_SRGB_DESC[0])
  assert.equal(oob.b[255], CC_REF_SRGB_DESC[0])

  // Explicit clipped flag also enforces shared ceiling
  const flagClipped = decodeWireEntryToLuts([DARK_UNDEREXPOSED, FLAG_CLIPPED_252])
  assert.equal(flagClipped.r[255], CC_REF_SRGB_DESC[0])
  assert.equal(flagClipped.g[255], CC_REF_SRGB_DESC[0])
  assert.equal(flagClipped.b[255], CC_REF_SRGB_DESC[0])
})

test('invalid, missing, or degenerate wire entries fail safely to null', () => {
  assert.equal(parseWireEntry(null), null)
  assert.equal(parseWireEntry(42), null)
  assert.equal(parseWireEntry({ p: DARK_UNDEREXPOSED }), null)
  assert.equal(decodeWireEntryToSvgTables(null), null)
  assert.equal(decodeWireEntryToSvgTables(''), null)
  assert.equal(decodeWireEntryToSvgTables('not-valid-b64!!!'), null)
  assert.equal(decodeWireEntryToSvgTables(Buffer.from([1, 2, 3]).toString('base64')), null)

  // Flat degenerate ramp (< 3 distinct knots)
  const flat = packPatches([
    [100, 100, 100], [100, 100, 100], [100, 100, 100],
    [100, 100, 100], [100, 100, 100], [100, 100, 100]
  ])
  assert.equal(decodeWireEntryToLuts(flat), null)
  assert.equal(buildChannelLut256([1, 2]).degenerate, true)
})

test('useColorCalibration ref-counts activeDefs and degrades gracefully when data file is absent', async () => {
  const { lutStatus, activeDefs } = useColorCalibration()

  // Graceful empty fallback when loader returns {}
  resetColorCalibrationForTest(null)
  assert.equal(lutStatus.value, 'idle')
  ensureColorLuts(async () => ({}))
  await new Promise(r => setTimeout(r, 10))
  assert.equal(lutStatus.value, 'empty')
  assert.equal(retainColorFilter('SPEC001d.JPG'), null)
  assert.equal(Object.keys(activeDefs).length, 0)

  // Ready map with ref-counting across card + lightbox
  resetColorCalibrationForTest({
    SPEC001d: DARK_UNDEREXPOSED,
    SPEC002v: [COOL_WB_CAST, 0],
    BAD001d: 'short'
  })
  assert.equal(lutStatus.value, 'ready')

  const id1 = retainColorFilter('SPEC001d.JPG')
  assert.equal(id1, filterIdForKey('SPEC001d'))
  assert.ok(activeDefs[id1])
  assert.equal(Object.keys(activeDefs).length, 1)

  // Second retain (e.g. lightbox) increments refcount without duplicating DOM defs
  const id2 = retainColorFilter('SPEC001d.JPG')
  assert.equal(id2, id1)
  assert.equal(Object.keys(activeDefs).length, 1)

  // Missing and malformed entries return null and do not pollute activeDefs
  assert.equal(retainColorFilter('MISSING999d.JPG'), null)
  assert.equal(retainColorFilter('BAD001d.JPG'), null)
  assert.equal(Object.keys(activeDefs).length, 1)

  // First release keeps filter active; second release unmounts it
  releaseColorFilter(id1)
  assert.ok(activeDefs[id1])
  releaseColorFilter(id2)
  assert.equal(activeDefs[id1], undefined)
  assert.equal(Object.keys(activeDefs).length, 0)

  resetColorCalibrationForTest(null)
})

test('SVG filter host, PhotoCard, PhotoLightbox, App navbar, and GalleryOptionsBar enforce color-calibration contracts', () => {
  const defsSrc = readFileSync('src/components/ColorCalibrationDefs.vue', 'utf8')
  const defs = parse(defsSrc, { filename: 'ColorCalibrationDefs.vue' }).descriptor
  compileScript(defs, { id: 'cc-defs' })
  assert.match(defs.template.content, /color-interpolation-filters="sRGB"/)
  assert.match(defs.template.content, /<feComponentTransfer>/)
  const defsCss = defs.styles.map(s => s.content.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n')
  assert.doesNotMatch(defsCss, /display\s*:\s*none/)
  assert.match(defsCss, /position\s*:\s*absolute/)
  assert.doesNotMatch(defs.template.content.replace(/<!--[\s\S]*?-->/g, ''), /display\s*:\s*none/)

  const cardSrc = readFileSync('src/components/PhotoCard.vue', 'utf8')
  const card = parse(cardSrc, { filename: 'PhotoCard.vue' }).descriptor
  compileScript(card, { id: 'photo-card' })
  assert.match(card.template.content, /:style="filterStyleFor\(index\)"\s+class="panzoom-img"/)
  assert.doesNotMatch(card.template.content, /class="zoom-layer"[^>]*filterStyleFor/)
  assert.match(card.scriptSetup.content, /name:\s*p\.Name/)

  const lbSrc = readFileSync('src/components/PhotoLightbox.vue', 'utf8')
  const lb = parse(lbSrc, { filename: 'PhotoLightbox.vue' }).descriptor
  compileScript(lb, { id: 'photo-lightbox' })
  assert.match(lb.template.content, /:style="lbFilterStyle"/)
  assert.match(lb.template.content, /v-if="calibrateColors && activeFilterId && !heicFailed"/)
  assert.match(lb.template.content, /:aria-pressed="!peekOriginal"/)
  assert.match(lb.template.content, />\s*Calibrated\s*</)
  assert.match(lb.template.content, /@load="onImgLoad"/)
  assert.match(lb.template.content, /@error="onImgError"/)
  assert.match(lb.template.content, /<a v-if="!heicFailed" class="lb-link"/)
  assert.match(lb.scriptSetup.content, /heicFailed\.value = true[\s\S]*full\.value = false/)

  const optsSrc = readFileSync('src/components/GalleryOptionsBar.vue', 'utf8')
  const opts = parse(optsSrc, { filename: 'GalleryOptionsBar.vue' }).descriptor
  compileScript(opts, { id: 'gallery-opts' })
  assert.doesNotMatch(opts.template.content, /Calibrate colors/)
  assert.match(opts.template.content, /Wing boxes[\s\S]*Wing outlines/)
  assert.doesNotMatch(opts.scriptSetup.content, /watch\(lutStatus/)

  const appSrc = readFileSync('src/App.vue', 'utf8')
  const app = parse(appSrc, { filename: 'App.vue' }).descriptor
  compileScript(app, { id: 'app-root' })
  assert.match(app.template.content, /Calibrate colors/)
  assert.doesNotMatch(app.template.content, /\(loading|\(unavailable\)/)
  assert.doesNotMatch(app.template.content, /\bLUT\b|CIE Y/)
  assert.match(app.scriptSetup.content, /const calibrateUnavailable = computed\(\(\) => lutStatus\.value === 'empty' \|\| lutStatus\.value === 'error'\)/)
  assert.doesNotMatch(app.scriptSetup.content, /calibrateColors\.value = false/)
  assert.match(app.scriptSetup.content, /watch\(calibrateColors,/)
})

test('failed color_luts load leaves calibrateColors untouched and allows retrying to ready', async () => {
  const { ref, watch, nextTick } = await import('vue')
  const { lutStatus, lutMap } = useColorCalibration()
  resetColorCalibrationForTest(null)

  const calibrateColors = ref(true)
  let attempt = 0
  const flakyLoader = async () => {
    attempt += 1
    if (attempt === 1) throw new Error('HTTP 404')
    return { SPEC001d: DARK_UNDEREXPOSED }
  }
  const stop = watch(calibrateColors, (on) => {
    if (on) ensureColorLuts(flakyLoader)
  }, { immediate: true })

  await new Promise(r => setTimeout(r, 15))
  assert.equal(lutStatus.value, 'error')
  // User preference must stay ON so share URLs are never polluted with calibrateColors=0
  assert.equal(calibrateColors.value, true)
  assert.equal(attempt, 1)

  // Toggling OFF -> ON retries cleanly and recovers to ready
  calibrateColors.value = false
  await nextTick()
  calibrateColors.value = true
  await new Promise(r => setTimeout(r, 15))
  assert.equal(attempt, 2)
  assert.equal(lutStatus.value, 'ready')
  assert.equal(lutMap.value.SPEC001d, DARK_UNDEREXPOSED)

  stop()
  resetColorCalibrationForTest(null)
})

test('loadColorLuts retries after HTTP failure and parses the canonical { p: { ... } } JSON envelope cleanly', async () => {
  const prevFetch = globalThis.fetch
  const requested = []
  let failOnce = true
  globalThis.fetch = async (url) => {
    requested.push(String(url))
    if (failOnce) {
      failOnce = false
      return { ok: false, status: 404, json: async () => ({}) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        v: 1,
        enc: 'patch6x3_u8_b64',
        p: {
          SPEC010d: DARK_UNDEREXPOSED,
          SPEC011v: CLIPPED_OVEREXPOSED
        }
      })
    }
  }
  try {
    await assert.rejects(loadColorLuts(), /Failed to load color_luts\.json/)
    const map = await loadColorLuts()
    assert.equal(requested.length, 2)
    assert.match(requested[1], /data\/color_luts\.json$/)
    assert.equal(map.SPEC010d, DARK_UNDEREXPOSED)
    assert.deepEqual(map.SPEC011v, CLIPPED_OVEREXPOSED)
    assert.ok(Object.isFrozen(map))
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('shareView omits default calibrateColors=true, round-trips calibrateColors=false, and accepts legacy =1', () => {
  assert.equal(VIEW_DEFAULTS.calibrateColors, true)
  const defUrl = new URL(writeView('https://example.org/gallery/collection', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(defUrl.searchParams.has('calibrateColors'), false)

  const offUrl = new URL(writeView('https://example.org/gallery/collection', { ...VIEW_DEFAULTS, calibrateColors: false }, VIEW_DEFAULTS))
  assert.equal(offUrl.searchParams.get('calibrateColors'), '0')
  assert.equal(readView(offUrl.search, VIEW_DEFAULTS).calibrateColors, false)
  assert.equal(readView('?calibrateColors=1', VIEW_DEFAULTS).calibrateColors, true)
  assert.equal(readView('?calibrateColors=invalid', VIEW_DEFAULTS).calibrateColors, true)
})
