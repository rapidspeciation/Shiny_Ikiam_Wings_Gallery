<script setup>
// AI Identifier tab: upload butterfly or moth photo(s) -> three-backbone classifier prediction
// (genus ▸ species ▸ subspecies). Inference runs ONCE per photo (raw leaf probabilities);
// the location prior (GBIF records near the photo's GPS or map pin, in a country, or
// in an Ecuador region) is a pure client-side re-rank, so each result can change its
// location after the fact (or tap a suggested one) with no re-inference.
// Photos stream in one-by-one as the model finishes each (concurrency pool). The
// YOLO wing-crop returns selectable masks: the largest runs on Identify, others run
// lazily when their bbox is clicked.
//
// Results view, per photo (photos switch via tabs): a "Top match" card (calibrated
// confidence of the top species; the table keeps the relative shares), the user's
// photo and a reference photo of the selected taxon side by side, always on screen
// (AIReferencePanel in compare mode: iNaturalist field photos and museum photos, a
// genus shows its top species; either photo opens the lightbox), the shared taxonomy
// table (TaxonTree), the "Where taken?" chips (AILocationChips) and a visual guide for
// look-alike pairs (ConfirmarVisualCard, utils/confirmarVisualRouter.js).
// The parts come in this order in the page (and so for keyboard focus): top match, the
// pair, predictions, guide, where taken. Phones show them in that order. Tablets: top
// match, the pair, predictions beside where taken, guide. Computers: top match,
// predictions and where taken on the left, the pair on the right spanning all three (so
// it stays pinned while the list scrolls), the guide below.
// Tapping a candidate swaps the reference photo in place and brings the pair back
// into view when it has scrolled away.
import { ref, shallowRef, computed, watch, nextTick, toRaw, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue'
import AILocationChips from './AILocationChips.vue'
import TaxonTree from './TaxonTree.vue'
import AIReferencePanel from './AIReferencePanel.vue'
import InferenceProgress from './InferenceProgress.vue'
import ConfirmarVisualCard from './ConfirmarVisualCard.vue'
import AIIdAboutCard from './AIIdAboutCard.vue'
import {
  taxonInfo, fmtPct, lowConfidenceMessage, CALIBRATED_SPECIES_CUT, MODERATE_CONFIDENCE,
  preferredSubspeciesFor, topMatchSubspecies,
} from '../utils/aiCandidates.js'
import { lifeStageNote } from '../utils/lifeStage.js'
import { IMMATURE_TEXT, absorbsLifeNote, immatureTabLabel, immatureItalic } from '../utils/immatureId.js'
import { keepSelection, genusMembers, rankOf, speciesOf } from '../utils/taxonTree.js'
import { loadConfirmarManifest, resolveConfirmarForSide, confirmarContextForLoc } from '../utils/confirmarVisualRouter.js'
import { predictStream, predictOne, rankLeaves, makeJobId, PREDICTION_CACHE_VERSION } from '../utils/aiPredict.js'
import { suggestLocations, speciesProbs, countryList, countryName, checklistCountry } from '../utils/geoPrior.js'
import { getGeoPrior, getCountryPresence, resolvePrior, cachedPrior, suggestEcRegion } from '../utils/geoSpatial.js'
import { getChecklist } from '../composables/useCurationData.js'
import { useMediaQuery } from '../composables/useMediaQuery.js'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import { useImageUpload } from '../composables/useImageUpload.js'
import { useSpaceWarmup } from '../composables/useSpaceWarmup.js'

// ---- intake (file validation, downscaling, EXIF GPS, page drag/drop & paste) ----
const fileInput = ref(null)
const cameraInput = ref(null)
const {
  items, preparing, isOver, dragActive, validItems,
  onPick, removeItem, clearAll, attachListeners, detachListeners, dispose: disposeUpload,
} = useImageUpload({
  onRemove(id) {
    const ri = results.value.findIndex((x) => x.id === id)
    if (ri >= 0) results.value.splice(ri, 1)
    if (activeId.value === id) activeId.value = results.value[0]?.id || ''
  },
  onClear() {
    results.value = []; errorMsg.value = ''; activeId.value = ''
  },
})

onMounted(async () => {
  wakeAndWarm()   // wake the Space + show its warm state the moment the tab opens
  attachListeners(window)
  if (typeof window.matchMedia === 'function') {
    mobileMq = window.matchMedia(MOBILE_QUERY)
    isMobile.value = mobileMq.matches
    mobileMq.addEventListener?.('change', onMq)
  }
  getCountryPresence().then((p) => { countries.value = countryList(p) }).catch(() => {})
  checklist.value = await getChecklist()   // fallback rule only (spatial files unavailable)
  for (const r of results.value) if (r.leaves) updateSuggest(r)
})
// keep-alive caches this tab; re-ping + re-show warm state and re-attach drop/paste on return.
onActivated(() => { wakeAndWarm(); attachListeners(window) })
// leaving the tab: drop the warm notice, stop idle poll, and detach window drag/paste listeners
// (a running inference batch keeps its own poll and results untouched).
onDeactivated(() => { endWarm(); detachListeners(window) })
onBeforeUnmount(() => {
  disposeUpload()
  mobileMq?.removeEventListener?.('change', onMq)
  cleanupWarmup()
})

// ---- geographic prior (per photo) ----
// r.loc: null (Any, no prior) | { mode: 'coords', lat, lon, source: 'exif' | 'map' }
//   | { mode: 'country', iso } | { mode: 'region', region } (Ecuador regions).
// A photo with EXIF GPS starts at its own location; other photos start at Any and
// the "Where taken?" chips set r.loc. Suggestions are never applied on their own.
const ANY = 'Any'
const countries = ref([])                    // [{ iso, name }] from the country presence table
const countryOptions = computed(() => [ANY, ...countries.value.map((c) => c.name)])
const checklist = ref({})
const hasLocation = (r) => !!r?.loc
// country for the reference photos (iNaturalist place filter); none for coordinates
const refCountry = (r) => (r?.loc?.mode === 'country' ? countryName(r.loc.iso) : r?.loc?.mode === 'region' ? countryName('EC') : '')
const exifLoc = (gps) => (gps ? { mode: 'coords', lat: gps.lat, lon: gps.lon, source: 'exif' } : null)
function setLoc(r, loc) {
  r.loc = loc
  // a new place starts the visual guide afresh (its side and any region or guide picked)
  r.confirmarSide = null; r.confirmarPreferredCard = null; r.confirmarPreferredPair = null
  rerank(r)
}
function resetLocation(r) { setLoc(r, null) }

// ---- layout: phones keep the guide in the flow (no "Visual guide" jump button) ----
const MOBILE_QUERY = '(max-width: 767.98px)'
const isMobile = ref(false)
let mobileMq = null
function onMq(e) { isMobile.value = e.matches }

// ---- run ----
const results = ref([])   // see placeholder shape in run()
const running = ref(false)
const errorMsg = ref('')

// ---- live progress notification & pre-identify warm-up (useSpaceWarmup) ----
const batchTotal = ref(0)
const batchDone = ref(0)
const {
  activeJobId, progress, wakeAndWarm, endWarm, retryWarm, beginRun, stopPolling, cleanup: cleanupWarmup,
} = useSpaceWarmup({ running, batchTotal, batchDone })

// Species / genera the table lists before "+ all species" (the *_all lists keep the rest).
const TOP_SPECIES = 10
// appliedLoc: the location this ranking uses (null for the unweighted one), so the
// visual guide follows the ranking on screen, not a location still loading.
function applyRank(r, prior, country = '', appliedLoc = null) {
  r.pred = rankLeaves(r.leaves, checklist.value, { prior, country, topK: TOP_SPECIES, betaCal: r.betaCal })
  r.rankedLoc = appliedLoc
  // keep a user-picked taxon while the model still knows it, else follow the top species
  r.selected = keepSelection(r.pred, r.selected, r.userPicked)
}
// Re-rank with the photo's location. The spatial files load on the first location
// (meta 100 KB; the 526 KB cell file only for coordinates) and are cached. If they
// cannot load, a country or Ecuador region falls back to the checklist rule.
function rerank(r) {
  const seq = (r.rankSeq = (r.rankSeq || 0) + 1)
  const loc = r.loc ? toRaw(r.loc) : null
  const hit = loc ? cachedPrior(loc) : null
  if (!loc || hit) { r.priorStatus = ''; applyRank(r, hit, '', loc); return }
  if (!r.pred) applyRank(r, null)            // show the unweighted ranking while the data loads
  r.priorStatus = 'loading'
  resolvePrior(loc).then((prior) => {
    if (seq !== r.rankSeq) return
    r.priorStatus = ''
    applyRank(r, prior, '', loc)
  }).catch(() => {
    if (seq !== r.rankSeq) return
    const fallback = loc.mode === 'country' ? checklistCountry(loc.iso) : loc.mode === 'region' ? checklistCountry('EC') : ''
    r.priorStatus = fallback ? 'Location data did not load; using the country checklist.' : 'Location data did not load; no location applied.'
    applyRank(r, null, fallback, fallback ? loc : null)
  })
}
// Location suggestions: top 3 countries from the country presence table, plus the
// Ecuador region from the spatial model when Ecuador comes first.
async function updateSuggest(r) {
  const leaves = r.leaves
  let s = []
  try { s = suggestLocations(await getCountryPresence(), leaves) } catch { s = [] }
  if (r.leaves !== leaves) return
  r.suggest = s
  if (s[0]?.iso !== 'EC') return
  try {
    const reg = suggestEcRegion(await getGeoPrior(), speciesProbs(leaves))
    if (reg && r.leaves === leaves) r.suggest = [...s, { kind: 'region', region: reg.region, score: reg.score }]
  } catch { /* region suggestion is optional */ }
}
// Re-rank after new leaves (upload or mask switch) and refresh the location suggestions.
function applyLeaves(r, leaves) {
  r.leaves = leaves
  updateSuggest(r)
  rerank(r)
}

// Each crop keeps its own leaves and the calibration that came with them.
function cachedLeaves(r, key) {
  const cached = r.predCache[key]
  return cached?.version === PREDICTION_CACHE_VERSION ? { leaves: cached.leaves, betaCal: cached.betaCal ?? null } : null
}
function cacheLeaves(r, key, leaves, betaCal = null) {
  r.predCache[key] = { version: PREDICTION_CACHE_VERSION, leaves, betaCal: betaCal ?? null }
}

const byId = (id) => results.value.find((r) => r.id === id)
function alreadyDone(id) { const r = byId(id); return !!(r && !r.loading && !r.error) }
// only photos not yet (successfully) analysed are sent on Identify, so re-clicking
// after adding one more photo doesn't re-run the model on the earlier ones.
const pendingItems = computed(() => validItems.value.filter((it) => !alreadyDone(it.id)))
// every photo identified and nothing waiting: the upload card folds into one row
// touch screens keep a direct camera button in the folded row
const isTouch = useMediaQuery('(hover: none) and (pointer: coarse)')
const uploadFolded = computed(() => results.value.length > 0 && !pendingItems.value.length && !running.value && !preparing.value)

async function run() {
  if (running.value) return
  const pending = pendingItems.value
  if (!pending.length) return
  running.value = true; errorMsg.value = ''
  batchTotal.value = pending.length; batchDone.value = 0
  activeId.value = pending[0].id                        // show the first new photo's results
  const jobs = pending.map((it) => makeJobId(it.id))
  beginRun()
  for (const it of pending) {
    const placeholder = {
      id: it.id, filename: it.name, previewUrl: it.previewUrl, file: it,
      loading: true, error: null, mock: false, leaves: null,
      boxes: [], unionBox: null, usedIndex: -1, predCache: {}, maskLoading: false, lifeStage: null, immature: null, adultOpen: false,
      exifGps: it.gps || null, loc: exifLoc(it.gps),   // EXIF GPS applies at once; otherwise Any
      priorStatus: '', rankSeq: 0, rankedLoc: null,
      suggest: [], pred: null, selected: '', userPicked: false, betaCal: null,
      confirmarSide: null, confirmarPreferredCard: null, confirmarPreferredPair: null,
    }
    const existing = byId(it.id)
    if (existing) Object.assign(existing, placeholder)
    else results.value.push(placeholder)
  }
  try {
    await predictStream(pending, {
      jobs,
      onStart: (i, jobId) => { activeJobId.value = jobId || '' },
      onResult: (raw) => {
        batchDone.value++
        const r = byId(raw.id); if (!r) return
        r.boxes = raw.boxes || []
        r.unionBox = raw.wing_box || null          // union of all masks (the default crop)
        r.usedIndex = r.boxes.length ? -2 : -1     // -2 = all wings (union), -1 = full image, >=0 = one mask
        r.predCache = {}
        const betaCal = raw.beta_calibration || null   // the head's confidence calibration (null: none)
        cacheLeaves(r, r.boxes.length ? 'all' : 'full', raw.leaves, betaCal)
        r.lifeStage = raw.life_stage || null      // from the photo's default crop; mask switches keep it
        r.immature = raw.immature_id || null      // caterpillar, pupa or egg card (null for adults); kept likewise
        r.mock = raw.mock; r.loading = false
        ensureConfirmar()
        r.betaCal = betaCal
        applyLeaves(r, raw.leaves)
      },
      onError: (e, i, file) => {
        batchDone.value++
        const r = byId(file.id); if (r) { r.loading = false; r.error = e.message || 'Prediction failed.' }
      },
    })
  } catch (e) {
    errorMsg.value = e.message || 'Prediction failed.'
  } finally {
    running.value = false
    stopPolling()
  }
}

// ---- wing-mask selection (lazy: run BioCLIP on a mask only when it's chosen) ----
async function selectMask(r, i) {
  if (i === r.usedIndex || !r.boxes[i] || r.maskLoading) return
  const cached = cachedLeaves(r, i)
  if (cached) { r.usedIndex = i; r.betaCal = cached.betaCal; applyLeaves(r, cached.leaves); return }
  r.maskLoading = true
  try {
    const raw = await predictOne(r.file, 0, { box: r.boxes[i].box })
    const betaCal = raw.beta_calibration || null
    cacheLeaves(r, i, raw.leaves, betaCal)
    r.usedIndex = i
    r.betaCal = betaCal
    applyLeaves(r, raw.leaves)
  } catch (e) {
    errorMsg.value = e.message || 'Mask prediction failed.'
  } finally {
    r.maskLoading = false
  }
}
async function useFull(r) {
  if (r.usedIndex === -1 || r.maskLoading) return
  const cached = cachedLeaves(r, 'full')
  if (cached) { r.usedIndex = -1; r.betaCal = cached.betaCal; applyLeaves(r, cached.leaves); return }
  r.maskLoading = true
  try {
    const raw = await predictOne(r.file, 0, { yolo: 'off' })
    const betaCal = raw.beta_calibration || null
    cacheLeaves(r, 'full', raw.leaves, betaCal)
    r.usedIndex = -1
    r.betaCal = betaCal
    applyLeaves(r, raw.leaves)
  } catch (e) {
    errorMsg.value = e.message || 'Full-image prediction failed.'
  } finally {
    r.maskLoading = false
  }
}
// All wings together (union of every detected mask); the default crop.
async function useAll(r) {
  if (r.usedIndex === -2 || r.maskLoading || !r.unionBox) return
  const cached = cachedLeaves(r, 'all')
  if (cached) { r.usedIndex = -2; r.betaCal = cached.betaCal; applyLeaves(r, cached.leaves); return }
  r.maskLoading = true
  try {
    const raw = await predictOne(r.file, 0, { box: r.unionBox })
    const betaCal = raw.beta_calibration || null
    cacheLeaves(r, 'all', raw.leaves, betaCal)
    r.usedIndex = -2
    r.betaCal = betaCal
    applyLeaves(r, raw.leaves)
  } catch (e) {
    errorMsg.value = e.message || 'Prediction failed.'
  } finally {
    r.maskLoading = false
  }
}

// per-photo location change ("Where taken?" row)
function setCountry(r, name) {
  const c = countries.value.find((x) => x.name === name)
  setLoc(r, c ? { mode: 'country', iso: c.iso } : null)
}
// Ecuador region, or null for the whole country
function setRegion(r, region) { setLoc(r, region ? { mode: 'region', region } : { mode: 'country', iso: 'EC' }) }
function setPin(r, p) { setLoc(r, { mode: 'coords', lat: p.lat, lon: p.lon, source: 'map' }) }
function useExif(r) { if (r.exifGps) setLoc(r, exifLoc(r.exifGps)) }
const isSuggestActive = (r, s) => (s.kind === 'region'
  ? r.loc?.mode === 'region' && r.loc.region === s.region
  : r.loc?.mode === 'country' && r.loc.iso === s.iso)
// tapping the active suggestion returns to Any
function applySuggestion(r, s) {
  if (isSuggestActive(r, s)) setLoc(r, null)
  else setLoc(r, s.kind === 'region' ? { mode: 'region', region: s.region } : { mode: 'country', iso: s.iso })
}

// ---- photo tabs + selection ----
const activeId = ref('')
const active = computed(() => results.value.find((r) => r.id === activeId.value) || results.value[0] || null)
function selectTaxon(r, taxon) {
  r.selected = taxon; r.userPicked = true
  r.confirmarPreferredCard = null; r.confirmarPreferredPair = null
  revealCompare()
}
// the reference column shows a candidate other than the top species
const compared = computed(() => {
  const r = active.value
  const top = r?.pred?.species?.[0]?.[0]
  return !!(r?.selected && top && r.selected !== top)
})
const selectedInfo = computed(() => (active.value ? taxonInfo(active.value.pred, active.value.selected) : null))
// a genus selection shows photos of its top species
const selectedMembers = computed(() => (active.value && rankOf(active.value.selected) === 'genus'
  ? genusMembers(active.value.pred, active.value.selected, 3) : []))
// when a species is selected, prioritise photos of its dominant predicted subspecies
const preferredSubspecies = computed(() => (active.value?.pred && rankOf(active.value.selected) === 'species'
  ? preferredSubspeciesFor(active.value.pred, active.value.selected) : ''))
// caterpillar, pupa or egg card (null for adults: then nothing below changes)
const immature = computed(() => active.value?.immature || null)
// Calibrated confidence of the top species and its genus (null for an uncalibrated head).
const topMatch = computed(() => {
  const pred = active.value?.pred
  const dc = pred?.display_confidence
  const top = pred?.species?.[0]
  if (!dc || !top || typeof dc.species !== 'number') return null
  return {
    species: top[0], speciesPct: dc.species,
    genus: dc.genusName || top[0].split(/\s+/)[0], genusPct: dc.genus,
    subspecies: topMatchSubspecies(pred),
    uncertain: typeof top[1] === 'number' && top[1] < CALIBRATED_SPECIES_CUT,
  }
})
// The Top match card says an uncertain call itself, so the banner is not shown beside it.
// An immature card says the adult names do not apply, so no prompt to compare them.
const lowConfidence = computed(() => (active.value?.pred && !topMatch.value && !immature.value ? lowConfidenceMessage(active.value.pred, hasLocation(active.value)) : ''))
// the reference panel gets the card's calibrated number while the top species is selected
const selectedCal = computed(() => (topMatch.value && active.value?.selected === topMatch.value.species ? topMatch.value.speciesPct : null))
function selectTop(r) {
  if (!topMatch.value) return
  r.selected = topMatch.value.species; r.userPicked = false   // follows the top species again
  r.confirmarPreferredCard = null; r.confirmarPreferredPair = null
  revealCompare()
}

// ---- the side-by-side pair ----
// "Zoom to wings" frames the user's photo on the wings the model used (all, or the
// chosen mask); off shows the whole photo. It only changes the view, not the model input.
// When the model reads the whole photo, the whole photo shows. With several detected
// wings, numbered outlines on the photo match the "Identify from" buttons; one detected
// crop gets a plain outline (green while the model reads it) and a status line under the photo.
const framed = ref(true)
function unionOf(boxes) {
  if (!boxes?.length) return null
  return [Math.min(...boxes.map((b) => b.box[0])), Math.min(...boxes.map((b) => b.box[1])),
    Math.max(...boxes.map((b) => b.box[2])), Math.max(...boxes.map((b) => b.box[3]))]
}
const userPhoto = computed(() => {
  const r = active.value
  if (!r) return null
  const has = !!r.boxes?.length
  const box = has && r.usedIndex !== -1 ? (r.usedIndex >= 0 && r.boxes[r.usedIndex] ? r.boxes[r.usedIndex].box : r.unionBox || unionOf(r.boxes)) : null
  const marks = r.boxes?.length > 1 ? r.boxes.map((b, i) => ({ box: b.box, label: String(i + 1),
    active: r.usedIndex === -2 || r.usedIndex === i, title: `Identify from wings ${i + 1}` }))
    : has ? [{ box: r.unionBox || r.boxes[0].box, active: r.usedIndex !== -1, badge: false }] : []   // one crop: its outline, no number
  return { src: r.previewUrl, alt: `Your photo: ${r.filename}`, box, framed: framed.value, loading: !!r.maskLoading, marks }
})
// Tapping a candidate (or the top match) swaps the reference photo in place; when the
// pair has scrolled up out of view (phones, tablets) it scrolls back into view.
const cmpEl = ref(null)
function revealCompare() {
  nextTick(() => {
    const el = cmpEl.value
    if (!el?.getBoundingClientRect || el.getBoundingClientRect().top >= 56) return
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  })
}

// ---- visual guide for look-alike pairs ----
const BASE = import.meta.env.BASE_URL
const confirmarManifest = shallowRef(null)
let confirmarLoading = false
function ensureConfirmar() {
  if (confirmarManifest.value || confirmarLoading) return
  confirmarLoading = true
  loadConfirmarManifest(BASE)
    .then((m) => { confirmarManifest.value = m })
    .catch(() => {})   // no guide is shown when the manifest cannot load
    .finally(() => { confirmarLoading = false })
}
const activeConfirmarMatch = computed(() => {
  const r = active.value
  const manifest = confirmarManifest.value
  if (!manifest || !r?.pred || r.loading || r.error) return null
  // Hide immediately for non-Ecuador locations (even while the spatial prior loads),
  // while reading the side from the location of the ranking on screen (r.rankedLoc).
  const currentLoc = r.loc ? toRaw(r.loc) : null
  if (confirmarContextForLoc(currentLoc, null).hide) return null
  const loc = r.rankedLoc ? toRaw(r.rankedLoc) : null
  const ctx = confirmarContextForLoc(loc, r.confirmarSide)
  if (ctx.hide) return null
  const topPredictions = (r.pred.species || []).slice(0, 5).map(([name, p, , subs]) => ({
    name, p, subspecies: (subs || []).map(([n, sp]) => ({ name: n, p: sp })),
  }))
  if (!topPredictions.length) return null
  const sel = r.selected && rankOf(r.selected) !== 'genus' ? speciesOf(r.selected) : ''
  const comparedSpecies = r.userPicked && sel && sel !== topPredictions[0].name ? sel : null
  // a side chosen on the card with no guide keeps a switch back (displayKind 'side_empty')
  const unchosen = r.confirmarSide ? confirmarContextForLoc(loc, null) : undefined
  const m = resolveConfirmarForSide(manifest, {
    topPredictions, comparedSpecies, sideAndes: ctx.sideAndes, sideLean: ctx.sideLean, locale: 'en',
    preferredCardId: r.confirmarPreferredCard, preferredPairId: r.confirmarPreferredPair, baseUrl: BASE,
  }, r.confirmarSide, unchosen)
  return m && m.displayKind !== 'hidden' ? m : null
})
function onGuideCard(r, cardId) { r.confirmarPreferredCard = cardId }
function onGuideSide(r, side) { r.confirmarSide = side; r.confirmarPreferredCard = null }
function onGuidePair(r, pairId) { r.confirmarPreferredPair = pairId; r.confirmarPreferredCard = null }
const guideArea = ref(null)
function scrollToGuide() { guideArea.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
// the caterpillar, pupa or egg card already says the photo is not an adult
const lifeNote = computed(() => (absorbsLifeNote(immature.value, active.value?.lifeStage) ? '' : lifeStageNote(active.value?.lifeStage)))
const treeKey = (r) => `${r.id}|${r.usedIndex}`
const photoTabs = ref(null)
function onPhotoTabKey(e) {
  const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!d || !results.value.length) return
  e.preventDefault()
  const i = results.value.findIndex((r) => r.id === active.value?.id)
  const next = results.value[(i + d + results.value.length) % results.value.length]
  activeId.value = next.id
  nextTick(() => photoTabs.value?.querySelector(`[data-id="${next.id}"]`)?.focus())
}
const topLabel = (r) => (r.loading ? 'Identifying…' : r.error ? 'Failed' : r.immature ? immatureTabLabel(r.immature) : r.pred?.species?.[0]?.[0] || '')
const topItalic = (r) => !r.immature || r.loading || r.error || immatureItalic(r.immature)

const { openLightbox } = usePhotoLightbox()
function openUserPhoto(r) {
  if (r?.previewUrl) openLightbox({ photos: [{ src: r.previewUrl, alt: `Your photo: ${r.filename}`, caption: 'Your photo' }], index: 0 })
}
</script>

<template>
  <div class="ai-tab">
    <!-- full-page drag overlay -->
    <div v-show="dragActive" class="drop-overlay" aria-hidden="true">
      <div class="drop-overlay-inner">Drop photo(s) anywhere to add them</div>
    </div>

    <!-- live progress notification (waking / loading / queue / analyzing) -->
    <InferenceProgress :show="!!progress" :kind="progress?.kind || 'analyzing'"
      :title="progress?.title || ''" :detail="progress?.detail || ''" :progress="progress?.progress ?? null"
      :retryable="!!progress?.retryable" @retry="retryWarm" />

    <!-- Upload; after a finished run it folds into one row (thumbnails + Add photos) so the result fits the screen -->
    <div class="card">
      <!-- accept="image/*" with NO capture lets Android offer Files/Drive/Photos, not just the camera/Photos. -->
      <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onPick" />
      <input ref="cameraInput" type="file" accept="image/*" capture="environment" hidden @change="onPick" />
      <div v-if="uploadFolded" class="card-body py-2 d-flex flex-wrap align-items-center gap-2">
        <div class="preview-grid small">
          <div v-for="it in items" :key="it.id" class="preview" :class="{ invalid: it.status === 'invalid' }">
            <img v-if="it.previewUrl" :src="it.previewUrl" :alt="it.name" />
            <button class="rm" @click="removeItem(it.id)" :aria-label="`Remove ${it.name}`"></button>
          </div>
        </div>
        <button type="button" class="btn btn-outline-primary btn-sm" @click="fileInput.click()">Add photos</button>
        <button v-if="isTouch" type="button" class="btn btn-outline-secondary btn-sm" @click="cameraInput.click()">Take photo</button>
        <span class="small text-success-emphasis">&#10003; Identified</span>
        <button class="btn btn-link btn-sm p-0 ms-auto text-nowrap clear-btn" @click="clearAll">Clear photos</button>
      </div>
      <div v-else class="card-body">
        <div class="d-flex justify-content-between align-items-center">
          <h6 class="card-title mb-0">Upload butterfly or moth photo(s)</h6>
          <button v-if="items.length || results.length" class="btn btn-link btn-sm p-0 ms-2 text-nowrap clear-btn" @click="clearAll">Clear photos</button>
        </div>
        <div class="dropzone mt-2" :class="{ over: isOver, compact: results.length }"
          @click="fileInput.click()" @dragover.prevent="isOver = true" @dragleave.prevent="isOver = false"
          @drop.prevent="isOver = false" role="button" tabindex="0"
          @keydown.enter.prevent="fileInput.click()" @keydown.space.prevent="fileInput.click()"
          aria-label="Upload images: drag and drop, or activate to choose files">
          <!-- touch screens cannot drag or paste photos: they get the touch wording -->
          <div v-if="!results.length" class="text-muted mb-2"><span class="hint-pointer">Drag &amp; drop <em>anywhere</em>, paste from clipboard, or choose photos.</span><span class="hint-touch">Choose photos or take one.</span> Best results come from a clear shot of the open wings.</div>
          <div v-else class="text-muted small"><span class="hint-pointer">Add more photos: drag, paste, or</span><span class="hint-touch">Add more photos:</span></div>
          <div class="d-flex gap-2 justify-content-center flex-wrap" @click.stop>
            <button class="btn btn-primary btn-sm" @click="fileInput.click()">Choose photos</button>
            <button class="btn btn-outline-secondary btn-sm" @click="cameraInput.click()">Take photo</button>
          </div>
        </div>

        <div v-if="preparing" class="small text-muted mt-2">
          <span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Preparing images…
        </div>

        <div class="d-flex flex-wrap align-items-end gap-3 mt-2">
          <div v-if="items.length" class="preview-grid flex-grow-1" :class="{ small: results.length }">
            <div v-for="it in items" :key="it.id" class="preview" :class="{ invalid: it.status === 'invalid' }">
              <img v-if="it.previewUrl" :src="it.previewUrl" :alt="it.name" />
              <button class="rm" @click="removeItem(it.id)" :aria-label="`Remove ${it.name}`"></button>
              <div v-if="it.status === 'invalid'" class="small text-danger px-1">{{ it.error }}</div>
            </div>
          </div>
          <!-- only while a photo waits; the same blue as the other primary actions -->
          <button v-if="pendingItems.length || running" class="btn btn-primary ms-auto identify-btn" :disabled="running" @click="run">
            <span v-if="running" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            {{ running ? 'Identifying…' : `Identify ${pendingItems.length > 1 ? pendingItems.length + ' photos' : 'photo'}` }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="errorMsg" class="alert alert-danger mt-3 py-2 small">{{ errorMsg }}</div>

    <!-- Results -->
    <section v-if="active" class="results mt-3" aria-label="Results">
      <!-- one tab per uploaded photo -->
      <div v-if="results.length > 1" ref="photoTabs" class="photo-tabs" role="tablist" aria-label="Your photos" @keydown="onPhotoTabKey">
        <button v-for="r in results" :key="r.id" type="button" role="tab" class="photo-tab" :data-id="r.id"
          :class="{ active: r.id === active.id }" :aria-selected="r.id === active.id" aria-controls="ai-result-panel"
          :tabindex="r.id === active.id ? 0 : -1" @click="activeId = r.id">
          <img :src="r.previewUrl" :alt="r.filename" />
          <span class="pt-text">
            <span class="pt-name">{{ r.filename }}</span>
            <span class="pt-top"><span v-if="r.loading" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span><em v-if="topItalic(r)">{{ topLabel(r) }}</em><template v-else>{{ topLabel(r) }}</template></span>
          </span>
        </button>
      </div>

      <div id="ai-result-panel" class="card" :role="results.length > 1 ? 'tabpanel' : undefined">
        <div class="card-body">
          <div v-if="active.mock" class="badge text-bg-secondary mb-2">demo: backend not connected</div>

          <div v-if="active.loading" class="d-flex align-items-center gap-2 text-muted small">
            <span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Identifying {{ active.filename }}…
          </div>
          <div v-else-if="active.error" class="alert alert-warning py-2 small mb-0">{{ active.filename }}: {{ active.error }}</div>

          <template v-else>
            <!-- caterpillar, pupa or egg: its own identification, your photo beside it, the adult wing output folded below
                 (none of this renders for adults) -->
            <div v-if="immature" class="imm-layout" :class="{ 'adult-open': active.adultOpen }">
            <section v-if="immature" class="imm-card" :class="`imm-${immature.kind}`" data-testid="immature-card"
              :data-stage="immature.stage" :aria-label="immature.badge">
              <template v-if="immature.kind === 'taxon'">
                <div class="imm-main">
                  <span class="imm-head"><span class="imm-badge">{{ immature.badge }}</span><span class="imm-rank">{{ immature.rankLabel }}</span></span>
                  <span v-if="immature.path.length > 1" class="imm-path" data-testid="immature-path">
                    <template v-for="(t, i) in immature.path.slice(0, -1)" :key="t.rank">
                      <span class="imm-step" :title="t.label"><span v-if="i" class="imm-sep" aria-hidden="true">›</span><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" /></svg><em v-if="t.rank === 'genus'">{{ t.name }}</em><template v-else>{{ t.name }}</template> <span class="imm-step-pct">{{ fmtPct(t.prob) }}</span></span>
                    </template>
                  </span>
                  <em v-if="immature.rank !== 'family'" class="imm-name" data-testid="immature-name">{{ immature.name }}</em>
                  <span v-else class="imm-name" data-testid="immature-name">{{ immature.name }}</span>
                </div>
                <span class="imm-score">
                  <span class="imm-pct" data-testid="immature-pct">{{ fmtPct(immature.prob) }}</span>
                  <span class="imm-cal">Calibrated confidence</span>
                </span>
                <div v-if="immature.alternatives.length" class="imm-alts" data-testid="immature-alts">
                  <span class="imm-alts-lbl">{{ immature.rank === 'family' ? 'Likely genera' : 'Other genera' }}</span>
                  <span v-for="g in immature.alternatives" :key="g.name" class="imm-alt">
                    <em>{{ g.name }}</em><span v-if="g.family" class="imm-alt-fam">{{ g.family }}</span><span class="imm-alt-pct">{{ fmtPct(g.prob) }}</span>
                  </span>
                </div>
              </template>
              <template v-else-if="immature.kind === 'abstain'">
                <span class="imm-head"><span class="imm-badge">{{ immature.badge }}</span><span class="imm-flag">Not identified</span></span>
                <p class="imm-text" data-testid="immature-abstain">{{ IMMATURE_TEXT.abstain[immature.stage] }}</p>
              </template>
              <template v-else>
                <span class="imm-head"><span class="imm-badge">{{ immature.badge }}</span></span>
                <p class="imm-text" data-testid="immature-egg">{{ IMMATURE_TEXT.eggNote }}</p>
              </template>
            </section>
            <!-- your photo stays on screen while the adult pair is folded; a click opens it large -->
            <figure v-if="!active.adultOpen" class="imm-photo" data-testid="immature-photo">
              <figcaption class="col-title">Your photo</figcaption>
              <button type="button" class="imm-photo-btn" :aria-label="`Open your photo: ${active.filename}`" @click="openUserPhoto(active)">
                <img :src="active.previewUrl" :alt="`Your photo: ${active.filename}`" />
              </button>
            </figure>
            <!-- with an immature card, the adult wing output folds behind one disclosure (closed by default) -->
            <button v-if="immature" type="button" class="imm-adult-ref" data-testid="adult-ref-toggle"
              :aria-expanded="!!active.adultOpen" aria-controls="ai-adult-grid" @click="active.adultOpen = !active.adultOpen">
              <span class="imm-adult-lbl">{{ IMMATURE_TEXT.adultToggle }}</span>
              <span class="imm-adult-note">{{ IMMATURE_TEXT.adultToggleNote }}</span>
              <svg class="imm-adult-chev" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
            </button>
            </div>
            <div v-show="!immature || active.adultOpen" class="res-grid" :class="{ 'has-guide': !!activeConfirmarMatch }"
              :id="immature ? 'ai-adult-grid' : undefined">
              <!-- page order = phone order = focus order; computers place them in two columns -->
              <div class="area-top">
                <!-- calibrated confidence of the top species; a click shows it beside your photo again -->
                <button v-if="topMatch" type="button" class="top-match" :class="{ uncertain: topMatch.uncertain }"
                  :aria-pressed="active.selected === topMatch.species" data-testid="top-match" @click="selectTop(active)">
                  <span class="tm-main">
                    <span class="tm-lbl">{{ immature ? 'Adult wing reference' : 'Top match' }}<span v-if="topMatch.uncertain" class="tm-flag">Uncertain</span></span>
                    <em class="tm-species">{{ topMatch.species }}</em>
                    <span v-if="topMatch.subspecies" class="tm-subsp" data-testid="top-match-subspecies">
                      {{ topMatch.uncertain ? 'Likely subspecies:' : 'Most likely subspecies:' }}
                      <em>{{ topMatch.subspecies.epithet }}</em>
                    </span>
                    <span class="tm-genus">Genus: <em>{{ topMatch.genus }}</em> · {{ fmtPct(topMatch.genusPct) }}</span>
                  </span>
                  <span class="tm-score">
                    <span class="tm-pct">{{ fmtPct(topMatch.speciesPct) }}</span>
                    <span class="tm-cal">Calibrated confidence</span>
                  </span>
                  <span v-if="topMatch.uncertain && !immature" class="tm-hint">{{ topMatch.speciesPct >= MODERATE_CONFIDENCE ? 'Moderate confidence: compare the candidates below.' : 'Low confidence: compare the candidates below.' }}</span>
                </button>
                <div v-if="lifeNote" class="life-note" role="status">{{ lifeNote }}</div>
                <div v-if="lowConfidence" class="low-conf" role="status">{{ lowConfidence }}</div>
              </div>

              <!-- your photo beside the selected taxon's reference photo, always on screen -->
              <div class="area-cmp">
                <div ref="cmpEl" class="cmp-sticky">
                  <AIReferencePanel :user="userPhoto" :compared="compared" former-names
                    :taxon="active.selected" :preferred-subspecies="preferredSubspecies"
                    :prob="selectedCal ?? selectedInfo?.prob ?? null" :calibrated="selectedCal !== null"
                    :members="selectedMembers" :country="refCountry(active)" @frame="framed = !framed"
                    @mask="(i) => selectMask(active, i)">
                    <template #user-caption>
                      <!-- which part of the photo the model reads: all wings, one set of wings, or the whole photo -->
                      <div v-if="active.boxes.length > 1" class="mask-row">
                        <span class="mask-lbl" id="mask-lbl">Identify from:</span>
                        <div class="mask-ctl" role="group" aria-labelledby="mask-lbl">
                          <button type="button" class="mask-opt" :class="{ on: active.usedIndex === -2 }" :aria-pressed="active.usedIndex === -2"
                            :disabled="active.maskLoading" @click="useAll(active)">All wings</button>
                          <button v-for="(b, i) in active.boxes" :key="i" type="button" class="mask-opt" :class="{ on: active.usedIndex === i }"
                            :aria-pressed="active.usedIndex === i" :aria-label="`Wings ${i + 1} only`" :disabled="active.maskLoading"
                            @click="selectMask(active, i)">{{ i + 1 }}</button>
                          <button type="button" class="mask-opt" :class="{ on: active.usedIndex === -1 }" :aria-pressed="active.usedIndex === -1"
                            :disabled="active.maskLoading" @click="useFull(active)">Whole photo</button>
                        </div>
                      </div>
                      <!-- one detected crop: what the model reads, then the switch, as one button (the whole line is the target) -->
                      <button v-else-if="active.boxes.length" type="button" class="mask-one" data-testid="mask-single" :disabled="active.maskLoading"
                        @click="active.usedIndex !== -1 ? useFull(active) : useAll(active)">
                        <span v-if="active.usedIndex !== -1" class="mask-state on"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" /></svg>Wings detected</span>
                        <span v-else class="mask-state">Whole photo</span>
                        <span class="mask-sep" aria-hidden="true">·</span>
                        <span v-if="active.usedIndex !== -1" class="mask-act">Identify whole photo</span>
                        <span v-else class="mask-act">Identify wings only</span>
                      </button>
                      <span v-else class="mask-note">No wings detected, using the centre of the photo.</span>
                    </template>
                  </AIReferencePanel>
                </div>
              </div>

              <div class="area-preds">
                <div class="preds-head">
                  <div class="col-title" id="preds-lbl">Predictions</div>
                  <span v-if="topMatch" class="preds-note">Relative shares across candidates</span>
                </div>
                <TaxonTree :pred="active.pred" :selected="active.selected" :reset-key="treeKey(active)"
                  browse="vocabulary" thumbs former-names :genus-limit="4" label="Predictions"
                  @select="(t) => selectTaxon(active, t)" />
                <!-- tablets and computers: the guide sits further down, so say it is there -->
                <button v-if="!isMobile && activeConfirmarMatch" type="button" class="btn btn-sm btn-outline-primary guide-jump"
                  @click="scrollToGuide">{{ activeConfirmarMatch.displayKind === 'honest_note' ? 'Look-alike note' : 'Visual guide' }} &darr;</button>
              </div>

              <!-- the visual guide for look-alike pairs: under the predictions on phones, in its own wide area elsewhere -->
              <div v-if="activeConfirmarMatch" ref="guideArea" class="area-guide">
                <ConfirmarVisualCard :match="activeConfirmarMatch" :user-photo-src="active.previewUrl || ''"
                  @select-card="(id) => onGuideCard(active, id)" @select-side="(sd) => onGuideSide(active, sd)"
                  @select-guide="(id) => onGuidePair(active, id)" />
              </div>

              <div class="area-where">
                <AILocationChips :key="active.id" :suggest="active.suggest" :loc="active.loc" :exif-gps="active.exifGps"
                  :country-options="countryOptions" :status="active.priorStatus"
                  @any="resetLocation(active)" @suggest="(s) => applySuggestion(active, s)"
                  @set-country="(v) => setCountry(active, v)" @set-region="(v) => setRegion(active, v)"
                  @set-pin="(p) => setPin(active, p)" @use-exif="useExif(active)" />
              </div>
            </div>
          </template>
        </div>
      </div>
    </section>

    <AIIdAboutCard />
  </div>
</template>

<style scoped>
.dropzone { border: 2px dashed var(--wg-line-strong); border-radius: 8px; padding: 1.25rem 1rem; text-align: center; cursor: pointer; transition: border-color .15s, background .15s; }
.dropzone:hover, .dropzone.over { border-color: #0d6efd; background: var(--wg-chip-bg); }
.hint-touch { display: none; }
@media (hover: none) and (pointer: coarse) {
  .hint-pointer { display: none; }
  .hint-touch { display: inline; }
}
.preview-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 110px)); gap: 0.5rem; }
.preview { position: relative; border: 1px solid var(--wg-line); border-radius: 6px; overflow: hidden; background: var(--wg-card-2); }
.preview.invalid { border-color: #dc3545; }
.preview img { width: 100%; height: 84px; object-fit: cover; display: block; }
.preview .rm { position: absolute; top: 2px; right: 2px; display: flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: none; border-radius: 50%; background: rgba(0,0,0,.6); color: #fff; line-height: 1; cursor: pointer; }
/* the cross is drawn, not text, so no invisible glyph sits in the button */
.preview .rm::before { content: "\00d7"; font-size: 1rem; line-height: 1; }
.dropzone.compact { display: flex; align-items: center; justify-content: center; gap: .6rem; flex-wrap: wrap; padding: .5rem 1rem; }
/* after a run: one row that scrolls sideways, so 5 to 10 photos never stack into tall rows on a phone */
.preview-grid.small { display: flex; flex: 1 1 auto; min-width: 0; max-width: 100%; overflow-x: auto; gap: 0.45rem; padding: 2px 2px 4px; -webkit-overflow-scrolling: touch; scrollbar-width: thin; }
.preview-grid.small .preview { flex: 0 0 auto; width: 56px; }
.preview-grid.small .preview img { height: 48px; }
.preview-grid.small .preview .rm { width: 20px; height: 20px; font-size: .8rem; }
/* touch: the remove button is a real 44 x 44 px target in the thumbnail's corner (a
   22 px dark circle inside), so it never spills onto the next thumbnail or gets clipped */
@media (pointer: coarse) {
  .preview-grid.small { gap: .5rem; }
  .preview-grid.small .preview { width: 72px; flex: 0 0 72px; }
  .preview-grid.small .preview img { height: 54px; }
  .preview .rm, .preview-grid.small .preview .rm { top: 0; right: 0; width: 44px; height: 44px; display: flex; align-items: flex-start; justify-content: flex-end; padding: 3px; border-radius: 0; background: transparent; color: transparent; font-size: 0; }
  .preview .rm::before { content: "\00d7"; display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%; background: rgba(0,0,0,.6); color: #fff; font-size: .95rem; line-height: 1; }
  .preview .rm:active::before { background: rgba(0,0,0,.8); }
}
.identify-btn { min-width: 12rem; }
.life-note { font-size: .78rem; color: var(--wg-text-2); background: var(--wg-hover); border: 1px solid var(--wg-line-strong); border-radius: 6px; padding: .35rem .55rem; margin-bottom: .45rem; }
.low-conf { font-size: .78rem; color: var(--wg-warn-text); background: var(--wg-warn-bg); border: 1px solid var(--wg-warn-border); border-radius: 6px; padding: .35rem .55rem; margin-bottom: .45rem; }
.col-title { font-size: .72rem; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--wg-muted); margin-bottom: .35rem; }
.preds-head { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: .6rem; }
.preds-note { font-size: .75rem; color: var(--wg-muted); margin-bottom: .35rem; }

/* Top match: calibrated confidence of the top species, boxed with a coloured edge */
/* caterpillar, pupa or egg card: the Top match box language (facts-box fill, coloured outline and left bar),
   but a static box, so no hover lift; green = a rank cleared its calibrated cutoff, amber = no family, grey = egg */
.imm-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: .75rem; margin-bottom: .75rem;
  padding: .6rem .8rem .6rem .75rem; color: var(--wg-text-strong); background: var(--wg-card-2);
  border: 1px solid var(--wg-top-accent); border-left: 5px solid var(--wg-top-accent); border-radius: 8px; }
.imm-card.imm-abstain { grid-template-columns: minmax(0, 1fr); border-color: var(--wg-uncertain-accent); }
.imm-card.imm-egg { grid-template-columns: minmax(0, 1fr); border-color: var(--wg-guide-accent); }
.imm-main { display: flex; flex-direction: column; min-width: 0; }
.imm-head { display: flex; flex-wrap: nowrap; align-items: center; gap: .45rem; min-width: 0; white-space: nowrap; }
.imm-badge { padding: .05rem .45rem; border-radius: 4px; background: var(--wg-top-accent); color: var(--wg-card-2); font-size: .68rem; font-weight: 700;
  text-transform: uppercase; letter-spacing: .05em; white-space: nowrap; }
.imm-abstain .imm-badge { background: var(--wg-uncertain-accent); }
.imm-egg .imm-badge { background: var(--wg-guide-accent); }
.imm-rank { font-size: .68rem; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--wg-muted); }
.imm-flag { padding: 0 .4rem; border: 1px solid var(--wg-uncertain-accent); border-radius: 4px; font-size: .68rem; font-weight: 700;
  text-transform: uppercase; letter-spacing: .03em; color: var(--wg-uncertain-text); }
