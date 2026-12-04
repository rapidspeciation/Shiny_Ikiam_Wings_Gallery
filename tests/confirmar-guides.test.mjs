// Visual comparison guides for look-alike butterflies: the router against the real
// manifest (public/confirmar/), the card files on disk, regional West/East switching,
// a compared species, Ecuador regions and coordinates, non-Ecuador hiding, notes for
// pairs photos cannot separate, asset URLs, the manifest loader and the wiring.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { parse } from '@vue/compiler-sfc'
import {
  resolveConfirmarVisualCard, resolveRegionalRoute, confirmarContextForLoc, resolveAssetUrl, honestNoteForStatus,
  normSubspecies, ecuadorSideFromGps, ecuadorSideLeanFromGps, loadConfirmarManifest, resetConfirmarManifestCache,
  CONFIRMAR_MANIFEST_PATH, SSP_MIN, SSP_SHARE,
} from '../src/utils/confirmarVisualRouter.js'

const manifest = JSON.parse(readFileSync('public/confirmar/confirmar_visual_manifest.json', 'utf8'))
const BASE = '/Shiny_Ikiam_Wings_Gallery/'
const resolve = (topPredictions, extra = {}) =>
  resolveConfirmarVisualCard(manifest, { topPredictions, locale: 'en', baseUrl: BASE, ...extra })
const P = (name, p, subspecies = []) => ({ name, p, subspecies })

test('the manifest has 101 pairs, 73 with a guide, and all 74 English plates are on disk', () => {
  assert.equal(manifest.schema, 'confirmar-visual-cards/1')
  assert.equal(Object.keys(manifest.pairs).length, 101)
  const active = Object.values(manifest.pairs).filter((p) => p.routes.some((r) => r.status === 'active'))
  assert.equal(active.length, 73)
  const cards = Object.values(manifest.pairs).flatMap((p) => p.routes.filter((r) => r.status === 'active'))
  assert.equal(cards.length, 74)
  for (const route of cards) {
    const asset = route.assets.en
    const url = resolveAssetUrl(asset, '')
    const file = `public/${url.split('?')[0]}`
    assert.ok(existsSync(file), `${route.card_id}: ${file}`)
    const bytes = readFileSync(file)
    assert.equal(bytes.length, asset.bytes, `${route.card_id} size`)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256, `${route.card_id} sha256`)
  }
  assert.equal(SSP_MIN, 0.005)
  assert.equal(SSP_SHARE, 0.2)
})

test('asset URLs drop the database folder and carry a content hash under the base path', () => {
  const asset = manifest.pairs.p01.routes[0].assets.en
  assert.equal(resolveAssetUrl(asset, BASE), `${BASE}confirmar/cards/en/p01_west.webp?v=${asset.sha256.slice(0, 10)}`)
  assert.equal(resolveAssetUrl(asset, '/'), `/confirmar/cards/en/p01_west.webp?v=${asset.sha256.slice(0, 10)}`)
  assert.equal(resolveAssetUrl({ path: 'identificar/confirmar/x.webp' }, '/g'), '/g/confirmar/x.webp')
  assert.equal(CONFIRMAR_MANIFEST_PATH, 'confirmar/confirmar_visual_manifest.json')
})

