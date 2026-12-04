// Visual comparison guides for look-alike butterflies in the AI Identifier
// (JavaScript port of the ithomiini_database confirmarVisualRouter.ts).
//
// The manifest (public/confirmar/confirmar_visual_manifest.json) lists look-alike
// pairs, each with one or more checked comparison plates by region (side of the
// Andes in Ecuador). The router is deterministic:
//   - side_only pairs resolve by (pair, side of the Andes) only;
//   - subspecies_and_side pairs first match the predicted subspecies against the
//     route aliases (rejecting conflicts), then the side, then the pair's default
//     card when the side is unknown (the person can switch region by hand).
//   - With no side, a GPS point inside the ridge band but clearly on one side
//     (sideLean) hides a pair whose guides are all for the other side.
//   - superseded_pairs redirect an old pair id to its canonical entry.
// Pairs known to be inseparable in photos, or without a checked guide, give a short
// plain-language note instead of a plate. Pure functions except the lazy manifest fetch.

// The app's subspecies thresholds: a subspecies is "dominant" when it has at least
// SSP_MIN probability and at least SSP_SHARE of its species' probability.
export const SSP_MIN = 0.005
export const SSP_SHARE = 0.2

const norm = (value) => (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

const RANK_MARKERS = new Set(['f.', 'ssp.', 'subsp.'])

// A subspecies name as compared: norm, no rank marker (f., ssp., subsp.), no trailing "?".
export const normSubspecies = (value) =>
  norm(value)
    .split(' ')
    .filter((word) => !RANK_MARKERS.has(word))
    .join(' ')
    .replace(/(\s*\?)+$/, '')

function normalizeSide(side) {
  const s = norm(side)
  if (s === 'east' || s === 'este' || s === 'oriente') return 'East'
  if (s === 'west' || s === 'oeste' || s === 'occidente') return 'West'
  return null
}

function mapNonActiveStatus(raw) {
  if (raw === 'no_unlocked_museum_pair') return 'unavailable_deferred_ring'
  if (raw === 'active') return 'no_card_for_side'
  return raw
}

const DEFAULT_BASE = (() => {
  try { return import.meta.env?.BASE_URL || '/' } catch { return '/' }
})()

// Card URL under the gallery's base path, with a content-hash query so a changed
// plate is fetched again. The manifest paths start with "identificar/" (the
// database site's folder); the gallery serves the same files from "confirmar/".
export function resolveAssetUrl(asset, baseUrl = DEFAULT_BASE) {
  if (!asset?.path) return null
  const path = asset.path.replace(/^\/+/, '').replace(/^identificar\//, '')
  const base = baseUrl ? (baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`) : ''
  const v = asset.sha256 ? `?v=${asset.sha256.slice(0, 10)}` : ''
  return `${base}${path}${v}`
}

// Plain-language note for a pair with no plate (no internal keys or jargon).
export function honestNoteForStatus(status, locale = 'en') {
  if (status === 'inseparable_in_photos' || status === 'not_reliably_separable_in_photos' || status === 'inseparable_or_unverified_refs') {
    return locale === 'en'
      ? "These two look almost identical in field photos; a photo alone can't tell them apart."
      : 'Estas dos especies son casi idénticas en fotos de campo; una foto sola no basta para separarlas.'
  }
  if (
    status === 'unavailable_deferred_ring' ||
    status === 'held_sex_confounded_small_n' ||
    status === 'held_small_n_co_mimics' ||
    status === 'held_suspect_reference_labels'
  ) {
    return locale === 'en'
      ? 'No checked visual guide for this region yet.'
      : 'Aún no hay una guía visual revisada para esta región.'
  }
  return null
}

const HONEST_NOTE_STATUSES = new Set([
  'unavailable_deferred_ring',
  'inseparable_in_photos',
  'not_reliably_separable_in_photos',
  'inseparable_or_unverified_refs',
  'held_sex_confounded_small_n',
  'held_small_n_co_mimics',
  'held_suspect_reference_labels',
])

function buildAlternates(pair, locale) {
  return pair.routes
    .filter((r) => r.status === 'active' && typeof r.card_id === 'string' && r.card_id.length > 0)
    .map((r) => ({
      cardId: r.card_id,
      regionBadge: locale === 'en' ? r.region_en : r.region_es,
      regionDetail: (locale === 'en' ? r.region_detail_en : r.region_detail_es) ?? null,
      sideAndes: r.side_andes,
    }))
}

function buildActiveResolution(pair, route, locale, regionFallback, canSwitchRegion, baseUrl) {
  const asset = route.assets?.[locale]
  const regionBadge = locale === 'en' ? route.region_en : route.region_es
  const regionDetail = (locale === 'en' ? route.region_detail_en : route.region_detail_es) ?? null
  const viewBadge = (locale === 'en' ? route.view_badge_en : route.view_badge_es) ?? null
  const altText =
    locale === 'en'
      ? `Visual field guide comparing ${route.taxon_a} and ${route.taxon_b} (${regionBadge})`
      : `Guía visual de campo para comparar ${route.taxon_a} y ${route.taxon_b} (${regionBadge})`
  const alternateCards = buildAlternates(pair, locale)
  return {
    pairId: pair.pair_id,
    cardId: route.card_id,
    status: 'active',
    regionFallback,
    guideSide: route.side_andes.length === 1 ? route.side_andes[0] : null,
    canSwitchRegion: canSwitchRegion && alternateCards.length > 1,
    imageUrl: asset ? resolveAssetUrl(asset, baseUrl) : null,
    imageWidth: asset?.width ?? null,
    imageHeight: asset?.height ?? null,
    regionBadge,
    regionDetail,
    viewBadge,
    taxonA: route.taxon_a,
    taxonB: route.taxon_b,
    altText,
    honestNote: null,
    alternateCards,
  }
}

function buildNullResolution(pair, status, locale, route = null) {
  const regionBadge = route ? (locale === 'en' ? route.region_en : route.region_es) : null
  const regionDetail = route ? ((locale === 'en' ? route.region_detail_en : route.region_detail_es) ?? null) : null
  return {
    pairId: pair.pair_id,
    cardId: null,
    status,
    regionFallback: false,
    guideSide: null,
    canSwitchRegion: false,
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    regionBadge,
    regionDetail,
    viewBadge: null,
    taxonA: route?.taxon_a ?? pair.species_a,
    taxonB: route?.taxon_b ?? pair.species_b,
    altText: null,
    honestNote: honestNoteForStatus(status, locale),
    alternateCards: buildAlternates(pair, locale),
  }
}

// The infraspecific epithet of a full trinomial ("a b c" -> "c").
function infraspecificPart(taxonNorm) {
  const words = taxonNorm.split(' ')
  return words.length >= 3 ? words.slice(2).join(' ') : null
}

function aliasMatches(inputNorm, aliases) {
  if (!inputNorm) return false
  const infra = infraspecificPart(inputNorm)
  return aliases.some((a) => {
    const na = normSubspecies(a)
    return na === inputNorm || (infra !== null && na === infra)
  })
}

function isSideOnlyPair(pair) {
  return pair.routing_mode === 'side_only' || pair.wave === 'wave3b_non_ithomiini' || pair.wave === 'wave5_non_ithomiini'
}

function unknownPair(pairId) {
  return {
    pairId, cardId: null, status: 'unknown_pair', regionFallback: false, guideSide: null, canSwitchRegion: false,
    imageUrl: null, imageWidth: null, imageHeight: null, regionBadge: null, regionDetail: null, viewBadge: null,
    taxonA: '', taxonB: '', altText: null, honestNote: null, alternateCards: [],
  }
}

// Route resolution for a known pair id (following superseded_pairs redirects).
// input: { pairId, sideAndes?, sideLean?, subspeciesA?, subspeciesB?, locale, preferredCardId?, baseUrl? }
export function resolveRegionalRoute(manifest, input) {
  const canonicalPairId = manifest.pairs[input.pairId]
    ? input.pairId
    : (manifest.superseded_pairs?.[input.pairId] ?? input.pairId)
  const pair = manifest.pairs[canonicalPairId]
  if (!pair) return unknownPair(input.pairId)

  const locale = input.locale || 'en'
  const side = normalizeSide(input.sideAndes)
  const sspA = normSubspecies(input.subspeciesA)
  const sspB = normSubspecies(input.subspeciesB)

  // A pair classified as not reliably separable in photos: always the note.
  if (pair.routes.length === 1 && pair.routes[0].status === 'not_reliably_separable_in_photos') {
    return buildNullResolution(pair, 'not_reliably_separable_in_photos', locale, pair.routes[0])
  }

  // No side, and a point that leans to one: a pair whose guides are all for the other side shows none.
  const lean = side ? null : normalizeSide(input.sideLean)
  const guides = pair.routes.filter((r) => r.status === 'active')
  if (lean && guides.length > 0 && !guides.some((r) => r.side_andes.includes(lean))) {
    return buildNullResolution(pair, 'no_card_for_side', locale)
  }

  const routeRejectsSubspecies = (route) =>
    !isSideOnlyPair(pair) && (
      (Boolean(route.require_subspecies_a_match) && sspA.length > 0 && !aliasMatches(sspA, route.subspecies_a_aliases)) ||
      (Boolean(route.require_subspecies_b_match) && sspB.length > 0 && !aliasMatches(sspB, route.subspecies_b_aliases))
    )

  // Step 1: subspecies match (skipped for side-only pairs)
  const hasSspInput = !isSideOnlyPair(pair) && (sspA.length > 0 || sspB.length > 0)
  if (hasSspInput) {
    const eligibleRoutes = pair.routes.filter((r) => !routeRejectsSubspecies(r))
    const matchesA = sspA ? eligibleRoutes.filter((r) => aliasMatches(sspA, r.subspecies_a_aliases)) : []
    const matchesB = sspB ? eligibleRoutes.filter((r) => aliasMatches(sspB, r.subspecies_b_aliases)) : []

    if (matchesA.length > 0 && matchesB.length > 0) {
      const intersection = matchesA.filter((r) => matchesB.includes(r))
      if (intersection.length === 0) return buildNullResolution(pair, 'conflicting_subspecies_inputs', locale)
      const route = (side ? intersection.find((r) => r.side_andes.includes(side)) : null) ?? intersection[0]
      if (side && !route.side_andes.includes(side)) return buildNullResolution(pair, 'conflicting_side_and_subspecies', locale, route)
      if (route.status !== 'active') return buildNullResolution(pair, mapNonActiveStatus(route.status), locale, route)
      return buildActiveResolution(pair, route, locale, false, false, input.baseUrl)
    }

    const matched = matchesA.length > 0 ? matchesA : matchesB
    if (matched.length > 0) {
      const route = (side ? matched.find((r) => r.side_andes.includes(side)) : null) ?? matched[0]
      if (side && !route.side_andes.includes(side)) return buildNullResolution(pair, 'conflicting_side_and_subspecies', locale, route)
      if (route.status !== 'active') return buildNullResolution(pair, mapNonActiveStatus(route.status), locale, route)
      return buildActiveResolution(pair, route, locale, false, false, input.baseUrl)
    }

    // Neither subspecies matched: fail closed without a side, or when a strict subspecies
    // requirement rejected every route the side would default to.
    if (!side || pair.routes.some((r) => r.status === 'active' && r.side_default_for.includes(side) && routeRejectsSubspecies(r))) {
      return buildNullResolution(pair, 'unknown_subspecies', locale)
    }
  }

  // Step 2: side only
  if (side) {
    const activeForSide = pair.routes.filter((r) => r.status === 'active' && r.side_default_for.includes(side) && !routeRejectsSubspecies(r))
    if (activeForSide.length === 1) return buildActiveResolution(pair, activeForSide[0], locale, false, false, input.baseUrl)
    const nonActiveForSide = pair.routes.find((r) => r.status !== 'active' && r.side_andes.includes(side))
    if (nonActiveForSide) return buildNullResolution(pair, mapNonActiveStatus(nonActiveForSide.status), locale, nonActiveForSide)
    return buildNullResolution(pair, 'no_card_for_side', locale)
  }

  // Step 3: region unknown (only here may a manual region choice switch between cards)
  if (input.preferredCardId) {
    const chosen = pair.routes.find((r) => r.status === 'active' && r.card_id === input.preferredCardId)
    if (chosen) return buildActiveResolution(pair, chosen, locale, false, true, input.baseUrl)
  }
  if (pair.default_card_id) {
    const defRoute = pair.routes.find((r) => r.status === 'active' && r.card_id === pair.default_card_id)
    if (defRoute) return buildActiveResolution(pair, defRoute, locale, true, true, input.baseUrl)
  }
  const firstNonActive = pair.routes.find((r) => r.status !== 'active')
  if (firstNonActive) return buildNullResolution(pair, mapNonActiveStatus(firstNonActive.status), locale, firstNonActive)
  return buildNullResolution(pair, 'no_card_for_side', locale)
}

// Half the width of the corridor along the ridge line where a point gets no side (degrees of longitude).
const RIDGE_BAND_DEG = 0.35
// Inside that corridor, how far from the ridge line a point must be to lean to its side (about 22 km).
const RIDGE_CLEAR_DEG = 0.2

// The ridge line's longitude at a latitude; null outside continental Ecuador.
function ridgeLonAt(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat > 1.5 || lat < -5.1 || lon < -81.2 || lon > -75.0) return null
  // North of the equator the Andes curve more steeply NE toward Tulcán (0.81, -77.72)
  return lat > 0 ? -78.4 + 0.85 * lat : -78.4 + 0.24 * lat
}

// Conservative East/West of the Andes from GPS in continental Ecuador; null outside it
// or inside the inter-Andean corridor (Quito, Cuenca, Loja are never forced onto a slope).
export function ecuadorSideFromGps(lat, lon) {
  const ridgeLon = ridgeLonAt(lat, lon)
  if (ridgeLon === null) return null
  if (lon > ridgeLon + RIDGE_BAND_DEG) return 'East'
  if (lon < ridgeLon - RIDGE_BAND_DEG) return 'West'
  return null
}

// Inside the corridor: the side of the ridge line a point clearly lies on (west-slope cloud
// forest), null near the line. Only used to hide a guide made for the other side alone.
export function ecuadorSideLeanFromGps(lat, lon) {
  const ridgeLon = ridgeLonAt(lat, lon)
  if (ridgeLon === null || ecuadorSideFromGps(lat, lon)) return null
  if (lon >= ridgeLon + RIDGE_CLEAR_DEG) return 'East'
  if (lon <= ridgeLon - RIDGE_CLEAR_DEG) return 'West'
  return null
}

// Continental Ecuador and its border strip; points outside get no guides.
const inEcuadorBox = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && !(lat > 2.5 || lat < -6.0 || lon < -82.0 || lon > -74.0)

// The gallery's per-photo location (r.loc) as the router's context:
//   null (Any) | { mode: 'country', iso } | { mode: 'region', region } | { mode: 'coords', lat, lon }
// -> { hide, sideAndes, sideLean }. manualSide: the side the person chose on the card.
export function confirmarContextForLoc(loc, manualSide = null) {
  const manual = normalizeSide(manualSide)
  const hidden = { hide: true, sideAndes: null, sideLean: null }
  if (!loc) return { hide: false, sideAndes: manual, sideLean: null }
  if (loc.mode === 'country') {
    if (loc.iso && loc.iso !== 'EC') return hidden
    return { hide: false, sideAndes: manual, sideLean: null }
  }
  if (loc.mode === 'region') {
    if (loc.region === 'Galapagos') return hidden
    if (loc.region === 'Oriente') return { hide: false, sideAndes: 'East', sideLean: null }
    if (loc.region === 'Costa') return { hide: false, sideAndes: 'West', sideLean: null }
    return { hide: false, sideAndes: manual, sideLean: null }   // Sierra and anything else
  }
  if (loc.mode === 'coords') {
    const lat = Number(loc.lat), lon = Number(loc.lon)
    if (!inEcuadorBox(lat, lon)) return hidden
    return {
      hide: false,
      sideAndes: ecuadorSideFromGps(lat, lon) || manual || null,
      sideLean: manual ? null : ecuadorSideLeanFromGps(lat, lon),
    }
  }
  return { hide: false, sideAndes: manual, sideLean: null }
}

// The strongest confident subspecies of a prediction ({ name, p, subspecies: [{ name, p }] }).
function dominantSubspecies(pred) {
  const list = pred?.subspecies
  if (!list || list.length === 0) return null
  const best = list[0]
  if (!best?.name?.trim()) return null
  if (best.p < SSP_MIN || (pred.p > 0 && best.p < SSP_SHARE * pred.p)) return null
  return best.name.trim()
}

function parentSpeciesOf(taxon) {
  const parts = taxon.trim().split(/\s+/)
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : taxon.trim()
}

function findPairForSpecies(manifest, pred1, pred2) {
  const n1 = norm(pred1.name)
  const n2 = norm(pred2.name)
  if (!n1 || !n2 || n1 === n2) return null
  let fallbackMatch = null
  for (const pair of Object.values(manifest.pairs)) {
    const pa = norm(pair.species_a)
    const pb = norm(pair.species_b)
    let match = null
    if (n1 === pa && n2 === pb) match = { pair, subspeciesA: dominantSubspecies(pred1), subspeciesB: dominantSubspecies(pred2) }
    else if (n1 === pb && n2 === pa) match = { pair, subspeciesA: dominantSubspecies(pred2), subspeciesB: dominantSubspecies(pred1) }
    if (!match) continue
    // an active pair wins over a pure hold, so a legacy hold never shadows a card
    if (pair.routes.some((r) => r.status === 'active')) return match
    fallbackMatch = match
  }
  return fallbackMatch
}

// Two forms of one species (e.g. Hypothyris euclea intermedia vs pyrippe).
function findIntraspecificPair(manifest, topPred) {
  const topNorm = norm(topPred.name)
  if (!topNorm) return null
  const ssps = topPred.subspecies ?? []
  const topSsp = dominantSubspecies(topPred)
  const topSspNorm = normSubspecies(topSsp)
  for (const pair of Object.values(manifest.pairs)) {
    const parentA = norm(parentSpeciesOf(pair.species_a))
    const parentB = norm(parentSpeciesOf(pair.species_b))
    if (parentA !== parentB || parentA !== topNorm) continue
    const pa = norm(pair.species_a)
    const pb = norm(pair.species_b)
    if (ssps.length > 0) {
      if (!topSspNorm) continue
      const topInfra = infraspecificPart(topSspNorm) ?? topSspNorm
      const isTopA = topSspNorm === pa || topInfra === infraspecificPart(pa)
      const isTopB = topSspNorm === pb || topInfra === infraspecificPart(pb)
      if (!isTopA && !isTopB) continue
      return { pair, subspeciesA: isTopA ? pair.species_a : null, subspeciesB: isTopB ? pair.species_b : null }
    }
    return { pair, subspeciesA: null, subspeciesB: null }
  }
  return null
}

// Runner-ups after #2 checked for a guide when the person picked none: [index, least score].
const LATER_RUNNER_UPS = [
  [2, 0.05],
  [3, 0.01],
]

function displayKindOf(resolution) {
  if (resolution.status === 'active' && resolution.imageUrl) return 'card'
  return HONEST_NOTE_STATUSES.has(resolution.status) && resolution.honestNote ? 'honest_note' : 'hidden'
}

function buildSideNote(resolution) {
  if (!resolution || displayKindOf(resolution) !== 'honest_note' || !resolution.honestNote) return null
  return {
    pairId: resolution.pairId,
    status: resolution.status,
    taxonA: resolution.taxonA,
    taxonB: resolution.taxonB,
    regionBadge: resolution.regionBadge,
    honestNote: resolution.honestNote,
  }
}

function optionLabel(pair, anchorNorm) {
  const a = norm(pair.species_a)
  const b = norm(pair.species_b)
  if (a === anchorNorm) return pair.species_b
  if (b === anchorNorm) return pair.species_a
  const parentA = norm(parentSpeciesOf(pair.species_a))
  const parentB = norm(parentSpeciesOf(pair.species_b))
  if (parentA === parentB && parentA === anchorNorm) {
    const fa = infraspecificPart(a) ?? pair.species_a
    const fb = infraspecificPart(b) ?? pair.species_b
    return `${fa} / ${fb}`
  }
  return `${pair.species_a} vs. ${pair.species_b}`
}

// Top predictions + side of the Andes -> a guide match (plate or note) or null.
// input: { topPredictions: [{ name, p, subspecies?: [{ name, p }] }], comparedSpecies?, sideAndes?,
//          sideLean?, locale = 'en', preferredCardId?, preferredPairId?, baseUrl? }
// With comparedSpecies C (a candidate the person picked): (#1, C) first, then guides for C.
// Otherwise (#1, #2), two forms of #1, (#1, #3 >= 5 %), (#1, #4 >= 1 %), then #1's co-mimics;
// only with no card for #1, ranked runner-up pairs and a strong #2's own guides.
export function resolveConfirmarVisualCard(manifest, input) {
  const preds = input.topPredictions
  if (!manifest || !preds || preds.length === 0) return null
  const locale = input.locale || 'en'

  const top1 = preds[0]
  const top1Norm = norm(top1.name)
  const resolve = (found, allowPreferredCard = true) =>
    resolveRegionalRoute(manifest, {
      pairId: found.pair.pair_id,
      sideAndes: input.sideAndes,
      sideLean: input.sideLean,
      subspeciesA: found.subspeciesA,
      subspeciesB: found.subspeciesB,
      locale,
      preferredCardId: allowPreferredCard ? input.preferredCardId : null,
      baseUrl: input.baseUrl,
    })
  const finish = (resolution, source, guideOptions = [], sideNote = null) =>
    ({ ...resolution, displayKind: displayKindOf(resolution), source, guideOptions, sideNote })
  const pickCard = (cards, anchorNorm, sideNote) => {
    const chosen = cards.find((c) => c.resolution.pairId === input.preferredPairId) ?? cards[0]
    const guideOptions = cards.length > 1
      ? cards.map((c) => ({ pairId: c.resolution.pairId, label: optionLabel(manifest.pairs[c.resolution.pairId], anchorNorm) }))
      : []
    return finish(chosen.resolution, chosen.source, guideOptions, sideNote)
  }
  const findComimics = (anchor, seenPairIds) => {
    const anchorNorm = norm(anchor.name)
    if (!anchorNorm) return []
    const anchorSsp = dominantSubspecies(anchor)
    const out = []
    for (const pair of Object.values(manifest.pairs)) {
      if (seenPairIds.has(pair.pair_id)) continue
      const isA = norm(pair.species_a) === anchorNorm
      const isB = norm(pair.species_b) === anchorNorm
      if (isA === isB || !pair.routes.some((r) => r.status === 'active')) continue
      seenPairIds.add(pair.pair_id)
      // fail closed: never a pair's default card for an unranked co-mimic without a side or subspecies
      const resolution = resolve({ pair, subspeciesA: isA ? anchorSsp : null, subspeciesB: isB ? anchorSsp : null }, false)
      if (displayKindOf(resolution) !== 'card' || resolution.regionFallback) continue
      const partnerName = isA ? pair.species_b : pair.species_a
      const partnerSsp = dominantSubspecies(preds.find((p) => norm(p.name) === norm(partnerName)))
      if (partnerSsp) {
        const check = resolve({ pair, subspeciesA: isA ? anchorSsp : partnerSsp, subspeciesB: isB ? anchorSsp : partnerSsp }, false)
        if (displayKindOf(check) !== 'card' || check.cardId !== resolution.cardId) continue
      }
      out.push(resolution)
    }
    return out
  }

  // 1. A candidate C the person picked: (#1, C), else active guides for C (keeping any (#1, C) note).
  if (input.comparedSpecies && norm(input.comparedSpecies) !== top1Norm) {
    const comparedNorm = norm(input.comparedSpecies)
    const comparedPred = preds.find((p) => norm(p.name) === comparedNorm) ?? { name: input.comparedSpecies, p: 0 }
    const directFound = findPairForSpecies(manifest, top1, comparedPred)
    const directRes = directFound ? resolve(directFound) : null
    if (directRes && displayKindOf(directRes) === 'card') return finish(directRes, 'compared')

    const seenPairIds = new Set(directFound ? [directFound.pair.pair_id] : [])
    const comparedCards = []
    for (let i = 1; i < preds.length; i++) {
      const other = preds[i]
      if (norm(other.name) === comparedNorm) continue
      if (i > 1 && other.p < 0.01) continue
      const found = findPairForSpecies(manifest, comparedPred, other)
      if (!found || seenPairIds.has(found.pair.pair_id)) continue
      seenPairIds.add(found.pair.pair_id)
      const resolution = resolve(found)
      if (displayKindOf(resolution) === 'card') comparedCards.push({ resolution, source: 'compared' })
    }
    const intra = findIntraspecificPair(manifest, comparedPred)
    if (intra && !seenPairIds.has(intra.pair.pair_id)) {
      seenPairIds.add(intra.pair.pair_id)
      const resolution = resolve(intra)
      if (displayKindOf(resolution) === 'card') comparedCards.push({ resolution, source: 'compared' })
    }
    for (const resolution of findComimics(comparedPred, seenPairIds)) comparedCards.push({ resolution, source: 'compared_comimic' })
    if (comparedCards.length > 0) return pickCard(comparedCards, comparedNorm, buildSideNote(directRes))
    return directRes ? finish(directRes, 'compared') : null
  }

  // 2. The runner-ups, in order: (#1, #2), two forms of #1, (#1, #3), (#1, #4).
  const candidates = []
  const pushCandidate = (found, source) => {
    if (found && !candidates.some((c) => c.found.pair.pair_id === found.pair.pair_id)) candidates.push({ found, source })
  }
  if (preds.length >= 2) pushCandidate(findPairForSpecies(manifest, top1, preds[1]), 'runner_up')
  pushCandidate(findIntraspecificPair(manifest, top1), 'intraspecific')
  for (const [index, minP] of LATER_RUNNER_UPS) {
    const pred = preds[index]
    if (pred && pred.p >= minP) pushCandidate(findPairForSpecies(manifest, top1, pred), 'runner_up')
  }
  const resolved = candidates.map((c) => ({ ...c, resolution: resolve(c.found) }))
  const firstNote = resolved.find((r) => displayKindOf(r.resolution) === 'honest_note') ?? null
  const seenPairIds = new Set(candidates.map((c) => c.found.pair.pair_id))

  // 3. Every guide of #1 with a look-alike, reached by #1's own subspecies or the side.
  const comimics = findComimics(top1, seenPairIds)
  const cards = [
    ...resolved.filter((r) => displayKindOf(r.resolution) === 'card'),
    ...comimics.map((resolution) => ({ resolution, source: 'top1_comimic' })),
  ]
  if (cards.length > 0) return pickCard(cards, top1Norm, buildSideNote(firstNote?.resolution))

  // 4. No card for #1: ranked runner-up pairs (preds[i], preds[j]), 1 <= i < j.
  const fallbackCards = []
  for (let i = 1; i < preds.length; i++) {
    if (preds[i].p < 0.05) continue
    for (let j = i + 1; j < preds.length; j++) {
      if (preds[j].p < 0.01) continue
      const found = findPairForSpecies(manifest, preds[i], preds[j])
      if (!found || seenPairIds.has(found.pair.pair_id)) continue
      seenPairIds.add(found.pair.pair_id)
      const resolution = resolve(found)
      if (displayKindOf(resolution) === 'card') fallbackCards.push({ resolution, source: 'runner_up_pair' })
    }
  }

  // 5. Still none and #2 is strong: #2's two forms and fail-closed co-mimics.
  if (fallbackCards.length === 0 && preds.length >= 2 && (preds[1].p >= 0.15 || (top1.p > 0 && preds[1].p >= 0.5 * top1.p))) {
    const intra2 = findIntraspecificPair(manifest, preds[1])
    if (intra2 && !seenPairIds.has(intra2.pair.pair_id)) {
      seenPairIds.add(intra2.pair.pair_id)
      const resolution = resolve(intra2)
      if (displayKindOf(resolution) === 'card') fallbackCards.push({ resolution, source: 'intraspecific' })
    }
    for (const resolution of findComimics(preds[1], seenPairIds)) fallbackCards.push({ resolution, source: 'runner_up_comimic' })
  }
  if (fallbackCards.length > 0) return pickCard(fallbackCards, top1Norm, buildSideNote(firstNote?.resolution))

  const first = resolved[0]
  return first ? finish(first.resolution, first.source) : null
}

export const CONFIRMAR_MANIFEST_PATH = 'confirmar/confirmar_visual_manifest.json'

let manifestMemo = null

// The manifest, fetched once per session under the gallery's base path (a failed
// fetch is forgotten so the next call retries).
export function loadConfirmarManifest(baseUrl = DEFAULT_BASE) {
  const base = baseUrl ? (baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`) : ''
  manifestMemo ??= fetch(`${base}${CONFIRMAR_MANIFEST_PATH}`, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .catch((err) => {
      manifestMemo = null
      throw err
    })
  return manifestMemo
}

export function resetConfirmarManifestCache() {
  manifestMemo = null
}
