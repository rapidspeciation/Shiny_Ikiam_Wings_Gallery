import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { parse } from '@vue/compiler-sfc'
import { taxonInfo, fmtPct, lowConfidenceMessage, LOW_CONFIDENCE } from '../src/utils/aiCandidates.js'
import { buildTree, SUBSP_MIN } from '../src/utils/taxonTree.js'
import { visiblePhotos, clampIndex, refTileState, sourceLabel } from '../src/utils/refPhotos.js'
import { cropView, cropLayout, boxInFrame, placeMarks, CROP_MARGIN, MIN_GAIN, TAP } from '../src/utils/cropGeometry.js'

const checklist = {
  'Pteronymia ozia': { countries: { Ecuador: 1, Bolivia: 1 }, East: 1, West: 0 },
  'Dircenna dero': { countries: { Ecuador: 1 }, East: 0, West: 1 },
  'Godyris zavaleta': { countries: { Peru: 1 } },
}
const leaves = [
  ['Pteronymia ozia tanampaya', 0.36], ['Pteronymia ozia ozia', 0.03], ['Pteronymia ozia', 0.01],
  ['Dircenna dero', 0.3], ['Godyris zavaleta', 0.2],
  ...Array.from({ length: 8 }, (_, i) => [`Genus${i} species${i}`, 0.1 / 8]),
]