test('Heliconius erato vs melpomene: West by default with a region switch, East on the east side', () => {
  const preds = [P('Heliconius erato', 0.6), P('Heliconius melpomene', 0.3)]
  const unknown = resolve(preds)
  assert.equal(unknown.displayKind, 'card')
  assert.equal(unknown.pairId, 'p01')
  assert.equal(unknown.cardId, 'p01_west')
  assert.equal(unknown.regionFallback, true)
  assert.equal(unknown.guideSide, 'West')
  assert.equal(unknown.canSwitchRegion, true)
  assert.deepEqual(unknown.alternateCards.map((a) => a.cardId), ['p01_west', 'p01_east_napo'])
  assert.match(unknown.imageUrl, /^\/Shiny_Ikiam_Wings_Gallery\/confirmar\/cards\/en\/p01_west\.webp\?v=/)
  assert.equal(unknown.imageWidth, 1400)
  // the person switches region by hand
  const picked = resolve(preds, { preferredCardId: 'p01_east_napo' })
  assert.equal(picked.cardId, 'p01_east_napo')
  assert.equal(picked.regionFallback, false)
  assert.equal(picked.canSwitchRegion, true)
  // a known side picks the card and offers no switch
  const east = resolve(preds, { sideAndes: 'East' })
  assert.equal(east.cardId, 'p01_east_napo')
  assert.equal(east.canSwitchRegion, false)
  assert.equal(resolve(preds, { sideAndes: 'West' }).cardId, 'p01_west')
  // a confident subspecies picks its region; a side against it shows nothing
  const lativitta = [P('Heliconius erato', 0.6, [P('Heliconius erato lativitta', 0.5)]), P('Heliconius melpomene', 0.3)]
  assert.equal(resolve(lativitta).cardId, 'p01_east_napo')
  assert.equal(resolve(lativitta, { sideAndes: 'West' }).displayKind, 'hidden')
})

test('a candidate the person picks gets its own guide with the top species', () => {
  const preds = [P('Mechanitis messenoides', 0.5), P('Melinaea mothone', 0.2), P('Mechanitis mazaeus', 0.1)]
  const def = resolve(preds)
  assert.equal(def.pairId, 'p02')
  assert.equal(def.source, 'runner_up')
  const compared = resolve(preds, { comparedSpecies: 'Mechanitis mazaeus' })
  assert.equal(compared.displayKind, 'card')
  assert.equal(compared.pairId, 'p05')
  assert.equal(compared.source, 'compared')
  // the top species itself is not a comparison
  assert.equal(resolve(preds, { comparedSpecies: 'Mechanitis messenoides' }).pairId, 'p02')
})

test('several guides for the top species become pills; the person can switch between them', () => {
  const preds = [P('Mechanitis polymnia', 0.6), P('Mechanitis mazaeus', 0.2), P('Mechanitis lysimnia', 0.1)]
  const m = resolve(preds, { sideAndes: 'East' })
  assert.equal(m.pairId, 'w3a_04')
  assert.ok(m.guideOptions.length > 2, `${m.guideOptions.length} guides`)
  assert.equal(m.guideOptions[0].label, 'Mechanitis mazaeus')
  const other = m.guideOptions[1].pairId
  assert.equal(resolve(preds, { sideAndes: 'East', preferredPairId: other }).pairId, other)
  // the west-only pair (Mechanitis menapis) is not offered on the east side
  assert.ok(!m.guideOptions.some((o) => o.pairId === 'p06'))
})