.imm-path { display: flex; flex-wrap: wrap; align-items: center; gap: .1rem .3rem; margin-top: .3rem; font-size: .8rem; color: var(--wg-text-2); }
.imm-step { display: inline-flex; align-items: center; gap: .2rem; white-space: nowrap; }
.imm-step svg { flex: 0 0 auto; fill: none; stroke: var(--wg-top-accent); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.imm-step-pct { color: var(--wg-muted); font-variant-numeric: tabular-nums; }
.imm-sep { margin-right: .1rem; color: var(--wg-muted); }
.imm-name { margin-top: .15rem; font-size: 1.12rem; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
.imm-score { display: flex; flex-direction: column; align-items: flex-end; text-align: right; }
.imm-pct { font-size: 1.9rem; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; color: var(--wg-top-text); }
.imm-cal { margin-top: .2rem; font-size: .68rem; color: var(--wg-muted); white-space: nowrap; }
.imm-text { margin: .3rem 0 0; font-size: .85rem; line-height: 1.4; color: var(--wg-text-2); }
.imm-abstain .imm-text, .imm-egg .imm-text { color: var(--wg-text-strong); }
.imm-alts { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: .3rem .35rem; margin-top: .45rem; padding-top: .4rem;
  border-top: 1px solid var(--wg-line-strong); }
.imm-alts-lbl { margin-right: .1rem; font-size: .72rem; font-weight: 600; color: var(--wg-muted); }
.imm-alt { display: inline-flex; align-items: baseline; gap: .3rem; max-width: 100%; padding: .1rem .45rem; border: 1px solid var(--wg-card-border);
  border-radius: 5px; background: var(--wg-card); font-size: .8rem; overflow-wrap: anywhere; }
.imm-alt-fam { font-size: .72rem; color: var(--wg-muted); }
.imm-alt-pct { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--wg-text-2); }
/* phones: card, your photo, the adult disclosure; wider screens: card and disclosure on the left, your photo on the right */
.imm-layout { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-areas: "card" "photo" "toggle"; column-gap: 1.25rem; max-width: 1180px; }
.imm-layout.adult-open { grid-template-areas: "card" "toggle"; max-width: 720px; }
.imm-layout > .imm-card { grid-area: card; }
.imm-layout > .imm-adult-ref { grid-area: toggle; align-self: start; }
.imm-photo { grid-area: photo; min-width: 0; margin: 0 0 .75rem; }
.imm-photo .col-title { margin-bottom: .35rem; }
.imm-photo-btn { display: block; width: 100%; padding: 0; overflow: hidden; background: var(--wg-card-2); border: 1px solid var(--wg-card-border);
  border-radius: 8px; cursor: zoom-in; }
.imm-photo-btn img { display: block; width: 100%; max-height: 60vh; object-fit: contain; transition: transform .2s ease; }
.imm-photo-btn:hover img { transform: scale(1.03); }
@media (min-width: 768px) {
  .imm-layout { grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); grid-template-areas: "card photo" "toggle photo"; grid-template-rows: auto 1fr; }
  .imm-layout.adult-open { grid-template-columns: minmax(0, 1fr); grid-template-areas: "card" "toggle"; grid-template-rows: auto; }
  .imm-photo-btn img { max-height: 460px; }
}
/* the folded adult wing output: one boxed row that lifts on hover and turns its chevron when open */
.imm-adult-ref { display: flex; align-items: center; flex-wrap: wrap; gap: .1rem .6rem; width: 100%; max-width: 720px; margin-bottom: .75rem;
  padding: .5rem .8rem; text-align: left; color: var(--wg-text-strong); background: var(--wg-card); border: 1px solid var(--wg-card-border);
  border-radius: 8px; cursor: pointer; transition: transform .12s ease, box-shadow .12s ease; }