async function loadPredict() {
  const vite = await createServer({ configFile: 'vite.config.js', server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  return { vite, mod: await vite.ssrLoadModule('/src/utils/aiPredict.js') }
}

test('the table is built from the (re-ranked) species marginals with strong subspecies', async () => {
  const { vite, mod } = await loadPredict()
  try {
    const any = mod.rankLeaves(leaves, checklist, { topK: 10 })
    assert.equal(any.species.length, 10)
    const tree = buildTree(any)
    assert.deepEqual(tree.slice(0, 3).map((g) => g.taxon), ['Pteronymia', 'Dircenna', 'Godyris'])
    const ozia = tree[0].species[0]
    assert.equal(ozia.taxon, 'Pteronymia ozia')
    assert.ok(Math.abs(ozia.prob - 0.4) < 1e-3)
    // first subspecies always, others only >= 5%
    assert.deepEqual(ozia.subspecies.map((s) => [s.taxon, s.prob]), [['Pteronymia ozia tanampaya', 0.36]])
    assert.ok(ozia.subspecies.slice(1).every((s) => s.prob >= SUBSP_MIN))
    assert.equal(tree.some((g) => g.species.some((s) => s.oor)), false)
    // side of the Andes only tags (it no longer re-ranks): Pteronymia ozia is East only
    const west = mod.rankLeaves(leaves, checklist, { country: 'Ecuador', side: 'West', topK: 10 })
    const w = buildTree(west)
    assert.equal(w[0].taxon, 'Pteronymia')
    assert.equal(w.find((g) => g.taxon === 'Pteronymia').species[0].oor, true)
    assert.equal(west.species_all.find((c) => c[0] === 'Godyris zavaleta')[2], 1)
    // default topK is unchanged for other callers
    assert.equal(mod.rankLeaves(leaves, checklist).species.length, 8)
  } finally { await vite.close() }
})

test('taxon lookup and percent formatting', () => {
  const pred = { genus: [['Pteronymia', 0.52, 0], ['Dircenna', 0.07, 0]],
    species: [['Pteronymia ozia', 0.4, 0, [['Pteronymia ozia tanampaya', 0.36, 1]]]], species_all: [['Pteronymia ozia', 0.4, 0], ['Oleria onega', 0.002, 0]] }
  assert.deepEqual(taxonInfo(pred, 'Pteronymia ozia tanampaya'), { taxon: 'Pteronymia ozia tanampaya', prob: 0.36, oor: true, rank: 'subspecies' })
  assert.equal(taxonInfo(pred, 'Oleria onega').prob, 0.002)
  assert.deepEqual(taxonInfo(pred, 'Dircenna'), { taxon: 'Dircenna', prob: 0.07, oor: false, rank: 'genus' })
  assert.equal(taxonInfo(pred, 'Nope nope'), null)
  assert.equal(fmtPct(0.002), '<1%')
  assert.equal(fmtPct(0), '0%')
  assert.equal(fmtPct(0.364), '36%')
})

test('low-confidence banner shows below 50% and leaves the location advice to the location chips', () => {
  assert.equal(LOW_CONFIDENCE, 0.5)
  const at = (p) => ({ species: [['Godyris zavaleta', p, 0, []]] })
  assert.equal(lowConfidenceMessage(at(0.34), false), 'Uncertain: the top guess is only 34%. Compare the candidates below.')
  assert.equal(lowConfidenceMessage(at(0.34), true), 'Uncertain: the top guess is only 34%. Compare the candidates below.')
  assert.doesNotMatch(lowConfidenceMessage(at(0.34), false), /where the photo was taken/)
  assert.match(lowConfidenceMessage(at(0.499), true), /only 50%/)
  assert.equal(lowConfidenceMessage(at(0.5), false), '')
  assert.equal(lowConfidenceMessage(at(0.91), false), '')
  assert.equal(lowConfidenceMessage(null, false), '')
  assert.doesNotMatch(lowConfidenceMessage(at(0.2), false), /—/)
})

test('results view wiring: tabs, table, banner, reference tabs and no licence text', () => {
  const tab = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor
  assert.match(tab.template.content, /role="tablist" aria-label="Your photos"/)
  assert.match(tab.scriptSetup.content, /topK: TOP_SPECIES/)
  assert.doesNotMatch(tab.template.content, /PredictionPanel|AIReferenceGallery/)
  assert.match(tab.template.content, /Predictions<\/div>/)
  assert.match(tab.template.content, /v-if="lowConfidence" class="low-conf" role="status"/)
  assert.match(tab.template.content, /@select="\(t\) => selectTaxon\(active, t\)"/)
  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  assert.match(panel.scriptSetup.content, /const tab = ref\('field'\)/)   // Field photos is the default tab
  assert.match(panel.template.content, /Field photos \(/)
  assert.match(panel.template.content, /Museum \(/)
  assert.match(panel.template.content, /View on iNaturalist ↗/)
  for (const src of [panel.template.content, readFileSync('src/utils/inatPhotos.js', 'utf8'), readFileSync('src/utils/aiReference.js', 'utf8')]) {
    assert.doesNotMatch(src, /licen[cs]e|CC BY/i)
  }
  for (const f of ['src/components/AIIdTab.vue', 'src/components/AILocationChips.vue', 'src/components/TaxonTree.vue', 'src/components/AIReferencePanel.vue']) {
    // results UI only (the About copy is maintained separately)
    const t = parse(readFileSync(f, 'utf8')).descriptor.template.content.split('<!-- About (simplified) -->')[0]
    assert.doesNotMatch(t, /—/, `${f} uses an em dash`)
  }
})

test('the side-by-side comparison is inline: no Compare button, mini-bar or bottom sheet', () => {
  const tab = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor
  const tpl = tab.template.content
  const js = tab.scriptSetup.content
  const css = tab.styles.map((s) => s.content).join('\n')
  // the old phone flow is gone
  assert.doesNotMatch(tpl, /mini-bar|sheet-backdrop|role="dialog"|>Compare</)
  assert.doesNotMatch(js, /sheetOpen|openSheet|closeSheet/)
  assert.doesNotMatch(css, /\.mini-bar|\.sheet\b/)
  // one reference panel, in compare mode, with the user's photo beside it at every width
  assert.equal((tpl.match(/<AIReferencePanel /g) || []).length, 1)
  assert.match(tpl, /<AIReferencePanel :user="userPhoto" :compared="compared"/)
  assert.doesNotMatch(tpl, /v-if="!isMobile" class="area-ref"/)
  // a candidate tap swaps the photo in place and scrolls the pair back into view when it has scrolled away
  assert.match(js, /function revealCompare\(\)/)
  assert.match(js, /scrollIntoView\(\{ behavior: reduce \? 'auto' : 'smooth', block: 'start' \}\)/)
  assert.match(js, /function selectTop\(r\) \{[\s\S]*?revealCompare\(\)/)
  assert.match(js, /function selectTaxon\(r, taxon\) \{[\s\S]*?revealCompare\(\)\n\}/)
  // phones: top match, the pair, predictions, guide, where taken; computers keep a left column
  assert.match(css, /grid-template-areas: "top" "cmp" "preds" "guide" "where"/)
  assert.match(css, /grid-template-areas: "top top" "cmp cmp" "preds where"; \}/)
  assert.match(css, /\.res-grid\.has-guide \{ grid-template-areas: "top top" "cmp cmp" "preds preds" "guide guide" "where where"; \}/)
  assert.match(css, /grid-template-areas: "top cmp" "preds cmp" "where cmp" "guide guide"/)
  assert.match(tpl, /data-testid="top-match"/)

  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  const ptpl = panel.template.content
  for (const id of ['inline-compare', 'compare-user', 'compare-ref', 'compare-ref-taxon', 'zoom-user-photo', 'zoom-ref-photo']) {
    assert.match(ptpl, new RegExp(`data-testid="${id}"`), id)
  }
  // both photos open the shared lightbox, your photo first
  assert.match(panel.scriptSetup.content, /usePhotoLightbox/)
  assert.match(panel.scriptSetup.content, /openLightbox\(\{ photos: \[\{ src: props\.user\.src/)
  // two matching frames side by side
  const pcss = panel.styles.map((s) => s.content).join('\n')
  assert.match(pcss, /\.cmp-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/)
  assert.match(pcss, /aspect-ratio: 1 \/ 1/)
  // readable scrims and 44 px photo buttons
  assert.match(pcss, /rgba\(15, 23, 42, 0\.72\)/)
  assert.match(pcss, /\.ov-btn \{[^}]*width: 44px; height: 44px/)
  // the Collection drawer keeps the classic panel
  const drawer = readFileSync('src/components/TaxonDrawer.vue', 'utf8')
  assert.match(drawer, /<AIReferencePanel ref="refPanel" :compact="isMobile"/)
  assert.doesNotMatch(drawer, /:user=/)
})

test('a failed reference photo never strands the comparison on a blank frame', () => {
  const set = (state, photos) => ({ state, photos })
  const three = [{ url: 'a' }, { url: 'b' }, { url: 'c', thumb: 'c-t' }]
  // the last of three fails while it is shown: two remain, the index steps back to the previous photo
  const left = visiblePhotos(three, new Set(['c-t']))
  assert.deepEqual(left.map((p) => p.url), ['a', 'b'])
  assert.equal(clampIndex(2, left.length), 1)
  assert.equal(clampIndex(1, left.length), 1)
  assert.equal(clampIndex(5, 0), 0)
  assert.equal(refTileState(set('ready', three), left.length), 'photo')
  // the only photo fails: the set is still "ready" but the frame says so instead of staying blank
  const none = visiblePhotos([{ url: 'a' }], new Set(['a']))
  assert.equal(none.length, 0)
  assert.equal(refTileState(set('ready', [{ url: 'a' }]), none.length), 'empty')
  assert.equal(refTileState(set('empty', []), 0), 'empty')
  assert.equal(refTileState(set('error', []), 0), 'error')
  assert.equal(refTileState(set('loading', []), 0), 'loading')
  // the switch labels: no "(…)" while loading, the number once loaded
  assert.equal(sourceLabel('Museum', set('loading', []), 0), 'Museum')
  assert.equal(sourceLabel('Museum', set('ready', three), 2), 'Museum (2)')
  assert.equal(sourceLabel('Field photos', set('empty', []), 0), 'Field photos (0)')

  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  const js = panel.scriptSetup.content
  const cmpTpl = panel.template.content.split('<section v-else class="ref-panel"')[0]
  assert.match(js, /const current = computed\(\(\) => photos\.value\[clampIndex\(index\.value, photos\.value\.length\)\] \|\| null\)/)
  assert.match(js, /watch\(\(\) => photos\.value\.length, \(n\) => \{ index\.value = clampIndex\(index\.value, n\) \}\)/)
  assert.match(js, /const refState = computed\(\(\) => refTileState\(setOf\(tab\.value\), photos\.value\.length\)\)/)
  // the unavailable state: a message, the other source when it has photos, iNaturalist for field photos
  assert.match(cmpTpl, /v-else-if="refState !== 'photo'" class="cmp-empty" role="status" data-testid="ref-unavailable"/)
  assert.match(cmpTpl, /No field photos available\./)
  assert.match(cmpTpl, /No museum photos available\./)
  assert.match(cmpTpl, /v-if="altCount"[^>]*data-testid="ref-switch-alt" @click="tab = altTab"/)
  assert.match(cmpTpl, /v-if="tab === 'field' && taxon" :href="inatSearchUrl\(taxon\)"/)
  assert.match(cmpTpl, /\{\{ srcLabel\('field'\) \}\}/)
  assert.match(cmpTpl, /\{\{ srcLabel\('museum'\) \}\}/)
})

test('crop geometry: a clear margin, close-ups stay whole, the same layout with and without object-view-box', () => {
  assert.ok(CROP_MARGIN <= 0.8 && MIN_GAIN >= 1.4)
  const frame = { w: 300, h: 300 }
  const nat = { w: 1600, h: 1200 }
  // small wings in a wide shot: zoomed, the box fills at most 78% of the frame
  const small = [0.4, 0.4, 0.55, 0.55]
  const v = cropView(small, nat, frame, 'contain')
  assert.ok(v)
  const boxPx = (small[2] - small[0]) * nat.w / v.k
  assert.ok(Math.abs(boxPx - 300 * CROP_MARGIN) < 1e-6, `box spans ${boxPx}px of 300`)
  assert.ok(v.x >= 0 && v.y >= 0 && v.x + v.vw <= nat.w && v.y + v.vh <= nat.h)
  // a close-up (the wings already fill most of the photo): the whole photo, nothing to zoom
  const close = [0.15, 0.1, 0.8, 0.85]
  assert.equal(cropView(close, nat, frame, 'contain'), null)
  const whole = cropLayout({ box: close, nat, frame, fit: 'contain', hasViewBox: false })
  assert.equal(whole.zoomable, false)
  assert.equal(whole.imgClass, 'fit-contain')
  assert.deepEqual(whole.rect, { left: 0, top: 37.5, width: 300, height: 225 })
  // just under the 1.4x gain: still whole; clearly above it: zoomed
  const gainOf = (b) => { const c = cropView(b, nat, frame, 'contain'); return c ? (1 / c.k) / (300 / 1600) : 0 }
  assert.ok(gainOf(small) >= MIN_GAIN)
  // "Zoom to wings" off: the whole photo, but the button still knows zooming would help
  const off = cropLayout({ box: small, nat, frame, fit: 'contain', zoomed: false, hasViewBox: true })
  assert.equal(off.view, null)
  assert.equal(off.zoomable, true)
  // Chromium (object-view-box) and Firefox / Safari (an enlarged img in the clipped frame) show the same view
  const vb = cropLayout({ box: small, nat, frame, fit: 'contain', hasViewBox: true })
  const fb = cropLayout({ box: small, nat, frame, fit: 'contain', hasViewBox: false })
  assert.equal(vb.imgClass, 'fit-cover')
  assert.match(vb.imgStyle.objectViewBox, /^inset\([\d.]+% [\d.]+% [\d.]+% [\d.]+%\)$/)
  assert.equal(fb.imgClass, 'boxed')
  assert.deepEqual(vb.rect, fb.rect)
  const r = fb.rect
  assert.equal(fb.imgStyle.maxWidth, 'none')
  assert.equal(fb.imgStyle.width, `${Number(r.width.toFixed(2))}px`)
  assert.equal(fb.imgStyle.left, `${Number(r.left.toFixed(2))}px`)
  assert.ok(r.left <= 0 && r.top <= 0 && r.left + r.width >= 300 && r.top + r.height >= 300, 'the enlarged photo covers the frame')
  // the inset percentages describe the same view rectangle
  const [t, rt, b, l] = vb.imgStyle.objectViewBox.match(/[\d.]+/g).map(Number)
  assert.ok(Math.abs(l / 100 * nat.w - v.x) < 0.1 && Math.abs(t / 100 * nat.h - v.y) < 0.1)
  assert.ok(Math.abs((100 - l - rt) / 100 * nat.w - v.vw) < 0.1 && Math.abs((100 - t - b) / 100 * nat.h - v.vh) < 0.1)
  // the wing box drawn on the photo lands centred in the frame with the margin
  const m = boxInFrame(small, r)
  assert.ok(Math.abs(m.left + m.width / 2 - 150) < 1 && Math.abs(m.width - 300 * CROP_MARGIN) < 1e-6)
  // no size yet (image not loaded): no crop, no rect
  assert.equal(cropLayout({ box: small, nat: { w: 0, h: 0 }, frame, fit: 'contain' }).rect, null)
})

test('inline compare round 2: focus order, sticky pair, numbered wings, source switch, framing', () => {
  const tab = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor
  const tpl = tab.template.content
  const js = tab.scriptSetup.content
  const css = tab.styles.map((s) => s.content).join('\n')
  // page order = phone order = keyboard order
  const at = (c) => tpl.indexOf(`class="${c}"`)
  const order = ['area-top', 'area-cmp', 'area-preds', 'area-guide', 'area-where'].map(at)
  assert.ok(order.every((i) => i > 0), 'all areas present')
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'top, pair, predictions, guide, where taken')
  assert.doesNotMatch(tpl, /col-left/)
  // computers: the pair's cell spans the three left rows, so the sticky pair has room to travel
  assert.match(css, /grid-template-areas: "top cmp" "preds cmp" "where cmp"; grid-template-rows: auto auto minmax\(0, 1fr\)/)
  assert.match(css, /\.cmp-sticky \{ position: sticky; top: 70px; \}/)
  // the whole photo shows when the model reads the whole photo; numbered outlines for several wings
  assert.match(js, /const box = has && r\.usedIndex !== -1 \?/)
  assert.match(js, /const marks = r\.boxes\?\.length > 1 \? r\.boxes\.map/)
  // one detected crop: a plain outline (no number), green while the model reads it
  assert.match(js, /: has \? \[\{ box: r\.unionBox \|\| r\.boxes\[0\]\.box, active: r\.usedIndex !== -1, badge: false \}\] : \[\]/)
  assert.match(tpl, /@mask="\(i\) => selectMask\(active, i\)"/)
  // the model-crop controls say what they do, distinct from the view-only "Zoom to wings"
  assert.match(tpl, />Identify whole photo</)
  assert.match(tpl, />Identify wings only</)
  // one detected crop: a status, then the switch, so a whole-looking close-up still reads as detected
  const one = tpl.slice(tpl.indexOf('data-testid="mask-single"'), tpl.indexOf('class="mask-note"'))
  assert.match(one, /v-if="active\.usedIndex !== -1" class="mask-state on">[\s\S]*?Wings detected<\/span>/)
  assert.match(one, /v-else class="mask-state">Whole photo<\/span>/)
  assert.ok(one.indexOf('Wings detected') < one.indexOf('>Identify whole photo<'), 'status before the switch')
  // the status and the switch are one button, so the touch target is exactly what shows
  assert.match(tpl, /<button v-else-if="active\.boxes\.length" type="button" class="mask-one" data-testid="mask-single"/)
  assert.match(css, /@media \(pointer: coarse\) \{[\s\S]*?\.mask-one \{ min-height: 44px; \}/)
  assert.doesNotMatch(css, /\.mask-one \.mask-btn::after/)
  assert.match(tpl, /class="mask-note">No wings detected, using the centre of the photo\./)
  assert.match(tpl, /Identify from:/)
  assert.match(tpl, />Whole photo</)
  assert.doesNotMatch(tpl, /Use full image|Use all wings/)

  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  const cmpTpl = panel.template.content.split('<section v-else class="ref-panel"')[0]
  const classic = panel.template.content.split('<section v-else class="ref-panel"')[1]
  // a plain pressed-button group, not tabs without a panel; arrow keys only on the photo and its strip
  assert.match(cmpTpl, /class="cmp-seg" role="group" aria-label="Reference photo source"/)
  assert.doesNotMatch(cmpTpl, /role="tab"|role="tablist"/)
  assert.match(cmpTpl, /:aria-pressed="tab === 'field'"/)
  assert.doesNotMatch(cmpTpl, /data-testid="inline-compare" @keydown/)
  assert.match(cmpTpl, /class="cmp-tile ref" @keydown="onKey"/)
  assert.match(classic, /role="tablist"/)        // the Collection drawer keeps its tabs
  assert.match(classic, /@keydown="onKey"/)
  assert.match(panel.scriptSetup.content, /const move = \(d\) => \(props\.user \? stepWrap\(d\) : step\(d\)\)/)
  // your photo: keyed by its source, numbered wing outlines, "Zoom to wings" only when it changes the view
  assert.match(cmpTpl, /<CropImg :key="user\.src"/)
  assert.match(cmpTpl, /:marks="user\.marks \|\| \[\]"/)
  assert.match(cmpTpl, /class="cmp-tile user" :class="\{ marked: user\.marks\?\.length > 0 \}"/)
  assert.match(cmpTpl, /v-if="user\.box && userZoomable"[^>]*data-testid="zoom-to-wings"|v-if="user\.box && userZoomable"[\s\S]*?data-testid="zoom-to-wings"/)
  // museum photos keep their own wing-crop button
  assert.match(cmpTpl, /v-if="heroBox && refZoomable"[\s\S]*?data-testid="toggle-ref-frame" @click="refFramed = !refFramed"/)
  // the credit link has its own line and a text arrow (no emoji box)
  assert.match(cmpTpl, /'View on iNaturalist' : 'View record' \}\} ↗&#xFE0E;/)
  const pcss = panel.styles.map((s) => s.content).join('\n')
  // light frame in light mode, the deep frame in dark mode (via theme CSS variables, avoiding Vue scoped :global() traps)
  const themeCss = readFileSync('src/style.css', 'utf8')
  assert.match(pcss, /\.cmp-tile \{[^}]*background: var\(--wg-cmp-tile-bg, var\(--wg-card-2\)\)/)
  assert.doesNotMatch(pcss, /:global\(/)
  assert.match(themeCss, /--wg-cmp-tile-bg:\s*var\(--wg-card-2\);/)
  assert.match(themeCss, /--wg-cmp-tile-bg:\s*#0f172a;/)
  assert.match(pcss, /@media \(min-width: 768px\) \{[^}]*\}\s*\.cmp \.strip \{ display: flex; \}/)
  assert.match(pcss, /\.cmp-meta \{ grid-column: 2; grid-row: 4;/)
  assert.match(pcss, /@media \(max-width: 480px\) \{\s*\.ov-prev \.dot, \.ov-next \.dot \{ width: 28px; height: 28px; \}/)
  // CropImg draws the numbered outlines aligned to the rendered photo
  const crop = parse(readFileSync('src/components/CropImg.vue', 'utf8')).descriptor
  assert.match(crop.scriptSetup.content, /from '\.\.\/utils\/cropGeometry\.js'/)
  assert.match(crop.template.content, /data-testid="wing-mark"/)
  assert.match(crop.template.content, /@click\.stop="emit\('mark', i\)"/)
  // narrowest phones: species names before the bar
  assert.match(readFileSync('src/components/TaxonTree.vue', 'utf8'), /@media \(max-width: 400px\) \{ \.tt-bar \{ flex: 0 0 22px; \} \}/)
})

test('inline compare round 3: wing numbers in frame, badge contrast, photo loading, reading order', () => {
  // two wings side by side in a 1000 x 500 photo, 160 x 160 frame
  const marks = [{ box: [0.05, 0.3, 0.3, 0.7], label: '1' }, { box: [0.6, 0.3, 0.9, 0.7], label: '2', active: true }]
  const nat = { w: 1000, h: 500 }, frame = { w: 160, h: 160 }
  // zoomed onto wings 2: wings 1 is outside the frame, so no stray number 1
  const zoomed = cropLayout({ box: marks[1].box, nat, frame, fit: 'contain', zoomed: true })
  assert.ok(zoomed.view, 'zooming onto wings 2 crops the photo')
  const z = placeMarks(marks, zoomed.rect, frame)
  assert.equal(z.length, 2)
  assert.equal(z[0], null, 'off-frame wings are not drawn')
  assert.equal(z[1].label, '2')
  assert.equal(z[1].tap, true, 'a lone number keeps its 44 px target')
  // the whole photo: both drawn; numbers closer than 44 px become labels, farther ones stay buttons
  const whole = cropLayout({ box: null, nat, frame, fit: 'contain' })
  const w = placeMarks(marks, whole.rect, frame)
  assert.ok(w[0] && w[1])
  const sq = Math.abs(w[0].badgeAt.x - w[1].badgeAt.x) >= TAP || Math.abs(w[0].badgeAt.y - w[1].badgeAt.y) >= TAP
  assert.equal(w[0].tap && w[1].tap, sq && w[0].tap)
  const close = placeMarks([{ box: [0.1, 0.3, 0.2, 0.6] }, { box: [0.15, 0.32, 0.3, 0.6] }], whole.rect, frame)
  assert.deepEqual(close.map((m) => m.tap), [false, false], 'overlapping targets become plain labels')
  const wide = placeMarks(marks, whole.rect, { w: 600, h: 300 })
  assert.equal(placeMarks(marks, null, frame).length, 0)
  // a single detected crop: drawn as an outline with no number, even when it fills the photo
  const single = placeMarks([{ box: [0.02, 0.03, 0.97, 0.98], active: true, badge: false }], whole.rect, frame)
  assert.equal(single.length, 1)
  assert.ok(single[0].rect.width > 0 && single[0].rect.height > 0, 'outline drawn')
  assert.equal(single[0].badgeAt, null, 'no number on a single crop')
  assert.equal(single[0].tap, false)
  assert.ok(wide.filter(Boolean).length === 2)

  const crop = parse(readFileSync('src/components/CropImg.vue', 'utf8')).descriptor
  const ccss = crop.styles.map((s) => s.content).join('\n')
  // white digit on the active number: #15803d (5.02:1); the outline keeps the brighter green
  assert.match(ccss, /\.crop-mark-n\.on \{ background: #15803d;/)
  assert.match(ccss, /\.crop-mark\.on \{ border: 2px solid #16a34a;/)
  assert.match(ccss, /\.crop-mark-n\.label \{ pointer-events: none;/)
  assert.match(crop.template.content, /v-if="m && m\.badgeAt && m\.tap"[\s\S]*?data-testid="wing-mark"/)
  assert.match(crop.template.content, /data-testid="wing-mark-label"/)

  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  const cmpTpl = panel.template.content.split('<section v-else class="ref-panel"')[0]
  const js = panel.scriptSetup.content
  const pcss = panel.styles.map((s) => s.content).join('\n')
  // a captioned loading state until the reference image loads
  assert.match(js, /watch\(\(\) => current\.value\?\.url, \(\) => \{ heroLoaded\.value = false \}\)/)
  assert.match(cmpTpl, /@load="heroLoaded = true" @error="onHeroError"/)
  assert.match(cmpTpl, /v-if="!heroLoaded" class="cmp-loading" role="status" data-testid="ref-img-loading"[\s\S]*?Loading photo…/)
  // reading order: caption, then the source switch and guides, then the thumbnails
  const meta = cmpTpl.indexOf('class="cmp-meta"'), strip = cmpTpl.indexOf('class="strip cmp-strip"')
  assert.ok(meta > 0 && strip > meta, '.cmp-meta comes before the strip')
  assert.ok(cmpTpl.indexOf('class="cmp-cap"', cmpTpl.indexOf('data-testid="compare-ref"')) < meta)
  assert.match(pcss, /\.cmp-strip \{ grid-column: 2; grid-row: 5;/)
  // reduced motion really stops the hover zoom; the empty-state link uses the chip text colour
  assert.match(pcss, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.cmp-tile:not\(\.marked\):hover :deep\(\.crop-img > img\), \.cmp-tile:hover :deep\(\.crop-img > img\) \{ transform: none; \}/)
  assert.match(pcss, /\.cmp-empty \.cmp-link \{[^}]*color: var\(--wg-cmp-empty-link, var\(--wg-chip-text\)\);/)
  // closing the lightbox refocuses the opener only while it is still on the page
  assert.match(readFileSync('src/composables/usePhotoLightbox.js', 'utf8'), /if \(el\?\.isConnected\) el\.focus/)
})

test('wing numbers: 44 px square targets stay inside the frame and apart; labels never stack', () => {
  const rect = { left: 0, top: 0, width: 160, height: 160 }, frame = { w: 160, h: 160 }
  const centre = (m) => ({ x: m.badgeAt.x + 11, y: m.badgeAt.y + 11 })
  // edge: the 44 px target would run past the left edge, so a plain label
  const [edge] = placeMarks([{ box: [0, 0.30, 0.25, 0.55] }], rect, frame)
  assert.ok(edge.badgeAt)
  assert.equal(edge.tap, false, 'a clipped 44 px target becomes a label')
  // diagonal: centres 45 px apart but the 44 px squares overlap by 12 px on each axis
  const diag = placeMarks([{ box: [0.125, 0.125, 0.25, 0.25] }, { box: [0.325, 0.325, 0.475, 0.475] }], rect, frame)
  const [p, q] = diag.map(centre)
  assert.ok(Math.abs(p.x - q.x) < TAP && Math.abs(p.y - q.y) < TAP)
  assert.deepEqual(diag.map((m) => m.tap), [false, false], 'overlapping square targets both become labels')
  // coincident corners: the second number steps aside instead of covering the first
  const co = placeMarks([{ box: [0, 0, 0.30, 0.30] }, { box: [0, 0, 0.50, 0.50] }], rect, frame)
  assert.ok(co[0].badgeAt && co[1].badgeAt)
  assert.ok(Math.abs(co[0].badgeAt.x - co[1].badgeAt.x) >= 22 || Math.abs(co[0].badgeAt.y - co[1].badgeAt.y) >= 22, 'labels do not stack')
  for (const m of co) assert.ok(m.badgeAt.x >= 3 && m.badgeAt.x <= 160 - 25 && m.badgeAt.y >= 3 && m.badgeAt.y <= 160 - 25)
  // a lone number well inside the frame keeps its 44 px target
  assert.equal(placeMarks([{ box: [0.3, 0.3, 0.6, 0.6] }], rect, frame)[0].tap, true)
  // every 44 px tap target in these fixtures lies inside the frame and apart from the others
  for (const set of [[edge], diag, co]) {
    const taps = set.filter((m) => m.tap).map(centre)
    for (const c of taps) assert.ok(c.x >= 22 && c.y >= 22 && c.x <= 138 && c.y <= 138)
    for (let i = 0; i < taps.length; i++) for (let j = i + 1; j < taps.length; j++) {
      assert.ok(Math.abs(taps[i].x - taps[j].x) >= TAP || Math.abs(taps[i].y - taps[j].y) >= TAP)
    }
  }

  // reference loading pill: bottom centre, the full-size button waits for the photo
  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  const pcss = panel.styles.map((s) => s.content).join('\n')
  assert.match(pcss, /\.cmp-loading \{[^}]*left: 50%; top: auto; bottom: 12px; transform: translateX\(-50%\);[^}]*white-space: nowrap;/)
  assert.match(panel.template.content, /<button v-if="heroLoaded" type="button" class="ov-btn ov-zoom"[^>]*\s+data-testid="zoom-ref-photo"/)
})