test('Ecuador regions, coordinates and other countries map to the guide context', () => {
  assert.deepEqual(confirmarContextForLoc(null), { hide: false, sideAndes: null, sideLean: null })
  assert.deepEqual(confirmarContextForLoc(null, 'East'), { hide: false, sideAndes: 'East', sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'country', iso: 'EC' }, 'West'), { hide: false, sideAndes: 'West', sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'country', iso: 'PE' }), { hide: true, sideAndes: null, sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'region', region: 'Costa' }), { hide: false, sideAndes: 'West', sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'region', region: 'Oriente' }, 'West'), { hide: false, sideAndes: 'East', sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'region', region: 'Sierra' }), { hide: false, sideAndes: null, sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'region', region: 'Sierra' }, 'East'), { hide: false, sideAndes: 'East', sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'region', region: 'Galapagos' }), { hide: true, sideAndes: null, sideLean: null })
  // Tena (east slope), Mindo (west slope), Quito (valley), Tandayapa (leans west), Lima (outside)
  assert.deepEqual(confirmarContextForLoc({ mode: 'coords', lat: -0.99, lon: -77.81 }), { hide: false, sideAndes: 'East', sideLean: null })
  assert.equal(confirmarContextForLoc({ mode: 'coords', lat: -0.05, lon: -78.78 }).sideAndes, 'West')
  assert.deepEqual(confirmarContextForLoc({ mode: 'coords', lat: -0.18, lon: -78.47 }), { hide: false, sideAndes: null, sideLean: null })
  assert.deepEqual(confirmarContextForLoc({ mode: 'coords', lat: 0, lon: -78.68 }), { hide: false, sideAndes: null, sideLean: 'West' })
  assert.deepEqual(confirmarContextForLoc({ mode: 'coords', lat: 0, lon: -78.68 }, 'East'), { hide: false, sideAndes: 'East', sideLean: null })
  assert.equal(confirmarContextForLoc({ mode: 'coords', lat: -12.05, lon: -77.04 }).hide, true)
  assert.equal(confirmarContextForLoc({ mode: 'coords', lat: 3.0, lon: -76.5 }).hide, true)
  assert.equal(ecuadorSideFromGps(-0.18, -78.47), null)
  assert.equal(ecuadorSideLeanFromGps(-0.99, -77.81), null)
})

test('regions steer the routing: Costa shows the West plate, a west lean hides an east-only guide', () => {
  const p01 = [P('Heliconius erato', 0.6), P('Heliconius melpomene', 0.3)]
  const ctx = (loc) => confirmarContextForLoc(loc)
  const costa = ctx({ mode: 'region', region: 'Costa' })
  assert.equal(resolve(p01, { sideAndes: costa.sideAndes, sideLean: costa.sideLean }).cardId, 'p01_west')
  const oriente = ctx({ mode: 'region', region: 'Oriente' })
  assert.equal(resolve(p01, { sideAndes: oriente.sideAndes }).cardId, 'p01_east_napo')
  // p02 has an east guide only: hidden on a point leaning west, shown with no location
  const p02 = [P('Mechanitis messenoides', 0.5), P('Melinaea mothone', 0.3)]
  const lean = ctx({ mode: 'coords', lat: 0, lon: -78.68 })
  assert.equal(resolve(p02, { sideAndes: lean.sideAndes, sideLean: lean.sideLean }).displayKind, 'hidden')
  assert.equal(resolve(p02).displayKind, 'card')
  assert.equal(resolve(p02, { sideAndes: 'West' }).displayKind, 'hidden')
})

test('pairs photos cannot separate, or without a checked guide, give a short note', () => {
  const inseparable = resolve([P('Catonephele acontius', 0.6), P('Catonephele orites', 0.3)])
  assert.equal(inseparable.displayKind, 'honest_note')
  assert.equal(inseparable.status, 'not_reliably_separable_in_photos')
  assert.equal(inseparable.honestNote, "These two look almost identical in field photos; a photo alone can't tell them apart.")
  const held = resolve([P('Opsiphanes cassiae', 0.6), P('Opsiphanes invirae', 0.3)])
  assert.equal(held.displayKind, 'honest_note')
  assert.equal(held.honestNote, 'No checked visual guide for this region yet.')
  for (const status of ['inseparable_in_photos', 'inseparable_or_unverified_refs']) {
    assert.match(honestNoteForStatus(status, 'en'), /almost identical/)
  }
  for (const status of ['unavailable_deferred_ring', 'held_sex_confounded_small_n', 'held_small_n_co_mimics', 'held_suspect_reference_labels']) {
    assert.equal(honestNoteForStatus(status, 'en'), 'No checked visual guide for this region yet.')
  }
  assert.equal(honestNoteForStatus('active', 'en'), null)
  assert.equal(honestNoteForStatus('conflicting_subspecies_inputs', 'en'), null)
  for (const s of Object.values(manifest.pairs).flatMap((p) => p.routes.map((r) => r.status))) {
    if (s !== 'active') assert.doesNotMatch(honestNoteForStatus(s === 'no_unlocked_museum_pair' ? 'unavailable_deferred_ring' : s, 'en'), /—|_/)
  }
  // a pair outside the manifest shows nothing
  assert.equal(resolve([P('Danaus plexippus', 0.9), P('Danaus gilippus', 0.05)]), null)
})