.imm-adult-ref:hover { transform: translateY(-1px); box-shadow: 0 4px 12px var(--wg-shadow); }
.imm-adult-ref:active { transform: translateY(0) scale(.99); box-shadow: none; }
.imm-adult-lbl { font-size: .85rem; font-weight: 600; }
.imm-adult-note { flex: 1 1 auto; font-size: .78rem; color: var(--wg-muted); }
.imm-adult-chev { flex: 0 0 auto; margin-left: auto; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
  transform: rotate(-90deg); transition: transform .15s ease; }
.imm-adult-ref[aria-expanded="true"] .imm-adult-chev { transform: none; }
@media (pointer: coarse) { .imm-adult-ref { min-height: 44px; } }
.top-match { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: .75rem; width: 100%; padding: .6rem .8rem .6rem .75rem; text-align: left; color: var(--wg-text-strong); background: var(--wg-card-2); border: 1px solid var(--wg-top-accent); border-left: 5px solid var(--wg-top-accent); border-radius: 8px; cursor: pointer; transition: transform .12s ease, box-shadow .12s ease; }
.top-match:hover { transform: translateY(-1px); box-shadow: 0 4px 12px var(--wg-shadow); }
.top-match:active { transform: translateY(0) scale(.99); box-shadow: none; }
.top-match.uncertain { border-color: var(--wg-uncertain-accent); }
.tm-main { display: flex; flex-direction: column; min-width: 0; }
.tm-lbl { display: flex; flex-wrap: wrap; align-items: center; gap: .15rem .4rem; white-space: nowrap; font-size: .68rem; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--wg-muted); }
.tm-flag { padding: 0 .4rem; border: 1px solid var(--wg-uncertain-accent); border-radius: 4px; color: var(--wg-uncertain-text); letter-spacing: .03em; }
.tm-species { font-size: 1.12rem; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
.tm-subsp { margin-top: .15rem; font-size: .82rem; color: var(--wg-text-2); line-height: 1.3; overflow-wrap: anywhere; }
.tm-genus { margin-top: .15rem; font-size: .82rem; color: var(--wg-text-3); }
.tm-score { display: flex; flex-direction: column; align-items: flex-end; text-align: right; }
.tm-pct { font-size: 1.9rem; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; color: var(--wg-top-text); }
.top-match.uncertain .tm-pct { color: var(--wg-uncertain-text); }
.tm-cal { margin-top: .2rem; font-size: .68rem; color: var(--wg-muted); white-space: nowrap; }
.tm-hint { grid-column: 1 / -1; margin-top: .4rem; padding-top: .35rem; border-top: 1px solid var(--wg-line-strong); font-size: .8rem; color: var(--wg-uncertain-text); }
@media (prefers-reduced-motion: reduce) { .top-match, .top-match:hover, .top-match:active { transition: none; transform: none; } }
.cal-tag { font-size: .62rem; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; color: var(--wg-top-text); border: 1px solid var(--wg-top-accent); border-radius: 3px; padding: 0 3px; vertical-align: 1px; }
.area-preds .btn.guide-jump { display: none; margin-top: .6rem; }

/* photo tabs */
.photo-tabs { display: flex; gap: .5rem; overflow-x: auto; padding: 2px 4px .5rem; scroll-padding-inline: .5rem; -webkit-overflow-scrolling: touch; }
@media (pointer: coarse) { .photo-tab { min-height: 44px; } }
.photo-tab { display: flex; align-items: center; gap: .5rem; flex: 0 0 auto; max-width: 260px; padding: .3rem .6rem .3rem .3rem; border: 1px solid var(--bs-border-color); border-radius: 8px; background: var(--wg-card); color: inherit; text-align: left; cursor: pointer; }
.photo-tab:hover { border-color: var(--wg-faint); }
.photo-tab.active { border-color: #16a34a; box-shadow: 0 0 0 1px #16a34a; background: var(--wg-sel-bg); }
.photo-tab img { width: 44px; height: 44px; object-fit: cover; border-radius: 5px; flex: 0 0 auto; }
.pt-text { display: flex; flex-direction: column; min-width: 0; font-size: .75rem; }
.pt-name { color: var(--wg-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-top { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* results grid. The page order is the phone order: top match, the pair, predictions,
   guide, where taken (so keyboard focus follows what is on screen). */
.res-grid { display: grid; grid-template-columns: minmax(0, 1fr); column-gap: 1.25rem;
  grid-template-areas: "top" "cmp" "preds" "guide" "where"; }
.area-top { grid-area: top; min-width: 0; }
.area-preds { grid-area: preds; min-width: 0; margin-top: 1rem; }
.area-where { grid-area: where; min-width: 0; margin-top: 1rem; }
.area-cmp { grid-area: cmp; min-width: 0; }
.cmp-sticky { scroll-margin-top: 64px; }
.area-guide { grid-area: guide; min-width: 0; width: 100%; max-width: 860px; margin-top: 1rem; scroll-margin-top: 70px; }
.top-match { margin-bottom: .75rem; }
/* tablets: top match over the pair, then predictions beside where taken; with a guide,
   predictions, guide and where taken stack in page order, so focus never jumps back up */
@media (min-width: 768px) {
  .res-grid { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    grid-template-areas: "top top" "cmp cmp" "preds where"; }
  .res-grid.has-guide { grid-template-areas: "top top" "cmp cmp" "preds preds" "guide guide" "where where"; }
  .res-grid.has-guide .area-guide { justify-self: center; }
  .area-preds, .area-where { margin-top: 1.1rem; }
  .area-preds .btn.guide-jump { display: inline-flex; }
}
/* computers: top match, predictions and where taken stacked on the left; the pair spans
   all three rows on the right, so its cell is as tall as the left column and the pair
   stays pinned (sticky) while a long candidate list scrolls; the guide below both */
@media (min-width: 1200px) {
  .res-grid { grid-template-columns: minmax(300px, .9fr) minmax(0, 2.15fr);
    grid-template-areas: "top cmp" "preds cmp" "where cmp"; grid-template-rows: auto auto minmax(0, 1fr); }
  .res-grid.has-guide { grid-template-areas: "top cmp" "preds cmp" "where cmp" "guide guide"; grid-template-rows: auto auto minmax(0, 1fr) auto; }
  .area-top .top-match { margin-bottom: .5rem; }
  .area-cmp { align-self: stretch; }
  .cmp-sticky { position: sticky; top: 70px; }
  .res-grid.has-guide .area-guide { justify-self: center; align-self: start; margin-top: 1.5rem; }
}

/* under your photo: which part of the photo the model reads */
.mask-row { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .4rem; }
.mask-lbl { font-size: .75rem; color: var(--wg-muted); }
.mask-btn { padding: 0; font-size: .75rem; text-align: left; }
.mask-note { display: block; font-size: .75rem; color: var(--wg-muted); }
/* one detected crop: what the model reads, then the switch (link-styled), on one line where it fits */
.mask-one { display: flex; flex-wrap: wrap; align-items: center; column-gap: .3rem; padding: 0; border: 0; background: none; text-align: left;
  font-size: .75rem; line-height: 1.5; color: inherit; }
.mask-one:disabled { opacity: .65; }
.mask-state { display: inline-flex; align-items: center; gap: .2rem; color: var(--wg-muted); font-weight: 600; }
.mask-state.on { color: var(--wg-text-strong); }
.mask-state svg { fill: none; stroke: #16a34a; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.mask-sep { color: var(--wg-muted); }
.mask-act { color: var(--bs-link-color); text-decoration: underline; }
.mask-one:not(:disabled):hover .mask-act { color: var(--bs-link-hover-color); }
/* phones: the narrow photo column puts the switch under the status, so no dangling dot */
@media (max-width: 767.98px) { .mask-sep { display: none; } .mask-one { flex-direction: column; align-items: flex-start; justify-content: center; } }
.mask-ctl { display: inline-flex; flex-wrap: wrap; border: 1px solid var(--wg-control-border); border-radius: 6px; overflow: hidden; background: var(--wg-card); }
.mask-opt { min-height: 30px; min-width: 30px; padding: 0 .5rem; border: 0; background: transparent; color: var(--wg-text-strong); font-size: .75rem; font-weight: 600; }
.mask-opt + .mask-opt { border-left: 1px solid var(--wg-control-border); }
.mask-opt:hover { background: var(--wg-chip-bg); color: var(--wg-chip-text); }
.mask-opt.on { background: var(--wg-sel-bg); color: var(--wg-text-strong); box-shadow: inset 0 0 0 1px #16a34a; }
.mask-opt:focus-visible { outline-offset: -4px; }
/* phones: the photo column is narrow, so the choices wrap as separate pills instead of a broken box */
@media (max-width: 767.98px) {
  .mask-ctl { gap: 4px; border: 0; border-radius: 0; overflow: visible; background: transparent; }
  .mask-opt { border: 1px solid var(--wg-control-border); border-radius: 6px; background: var(--wg-card); }
  .mask-opt + .mask-opt { border-left: 1px solid var(--wg-control-border); }
}
/* touch: every control here is a 44 px target */
@media (pointer: coarse) {
  .mask-btn { display: inline-flex; align-items: center; min-height: 44px; }
  .mask-one { min-height: 44px; }
  .mask-opt { min-height: 44px; min-width: 44px; }
  .clear-btn { display: inline-flex; align-items: center; min-height: 44px; }
}

.drop-overlay { position: fixed; inset: 0; z-index: 1080; background: rgba(13,110,253,.12); backdrop-filter: blur(1px); display: flex; align-items: center; justify-content: center; pointer-events: none; }
.drop-overlay-inner { border: 3px dashed #0d6efd; border-radius: 16px; padding: 2rem 3rem; background: var(--wg-card); color: #0d6efd; font-weight: 600; font-size: 1.1rem; box-shadow: 0 8px 30px rgba(0,0,0,.15); }
</style>