test('side-only pairs ignore subspecies, superseded pairs redirect, names normalise', () => {
  const adelpha = resolve([P('Adelpha irmina', 0.6, [P('Adelpha irmina tumida', 0.5)]), P('Adelpha saundersii', 0.3)], { sideAndes: 'East' })
  assert.equal(adelpha.displayKind, 'card')
  assert.equal(adelpha.cardId, 'w3b_01')
  const redirected = resolveRegionalRoute(manifest, { pairId: 'w3a_03', locale: 'en', baseUrl: BASE })
  assert.equal(redirected.pairId, 'w5_02')
  assert.equal(redirected.status, 'active')
  assert.equal(resolveRegionalRoute(manifest, { pairId: 'nope', locale: 'en' }).status, 'unknown_pair')
  assert.equal(normSubspecies('  Heliconius  erato ssp. cyrbia? '), 'heliconius erato cyrbia')
  assert.equal(normSubspecies('f. ithomiola'), 'ithomiola')
})

test('the manifest loads once under the base path and retries after a failure', async () => {
  const realFetch = globalThis.fetch
  const calls = []
  let fail = true
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    if (fail) return new Response('', { status: 503 })
    return new Response(JSON.stringify(manifest), { status: 200 })
  }
  try {
    resetConfirmarManifestCache()
    await assert.rejects(loadConfirmarManifest(BASE))
    fail = false
    const m = await loadConfirmarManifest(BASE)
    await loadConfirmarManifest(BASE)
    assert.equal(m.counts.active_cards, 74)
    assert.deepEqual(calls, [`${BASE}confirmar/confirmar_visual_manifest.json`, `${BASE}confirmar/confirmar_visual_manifest.json`])
  } finally {
    globalThis.fetch = realFetch
    resetConfirmarManifestCache()
  }
})

test('the AI Identifier shows the guide under the predictions on phones and in a wide area elsewhere', () => {
  const tab = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor
  const tpl = tab.template.content
  assert.equal((tpl.match(/<ConfirmarVisualCard /g) || []).length, 2)
  assert.match(tpl, /v-if="isMobile && activeConfirmarMatch" class="guide-inline"/)
  assert.match(tpl, /v-if="!isMobile && activeConfirmarMatch" ref="guideArea" class="area-guide"/)
  assert.match(tab.scriptSetup.content, /confirmarContextForLoc\(r\.loc \? toRaw\(r\.loc\) : null, r\.confirmarSide\)/)
  assert.match(tab.scriptSetup.content, /\.slice\(0, 5\)/)
  assert.match(tab.scriptSetup.content, /r\.confirmarSide = null; r\.confirmarPreferredCard = null; r\.confirmarPreferredPair = null/)
  const css = tab.styles.map((s) => s.content).join('\n')
  assert.match(css, /grid-template-areas: "cands photo ref" "cands guide guide"/)
  assert.match(css, /grid-template-areas: "photo ref" "guide guide" "cands cands"/)
  assert.match(css, /max-width: 860px/)
  const card = parse(readFileSync('src/components/ConfirmarVisualCard.vue', 'utf8')).descriptor
  assert.doesNotMatch(card.template.content + card.scriptSetup.content, /—/)
  assert.match(card.scriptSetup.content, /usePhotoLightbox/)
  assert.match(card.template.content, /Enlarge guide/)
  assert.match(card.styles[0].content, /@media \(pointer: coarse\)/)
  assert.match(card.styles[0].content, /prefers-reduced-motion/)
  assert.doesNotMatch(card.template.content, /class="[^"]*\b(rounded-lg|bg-surface|text-fg|px-3\.5|max-sm:)/)
})
