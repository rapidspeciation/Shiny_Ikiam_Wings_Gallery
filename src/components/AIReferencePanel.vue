<script setup>
// Reference panel for the selected taxon (genus, species or subspecies), used by
// the AI Identifier and the Collection compare drawer: header with name +
// probability and the guide links (BoA, Sangay, Noreste, Cotacachi, once per
// taxon), then tabs [Field photos] [Museum]. A genus shows a few photos of each
// of its top species (`members`), labelled by species. Field photos come
// from iNaturalist (research grade; the prebuilt index first, place-filtered when a country is chosen);
// Museum reuses referencesFor() (Sanger collection first, GBIF fallback) with
// zoom-to-wings boxes. One large image with prev/next (arrow keys, swipe) and a
// thumbnail strip.
// Compare mode (`user` given, AI Identifier): the user's photo and the reference photo
// side by side in two matching frames, always on screen. Either photo (or its zoom
// button) opens the shared lightbox with [your photo, ...reference photos]. Several
// detected wings show as numbered outlines on the user's photo. The Field / Museum
// switch, guide links and place filter sit under the pair (computers: under the
// reference caption). A source with no photo left shows why, never a blank frame.
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import AIPhotoView from './AIPhotoView.vue'
import CropImg from './CropImg.vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { referencesFor } from '../utils/aiReference.js'
import { fieldPhotos, inatSearchUrl, isSubspecies } from '../utils/inatPhotos.js'
import { getBoxes, getLinks, SOURCE_KEYS, SOURCE_LABELS, SOURCE_FULL_NAMES } from '../composables/useCurationData.js'
import { fmtPct, subspeciesEpithet } from '../utils/aiCandidates.js'
import { fallbackToDirect, unproxiedUrl, nextFallbackUrl, notifyTierLoaded } from '../utils/imageProxy.js'
import { photoKey, visiblePhotos, clampIndex, refTileState, sourceLabel } from '../utils/refPhotos.js'
import { loadTaxonNames, taxonNamesVersion, formerlyText } from '../utils/taxonNames.js'

const props = defineProps({
  taxon: { type: String, default: '' },
  preferredSubspecies: { type: String, default: '' }, // predicted subspecies to show first when a species is selected
  prob: { type: Number, default: null },
  calibrated: { type: Boolean, default: false }, // prob is the calibrated confidence (AI Identifier top match)
  country: { type: String, default: '' },   // '' = any place
  compact: { type: Boolean, default: false }, // bottom-sheet variant (smaller image)
  members: { type: Array, default: () => [] }, // genus selection: its top species
  formerNames: { type: Boolean, default: false }, // header adds "formerly <old name>" (AI Identifier)
  // compare mode: the user's photo { src, alt, box, framed, loading, marks }
  // (box: the wings to frame on, or null; framed: "Zoom to wings" on; marks: numbered wing outlines)
  user: { type: Object, default: null },
  compared: { type: Boolean, default: false },  // showing a candidate other than the top match
})
const emit = defineEmits(['frame', 'mask'])   // compare mode: the user's "Zoom to wings" button, a numbered wing outline

const MUSEUM_MAX = 16
const PER_MEMBER = 4   // genus mode: photos per species
const tab = ref('field')
const index = ref(0)
const field = ref({ state: 'idle', photos: [] })
const museum = ref({ state: 'idle', photos: [] })
const links = ref([])
const heroBoxes = ref([])
const allPlaces = ref(false)
const broken = ref(new Set())   // image URLs that failed to load (e.g. blocked by the host)
let token = 0
let fieldSeq = 0
let fieldTimer = null

// "formerly Agraulis vanillae" for a taxon the AI Identifier shows under its corrected name
const namesVersion = ref(taxonNamesVersion())
loadTaxonNames().then(() => { namesVersion.value = taxonNamesVersion() })
const formerly = computed(() => {
  void namesVersion.value
  return props.formerNames && !isGenus.value ? formerlyText(props.taxon) : ''
})

const place = computed(() => (allPlaces.value ? '' : props.country))
const photos = computed(() => visiblePhotos(tab.value === 'field' ? field.value.photos : museum.value.photos, broken.value))
function markBroken(p) { broken.value = new Set(broken.value).add(photoKey(p)) }
// a failed photo drops out of the list: stay on a photo that still exists (the last one fails: step back)
const current = computed(() => photos.value[clampIndex(index.value, photos.value.length)] || null)
watch(() => photos.value.length, (n) => { index.value = clampIndex(index.value, n) })
// Large image failed through the proxy: retry the original URL once, else hide it.
// compare mode: a captioned "Loading photo…" over the reference frame until its image arrives
const heroLoaded = ref(false)
watch(() => current.value?.url, () => { heroLoaded.value = false })
watch(heroLoaded, (ok) => { if (ok) notifyTierLoaded(current.value?.url) })
function onHeroError() {
  heroLoaded.value = false
  const p = current.value
  if (!p) return
  if (p.source === 'sanger' && p.originalUrl) {
    const next = nextFallbackUrl(p.originalUrl, p.url, { width: 800 })
    if (next.url && next.url !== p.url) { p.url = next.url; return }
    markBroken(p)
    return
  }
  const direct = unproxiedUrl(p.url)
  if (direct && direct !== p.url) p.url = direct
  else markBroken(p)
}
function onThumbError(e, p) {
  if (p.source === 'sanger' && p.originalUrl) {
    const failedSrc = e?.target?.currentSrc || e?.target?.getAttribute?.('src') || p.thumb || p.url
    const next = nextFallbackUrl(p.originalUrl, failedSrc, { width: 400 })
    if (next.url && next.url !== failedSrc) {
      if (e?.target) e.target.src = next.url
      p.thumb = next.url
      return
    }
    markBroken(p)
    return
  }
  if (!fallbackToDirect(e)) markBroken(p)
}
const count = (s) => (s.state === 'ready' || s.state === 'empty'
  ? String(visiblePhotos(s.photos, broken.value).length) : '…')
// compare mode: the switch labels ("Museum" while loading, "Museum (12)" once loaded),
// what the reference frame shows, and the other source to offer when this one has nothing
const setOf = (k) => (k === 'field' ? field.value : museum.value)
const shown = (k) => visiblePhotos(setOf(k).photos, broken.value).length
const srcLabel = (k) => sourceLabel(k === 'field' ? 'Field photos' : 'Museum', setOf(k), shown(k))
const refState = computed(() => refTileState(setOf(tab.value), photos.value.length))
const altTab = computed(() => (tab.value === 'field' ? 'museum' : 'field'))
const altCount = computed(() => (setOf(altTab.value).state === 'ready' ? shown(altTab.value) : 0))

// Genus mode: when the taxon is a genus with known member species.
const groupMembers = computed(() => (isGenus.value ? props.members.slice(0, 3) : []))
const isGenus = computed(() => !!props.taxon && props.taxon.trim().split(/\s+/).length === 1)
const tag = (photos, group) => photos.slice(0, PER_MEMBER).map((p) => ({ ...p, group }))

async function loadField(t, my, fSeq) {
  field.value = { state: 'loading', photos: [] }
  try {
    if (groupMembers.value.length) {
      const all = await Promise.all(groupMembers.value.map((m) => fieldPhotos(m, { country: place.value, priority: true })
        .then((r) => ({ ...r, photos: tag(r.photos, m) })).catch(() => ({ photos: [] }))))
      if (my !== token || fSeq !== fieldSeq) return
      const photos = all.flatMap((r) => r.photos)
      field.value = { state: photos.length ? 'ready' : 'empty', photos, genus: true,
        placeFallback: all.some((r) => r.placeFallback) && !all.some((r) => r.photos.length && !r.placeFallback) }
      return
    }
    const r = await fieldPhotos(t, { country: place.value, priority: true, preferredSubspecies: props.preferredSubspecies })
    if (my !== token || fSeq !== fieldSeq) return
    field.value = { state: r.photos.length ? 'ready' : 'empty', ...r }
  } catch {
    if (my === token && fSeq === fieldSeq) field.value = { state: 'error', photos: [] }
  }
}
async function loadMuseum(t, my) {
  museum.value = { state: 'loading', photos: [] }
  try {
    if (groupMembers.value.length) {
      const all = await Promise.all(groupMembers.value.map((m) => referencesFor(m, PER_MEMBER)
        .then((r) => ({ ...r, photos: tag(r.photos, m) })).catch(() => ({ photos: [] }))))
      if (my !== token) return
      const photos = all.flatMap((r) => r.photos)
      museum.value = { state: photos.length ? 'ready' : 'empty', photos, genus: true, source: 'mixed', level: 'species' }
      return
    }
    const r = await referencesFor(t, MUSEUM_MAX, { preferredSubspecies: props.preferredSubspecies })
    if (my !== token) return
    museum.value = { state: r.photos.length ? 'ready' : 'empty', ...r }
  } catch {
    if (my === token) museum.value = { state: 'empty', photos: [], source: 'none', level: 'none' }
  }
}
async function loadLinks(t, my) {
  const m = await getLinks(t).catch(() => ({}))
  if (my === token) links.value = SOURCE_KEYS.filter((s) => m?.[s]).map((s) => ({ src: s, url: m[s] }))
}

function reload() {
  const t = props.taxon
  const my = ++token
  const fSeq = ++fieldSeq
  index.value = 0
  links.value = []
  if (fieldTimer) { clearTimeout(fieldTimer); fieldTimer = null }
  if (!t) { field.value = { state: 'idle', photos: [] }; museum.value = { state: 'idle', photos: [] }; return }
  loadMuseum(t, my)
  loadLinks(t, my)
  // short debounce so arrowing through the list does not queue a request per row
  field.value = { state: 'loading', photos: [] }
  fieldTimer = setTimeout(() => { fieldTimer = null; loadField(t, my, fSeq) }, 250)
}
watch(() => [props.taxon, props.preferredSubspecies, groupMembers.value.join('|')].join('#'), reload, { immediate: true })
watch(() => props.country, () => { allPlaces.value = false })
watch(place, () => {
  if (!props.taxon) return
  if (fieldTimer) { clearTimeout(fieldTimer); fieldTimer = null }
  index.value = 0
  loadField(props.taxon, token, ++fieldSeq)
})
watch(tab, () => { index.value = 0 })
onBeforeUnmount(() => { if (fieldTimer) clearTimeout(fieldTimer) })

// Sanger photos carry a wing_boxes key -> "zoom to wings" on the museum hero.
watch(current, async (p) => {
  heroBoxes.value = []
  if (tab.value === 'museum' && p?.boxKey) {
    try { const b = await getBoxes(p.boxKey); if (current.value === p) heroBoxes.value = b || [] } catch { /* none */ }
  }
})

function step(d) {
  const n = photos.value.length
  if (!n) return
  index.value = Math.max(0, Math.min(n - 1, index.value + d))
}
// ---- compare mode: lightbox with the user's photo first, then the reference photos ----
const { openLightbox } = usePhotoLightbox()
const { zoomWings } = useGlobalGalleryOptions()
const capFor = (p) => [p.group || p.taxon || props.taxon, tab.value === 'field' ? p.place : p.caption].filter(Boolean).join(' · ')
function zoom(i) {
  if (!props.user?.src) return
  const refs = photos.value.map((p, k) => ({ src: p.url, alt: altFor(p, k), caption: capFor(p) }))
  openLightbox({ photos: [{ src: props.user.src, alt: props.user.alt || 'Your photo', caption: 'Your photo' }, ...refs], index: i })
}
let swipedAt = 0
function onHeroClick() { if (Date.now() - swipedAt > 400) zoom(index.value + 1) }
// museum photo: its wings, framed while "Zoom to wings" is on (starts from the navbar
// preference, then the button on the reference photo switches it here)
const refFramed = ref(zoomWings.value)
watch(zoomWings, (v) => { refFramed.value = v })
const refZoomable = ref(false)   // CropImg: framing on the wings changes the view
const userZoomable = ref(false)
const heroBox = computed(() => {
  if (tab.value !== 'museum' || !heroBoxes.value.length) return null
  const bs = heroBoxes.value.map((b) => b.box || b).filter((b) => Array.isArray(b) && b.length === 4)
  if (!bs.length) return null
  return [Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))]
})

// compare mode: the arrows, arrow keys and swipes go round, so both arrows always show
function stepWrap(d) {
  const n = photos.value.length
  if (n > 1) index.value = (clampIndex(index.value, n) + d + n) % n
}
const move = (d) => (props.user ? stepWrap(d) : step(d))
// classic panel: on the whole panel; compare mode: only on the reference photo and its strip
function onKey(e) {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName)) return
  if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); move(1) }
}
// swipe left/right on the large image (phones)
let touch = null
function onTouchStart(e) { const t = e.changedTouches[0]; touch = { x: t.clientX, y: t.clientY } }
function onTouchEnd(e) {
  if (!touch) return
  const t = e.changedTouches[0]
  const dx = t.clientX - touch.x, dy = t.clientY - touch.y
  touch = null
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { swipedAt = Date.now(); move(dx < 0 ? 1 : -1) }
}
defineExpose({ step })

const isSub = computed(() => isSubspecies(props.taxon))
const subspeciesCaption = (p) => (isSub.value || !p || p.group ? '' : (p.level === 'subspecies' && isSubspecies(p.taxon) ? subspeciesEpithet(p.taxon) : ''))
const museumNote = computed(() => {
  const m = museum.value
  if (m.state !== 'ready') return ''
  if (m.genus) return `A few specimens of each top species in ${props.taxon}.`
  const src = m.source === 'sanger' ? 'Sanger / Ikiam collection' : m.source === 'gbif' ? 'GBIF museum and other records' : ''
  const lvl = isSub.value && m.level === 'species' ? 'No museum photos for this subspecies; showing the species. ' : ''
  const as = m.recordedAs?.length ? `. Includes records under ${m.recordedAs.join(', ')}.` : ''
  return lvl + src + as
})
const altFor = (p, i) => (tab.value === 'field'
  ? `Field photo ${i + 1} of ${photos.value.length} of ${p.taxon || p.group || props.taxon}${p.place ? `, ${p.place}` : ''}`
  : `Museum photo ${i + 1} of ${photos.value.length} of ${p.taxon || p.group || props.taxon}: ${p.caption || ''}`)
</script>

<template>
  <!-- compare mode: the user's photo beside the reference photo, two matching frames -->
  <section v-if="user" class="ref-panel cmp" aria-label="Your photo beside reference photos" data-testid="inline-compare">
    <div class="cmp-grid">
      <figure class="cmp-col" data-testid="compare-user">
        <div class="cmp-head"><span class="cmp-lbl">Your photo</span></div>
        <div class="cmp-tile user" :class="{ marked: user.marks?.length > 0 }">
          <CropImg :key="user.src" :src="user.src" :alt="user.alt || 'Your photo'" :box="user.box || null" :zoomed="user.framed !== false"
            fit="contain" :marks="user.marks || []" @zoomable="(z) => (userZoomable = z)" @mark="(i) => emit('mask', i)" />
          <!-- the photo opens the lightbox; the numbered wing outlines sit above it -->
          <button type="button" class="cmp-hit" tabindex="-1" aria-label="Open your photo full size" @click="zoom(0)"></button>
          <!-- "Zoom to wings": frame the photo on the wings the model reads, or show all of it (view only) -->
          <button v-if="user.box && userZoomable" type="button" class="ov-btn ov-frame" :aria-pressed="user.framed !== false"
            aria-label="Zoom to wings" :title="user.framed !== false ? 'Show the whole photo' : 'Zoom to wings'" data-testid="zoom-to-wings" @click="emit('frame')">
            <span class="dot">
              <svg v-if="user.framed !== false" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5" /></svg>
              <svg v-else viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /><circle cx="12" cy="12" r="2.5" /></svg>
            </span>
          </button>
          <button type="button" class="ov-btn ov-zoom" aria-label="Open your photo full size" title="Full size"
            data-testid="zoom-user-photo" @click="zoom(0)">
            <span class="dot"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21M10.5 7.5v6M7.5 10.5h6" /></svg></span>
          </button>
          <div v-if="user.loading" class="cmp-busy" role="status"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Identifying…</div>
        </div>
        <figcaption class="cmp-cap"><slot name="user-caption" /></figcaption>
      </figure>

      <figure class="cmp-col" data-testid="compare-ref">
        <div class="cmp-head">
          <span class="cmp-taxon" :class="{ compared }" data-testid="compare-ref-taxon"><em>{{ taxon || 'No taxon selected' }}</em> <span v-if="compared && prob != null" class="cmp-pct">{{ fmtPct(prob) }}</span></span>
        </div>
        <!-- Left / Right step the photos only here and on the strip, not on the switches or links -->
        <div class="cmp-tile ref" @keydown="onKey" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
          <div v-if="refState === 'loading'" class="cmp-empty" role="status">
            <span class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            <span>Loading {{ tab === 'field' ? 'field' : 'museum' }} photos…</span>
          </div>
          <!-- nothing to show (none found, or every photo failed to load): say so, offer the other source -->
          <div v-else-if="refState !== 'photo'" class="cmp-empty" role="status" data-testid="ref-unavailable">
            <span class="cmp-empty-msg">{{ refState === 'error' ? 'Could not load field photos.' : tab === 'field' ? 'No field photos available.' : 'No museum photos available.' }}</span>
            <button v-if="altCount" type="button" class="cmp-alt-btn" data-testid="ref-switch-alt" @click="tab = altTab">
              {{ altTab === 'museum' ? 'Show museum photos' : 'Show field photos' }} ({{ altCount }})</button>
            <a v-if="tab === 'field' && taxon" :href="inatSearchUrl(taxon)" target="_blank" rel="noopener noreferrer" class="cmp-link">Search iNaturalist ↗&#xFE0E;</a>
          </div>
          <template v-else-if="current">
            <button type="button" class="cmp-hit" tabindex="-1" @click="onHeroClick">
              <CropImg :key="current.url" :src="current.url" :alt="altFor(current, index)" :box="heroBox" :zoomed="refFramed"
                :fit="tab === 'field' ? 'cover' : 'contain'" @zoomable="(z) => (refZoomable = z)" @load="heroLoaded = true" @error="onHeroError" />
            </button>
            <div v-if="!heroLoaded" class="cmp-loading" role="status" data-testid="ref-img-loading">
              <span class="spinner-border spinner-border-sm" aria-hidden="true"></span> Loading photo…</div>
            <span v-if="photos.length > 1" class="counter" aria-live="polite">{{ index + 1 }} / {{ photos.length }}</span>
            <button v-if="photos.length > 1" type="button" class="ov-btn ov-prev" aria-label="Previous photo" @click="stepWrap(-1)">
              <span class="dot"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></span>
            </button>
            <button v-if="photos.length > 1" type="button" class="ov-btn ov-next" aria-label="Next photo" @click="stepWrap(1)">
              <span class="dot"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></span>
            </button>
            <!-- museum photos with wing boxes: their own "Zoom to wings" -->
            <button v-if="heroBox && refZoomable" type="button" class="ov-btn ov-frame" :aria-pressed="refFramed"
              aria-label="Zoom to wings" :title="refFramed ? 'Show the whole photo' : 'Zoom to wings'" data-testid="toggle-ref-frame" @click="refFramed = !refFramed">
              <span class="dot">
                <svg v-if="refFramed" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5" /></svg>
                <svg v-else viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /><circle cx="12" cy="12" r="2.5" /></svg>
              </span>
            </button>
            <button v-if="heroLoaded" type="button" class="ov-btn ov-zoom" aria-label="Open the reference photo full size" title="Full size"
              data-testid="zoom-ref-photo" @click="zoom(index + 1)">
              <span class="dot"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21M10.5 7.5v6M7.5 10.5h6" /></svg></span>
            </button>
          </template>
        </div>
        <figcaption class="cmp-cap">
          <p v-if="current" class="cmp-credit">
            <span class="cmp-credit-txt">
              <em v-if="current.group" class="cap-group">{{ current.group }}</em>
              <span v-if="subspeciesCaption(current)" class="cap-subsp" data-testid="ref-subspecies">Subspecies <em>{{ subspeciesCaption(current) }}</em></span>
              <template v-if="tab === 'field'">
                <span v-if="current.place" class="cap-place">{{ current.place }}</span>
                <span v-if="current.observer" class="cap-by">Photo: {{ current.observer }}</span>
              </template>
              <template v-else>
                <span v-if="current.caption" class="cap-place">{{ current.caption }}</span>
                <span v-if="current.credit && current.source !== 'sanger'" class="cap-by">{{ current.credit }}</span>
              </template>
            </span>
            <a v-if="current.link" :href="current.link" target="_blank" rel="noopener noreferrer" class="cap-link">{{ tab === 'field' ? 'View on iNaturalist' : 'View record' }} ↗&#xFE0E;</a>
          </p>
        </figcaption>
      </figure>

      <div class="cmp-meta">
        <div class="cmp-seg" role="group" aria-label="Reference photo source">
          <button type="button" class="cmp-seg-btn" :class="{ on: tab === 'field' }" :aria-pressed="tab === 'field'"
            data-testid="ref-set-field" @click="tab = 'field'">{{ srcLabel('field') }}</button>
          <button type="button" class="cmp-seg-btn" :class="{ on: tab === 'museum' }" :aria-pressed="tab === 'museum'"
            data-testid="ref-set-museum" @click="tab = 'museum'">{{ srcLabel('museum') }}</button>
        </div>
        <div v-if="links.length" class="cmp-guides">
          <span class="cmp-guides-lbl">Guides</span>
          <a v-for="l in links" :key="l.src" :href="l.url" target="_blank" rel="noopener noreferrer" class="cmp-chip"
            :aria-label="`Open ${taxon} on ${SOURCE_FULL_NAMES[l.src]} (opens in new tab)`"><span>{{ SOURCE_LABELS[l.src] }}</span></a>
        </div>
        <div class="cmp-notes">
          <template v-if="tab === 'field'">
            <div v-if="field.genus && field.state === 'ready'">A few photos of each top species in {{ taxon }}.</div>
            <div v-if="field.speciesFallback">No field photos for this subspecies; showing the species.</div>
            <div v-if="field.resolvedAs">iNaturalist lists these as <em>{{ field.resolvedAs }}</em>.</div>
            <div v-if="country && field.state === 'ready'">
              <template v-if="allPlaces">All places.</template>
              <template v-else-if="field.placeFallback">None from {{ country }}; showing all places.</template>
              <template v-else>From {{ country }}.</template>
              <button v-if="!field.placeFallback || allPlaces" type="button" class="btn btn-link btn-sm cmp-place-btn"
                @click="allPlaces = !allPlaces">{{ allPlaces ? `Only ${country}` : 'Show all places' }}</button>
            </div>
          </template>
          <div v-else-if="museumNote">{{ museumNote }}</div>
          <div v-if="formerly" class="ref-formerly">{{ formerly }}</div>
        </div>
      </div>
      <!-- the reference thumbnails after the switch, as on screen (tablets and computers) -->
      <div v-if="current && photos.length > 1" class="strip cmp-strip" aria-label="Photos" @keydown="onKey">
        <button v-for="(p, i) in photos" :key="`${i}|${p.url}`" type="button" class="thumb"
          :aria-label="`Show photo ${i + 1} of ${photos.length}${p.group ? `, ${p.group}` : ''}`" :aria-current="i === index ? 'true' : undefined"
          :title="p.group || undefined" :class="{ active: i === index, 'group-start': p.group && i > 0 && photos[i - 1].group !== p.group }"
          @click="index = i">
          <img :src="p.thumb || p.url" alt="" loading="lazy" referrerpolicy="no-referrer" @error="onThumbError($event, p)" />
        </button>
      </div>
    </div>
  </section>

  <section v-else class="ref-panel" :class="{ compact }" aria-label="Reference photos" @keydown="onKey">
    <header class="ref-head">
      <div class="ref-title">
        <em>{{ taxon || 'No taxon selected' }}</em>
        <span v-if="prob != null" class="ref-pct">{{ fmtPct(prob) }}<span v-if="calibrated" class="ref-cal" title="Calibrated confidence" aria-label="calibrated">calibrated</span></span>
        <span v-if="formerly" class="ref-formerly">{{ formerly }}</span>
      </div>
      <div v-if="links.length" class="guides">
        <span class="text-muted">Guides:</span>
        <a v-for="l in links" :key="l.src" :href="l.url" target="_blank" rel="noopener noreferrer" class="src-chip"
          :aria-label="`Open ${taxon} on ${SOURCE_FULL_NAMES[l.src]} (opens in new tab)`">{{ SOURCE_LABELS[l.src] }}</a>
      </div>
    </header>

    <div class="nav nav-tabs ref-tabs" role="tablist" aria-label="Reference photo source">
      <button type="button" role="tab" class="nav-link" :class="{ active: tab === 'field' }" id="ref-tab-field"
        :aria-selected="tab === 'field'" aria-controls="ref-tabpanel" @click="tab = 'field'">
        Field photos ({{ count(field) }})
      </button>
      <button type="button" role="tab" class="nav-link" :class="{ active: tab === 'museum' }" id="ref-tab-museum"
        :aria-selected="tab === 'museum'" aria-controls="ref-tabpanel" @click="tab = 'museum'">
        Museum ({{ count(museum) }})
      </button>
    </div>

    <div id="ref-tabpanel" role="tabpanel" :aria-labelledby="tab === 'field' ? 'ref-tab-field' : 'ref-tab-museum'" class="ref-body">
      <!-- notes above the image -->
      <div v-if="tab === 'field'" class="notes">
        <div v-if="field.genus && field.state === 'ready'">A few photos of each top species in {{ taxon }}.</div>
        <div v-if="field.speciesFallback">No field photos for this subspecies; showing the species.</div>
        <div v-if="field.resolvedAs">iNaturalist lists these as <em>{{ field.resolvedAs }}</em>.</div>
        <div v-if="country && field.state === 'ready'">
          <template v-if="allPlaces">All places.</template>
          <template v-else-if="field.placeFallback">None from {{ country }}; showing all places.</template>
          <template v-else>From {{ country }}.</template>
          <button v-if="!field.placeFallback || allPlaces" type="button" class="btn btn-link btn-sm p-0 ms-1 align-baseline"
            @click="allPlaces = !allPlaces">{{ allPlaces ? `Only ${country}` : 'Show all places' }}</button>
        </div>
      </div>
      <div v-else-if="museumNote" class="notes">{{ museumNote }}</div>

      <div v-if="(tab === 'field' ? field : museum).state === 'loading'" class="ref-empty">
        <span class="spinner-border spinner-border-sm" aria-hidden="true"></span>
        <span class="ms-2">Loading {{ tab === 'field' ? 'field' : 'museum' }} photos…</span>
      </div>
      <div v-else-if="tab === 'field' && (field.state === 'empty' || field.state === 'error')" class="ref-empty flex-column">
        <div>{{ field.state === 'error' ? 'Could not load field photos.' : 'No field photos found.' }}</div>
        <a v-if="taxon" :href="inatSearchUrl(taxon)" target="_blank" rel="noopener noreferrer">Search iNaturalist ↗</a>
      </div>
      <div v-else-if="tab === 'museum' && museum.state === 'empty'" class="ref-empty">No museum photos found.</div>

      <template v-else-if="current">
        <div class="hero" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
          <AIPhotoView :key="current.url" :src="current.url" :boxes="heroBoxes" :used-index="-1"
            :show-masks="false" dark :alt="altFor(current, index)" @error="onHeroError" />
          <button v-if="index > 0" type="button" class="hnav hprev" aria-label="Previous photo" @click="step(-1)">‹</button>
          <button v-if="index < photos.length - 1" type="button" class="hnav hnext" aria-label="Next photo" @click="step(1)">›</button>
          <span class="counter" aria-live="polite">{{ index + 1 }} / {{ photos.length }}</span>
        </div>
        <div class="caption">
          <em v-if="current.group" class="cap-group">{{ current.group }}</em>
          <span v-if="subspeciesCaption(current)" class="cap-subsp" data-testid="ref-subspecies">Subspecies <em>{{ subspeciesCaption(current) }}</em></span>
          <template v-if="tab === 'field'">
            <span v-if="current.place" class="cap-place">{{ current.place }}</span>
            <span v-if="current.observer" class="text-muted">Photo: {{ current.observer }}</span>
            <a v-if="current.link" :href="current.link" target="_blank" rel="noopener noreferrer" class="ms-auto">View on iNaturalist ↗</a>
          </template>
          <template v-else>
            <span class="cap-place">{{ current.caption }}</span>
            <span v-if="current.credit && current.source !== 'sanger'" class="text-muted">{{ current.credit }}</span>
            <a v-if="current.link" :href="current.link" target="_blank" rel="noopener noreferrer" class="ms-auto">View record ↗</a>
          </template>
        </div>
        <div class="strip" aria-label="Photos">
          <button v-for="(p, i) in photos" :key="`${i}|${p.url}`" type="button" class="thumb"
            :aria-label="`Show photo ${i + 1} of ${photos.length}${p.group ? `, ${p.group}` : ''}`" :aria-current="i === index ? 'true' : undefined"
            :title="p.group || undefined" :class="{ active: i === index, 'group-start': p.group && i > 0 && photos[i - 1].group !== p.group }"
            @click="index = i">
            <img :src="p.thumb || p.url" alt="" loading="lazy" referrerpolicy="no-referrer" @error="onThumbError($event, p)" />
          </button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.ref-panel { display: flex; flex-direction: column; gap: .4rem; min-width: 0; }
.ref-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .35rem .75rem; }
.ref-title { font-size: 1.05rem; display: flex; align-items: baseline; gap: .5rem; min-width: 0; }
.ref-title em { overflow-wrap: anywhere; }
.ref-formerly { font-size: .75rem; color: var(--wg-muted); }
.ref-pct { font-weight: 600; color: var(--wg-text-3); font-size: .9rem; font-variant-numeric: tabular-nums; }
.ref-cal { margin-left: .3rem; font-size: .6rem; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; color: var(--wg-top-text); border: 1px solid var(--wg-top-accent); border-radius: 3px; padding: 0 3px; vertical-align: 2px; }
.guides { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; font-size: .72rem; }
.src-chip { display: inline-flex; align-items: center; min-height: 22px; padding: 0 7px; font-size: .7rem; text-decoration: none; color: var(--wg-chip-text); background: var(--wg-chip-bg); border: 1px solid var(--wg-chip-border); border-radius: 999px; }
.src-chip:hover { background: var(--wg-chip-hover); }
.ref-tabs .nav-link { font-size: .85rem; padding: .35rem .75rem; }
.notes { font-size: .75rem; color: var(--wg-muted); }
.ref-empty { min-height: 200px; display: flex; align-items: center; justify-content: center; gap: .25rem; background: var(--wg-hover); border-radius: 8px; color: var(--wg-muted); font-size: .85rem; text-align: center; padding: 1rem; }
.hero { position: relative; }
.hero :deep(.ai-photo) { height: 380px; margin-bottom: 0; }
.compact .hero :deep(.ai-photo) { height: 42vh; min-height: 220px; }
.hnav { position: absolute; top: 50%; transform: translateY(-50%); z-index: 5; width: 38px; height: 64px; border: none; background: rgba(15, 23, 42, 0.72); color: #fff; font-size: 1.6rem; line-height: 1; cursor: pointer; }
.hnav:hover { background: rgba(15, 23, 42, 0.88); }
.hprev { left: 0; border-radius: 0 6px 6px 0; }
.hnext { right: 0; border-radius: 6px 0 0 6px; }
.counter { position: absolute; top: 6px; left: 8px; z-index: 5; font-size: .75rem; color: #fff; background: rgba(15, 23, 42, 0.72); border-radius: 4px; padding: 0 5px; }
.caption { display: flex; flex-wrap: wrap; gap: .25rem .75rem; font-size: .78rem; align-items: baseline; }
.cap-place { font-weight: 600; color: var(--wg-text-2); }
.cap-group { color: #166534; font-weight: 600; }
.cap-subsp { font-weight: 600; color: var(--wg-top-text); }
.thumb.group-start { margin-left: 8px; }
.strip { display: flex; gap: 4px; overflow-x: auto; padding-bottom: 4px; }
.thumb { flex-shrink: 0; width: 60px; height: 60px; padding: 0; border: 2px solid transparent; border-radius: 4px; background: var(--wg-line); overflow: hidden; cursor: pointer; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.thumb:hover { border-color: var(--wg-faint); }
.thumb.active { border-color: #16a34a; box-shadow: 0 0 0 1px #16a34a; }
@media (max-width: 575px) { .hero :deep(.ai-photo) { height: 300px; } .thumb { width: 52px; height: 52px; } }
@media (pointer: coarse) { .hnav { width: 44px; } }

/* ---- compare mode: your photo | reference, two matching frames ---- */
.cmp { gap: 0; }
/* rows: head, frame, caption, then the switches, then the reference strip (tablets and
   computers; page order = reading order = keyboard order). Each column is a subgrid
   over those rows, so both frames line up even when a name wraps. */
.cmp-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: auto auto auto auto auto; column-gap: .5rem; }
.cmp-col { display: grid; grid-row: 1 / span 3; grid-template-rows: subgrid; row-gap: .3rem; min-width: 0; margin: 0; }
.cmp-col[data-testid="compare-user"] { grid-column: 1; }
.cmp-col[data-testid="compare-ref"] { grid-column: 2; }
.cmp-head { display: flex; align-items: flex-end; min-width: 0; min-height: 1.4rem; }
.cmp-lbl { font-size: .75rem; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--wg-muted); }
.cmp-taxon { min-width: 0; font-size: .85rem; line-height: 1.25; color: var(--wg-text-2); overflow-wrap: anywhere; }
/* a candidate other than the top match: the selected row's green, so it is clear which taxon is shown */
.cmp-taxon.compared { padding: .1rem .45rem .1rem .6rem; border-radius: 4px; background: var(--wg-sel-bg); box-shadow: inset 3px 0 0 #16a34a; color: var(--wg-text-strong); font-weight: 600; }
.cmp-pct { margin-left: .2rem; font-variant-numeric: tabular-nums; }
.cmp-tile { position: relative; width: 100%; aspect-ratio: 1 / 1; overflow: hidden; border-radius: 8px; background: var(--wg-cmp-tile-bg, var(--wg-card-2)); border: 1px solid var(--wg-line-strong); }
.cmp-hit { position: absolute; inset: 0; display: block; width: 100%; height: 100%; padding: 0; border: 0; background: transparent; cursor: zoom-in; }
.cmp-tile :deep(.crop-img > img) { transition: transform .16s ease; }
/* hover zoom, except while numbered wing outlines are drawn (they must stay on the wings) */
@media (hover: hover) { .cmp-tile:not(.marked):hover :deep(.crop-img > img) { transform: scale(1.03); } }
.cmp-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .5rem; padding: .75rem; text-align: center; font-size: .8rem; color: var(--wg-cmp-empty, var(--wg-text-2)); }
.cmp-empty-msg { font-weight: 600; }
.cmp-empty .cmp-link { display: inline-flex; align-items: center; min-height: 30px; color: var(--wg-cmp-empty-link, var(--wg-chip-text)); }
.cmp-alt-btn { min-height: 34px; padding: 0 .75rem; border: 1px solid var(--wg-chip-border); border-radius: 999px; background: var(--wg-chip-bg); color: var(--wg-chip-text); font-size: .8rem; font-weight: 600; }
.cmp-alt-btn:hover { background: var(--wg-chip-hover); }
/* bottom centre, clear of the midpoint arrows, the counter and the corner buttons (full size appears once loaded) */
.cmp-loading { position: absolute; left: 50%; top: auto; bottom: 12px; transform: translateX(-50%); z-index: 2; display: flex; align-items: center; gap: .4rem;
  padding: 4px 10px; border-radius: 6px; background: rgba(15, 23, 42, 0.78); color: #fff; font-size: .75rem; white-space: nowrap; pointer-events: none; }
.cmp-busy { position: absolute; left: 6px; bottom: 6px; right: 50px; z-index: 3; display: flex; align-items: center; gap: .35rem; padding: 3px 8px; border-radius: 6px; background: rgba(15, 23, 42, 0.85); color: #fff; font-size: .75rem; }
.cmp .counter { top: 6px; left: 6px; z-index: 3; font-size: .75rem; line-height: 1.5; padding: 0 6px; color: #fff; background: rgba(15, 23, 42, 0.72); border-radius: 4px; pointer-events: none; }
/* photo buttons: a 44 px round target with a 34 px dark disc, white icon */
.ov-btn { position: absolute; z-index: 3; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: #fff; cursor: pointer; }
.ov-btn .dot { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(255, 255, 255, 0.35); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); transition: background .12s, transform .12s; }
.ov-btn svg { fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.ov-btn:hover .dot { background: rgba(15, 23, 42, 0.9); }
.ov-btn:active .dot { transform: scale(.94); }
.ov-btn:focus-visible { outline: 2px solid #fff; outline-offset: -3px; box-shadow: 0 0 0 3px rgba(15, 23, 42, 0.9); }
.ov-prev { left: 1px; top: 50%; transform: translateY(-50%); }
.ov-next { right: 1px; top: 50%; transform: translateY(-50%); }
.ov-zoom { right: 1px; bottom: 1px; }
.ov-frame { right: 1px; top: 1px; }
.cmp-cap { min-width: 0; font-size: .75rem; color: var(--wg-muted); }
.cmp-credit { margin: 0; line-height: 1.45; overflow-wrap: anywhere; }
/* phones: place, photographer and link each on their own line (no dots to dangle);
   wider frames: place · photographer on one line, the link under it */
.cmp-credit-txt > span, .cmp-credit-txt > em { display: block; }
.cmp-credit-txt:empty { display: none; }
@media (min-width: 768px) {
  .cmp-credit-txt > span, .cmp-credit-txt > em { display: inline; }
  .cmp-credit-txt > span::after, .cmp-credit-txt > em::after { content: " · "; font-style: normal; font-weight: 400; color: var(--wg-muted); }
  .cmp-credit-txt > :last-child::after { content: none; }
}
.cmp-credit .cap-place { font-weight: 600; color: var(--wg-text-2); }
.cmp-credit .cap-group { font-weight: 600; color: var(--wg-top-text); }
.cmp-credit .cap-subsp { font-weight: 600; color: var(--wg-top-text); }
.cmp-credit .cap-link { display: table; white-space: nowrap; }
.cmp .strip { display: none; }
.cmp-strip { grid-column: 2; grid-row: 5; min-width: 0; margin-top: .4rem; }
.cmp-meta { grid-column: 1 / -1; grid-row: 4; display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .9rem; margin-top: .55rem; min-width: 0; }
.cmp-seg { display: inline-flex; flex: 0 0 auto; border: 1px solid var(--wg-control-border); border-radius: 6px; overflow: hidden; background: var(--wg-card); }
.cmp-seg-btn { min-height: 34px; padding: 0 .75rem; border: 0; background: transparent; color: var(--wg-text-strong); font-size: .82rem; font-weight: 600; white-space: nowrap; }
.cmp-seg-btn + .cmp-seg-btn { border-left: 1px solid var(--wg-control-border); }
.cmp-seg-btn:hover { background: var(--wg-chip-bg); color: var(--wg-chip-text); }
.cmp-seg-btn.on { background: var(--wg-chip-bg); color: var(--wg-chip-text); box-shadow: inset 0 0 0 1px var(--wg-chip-text); }
.cmp-seg-btn:focus-visible { outline-offset: -4px; }
.cmp-guides { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 .2rem; }
.cmp-guides-lbl { margin-right: .2rem; font-size: .75rem; color: var(--wg-muted); }
.cmp-chip { display: inline-flex; align-items: center; justify-content: center; min-height: 30px; min-width: 30px; border-radius: 999px; text-decoration: none; }
.cmp-chip span { display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; font-size: .75rem; color: var(--wg-chip-text); background: var(--wg-chip-bg); border: 1px solid var(--wg-chip-border); border-radius: 999px; transition: background .12s; }
.cmp-chip:hover span { background: var(--wg-chip-hover); }
.cmp-notes { flex: 1 1 100%; font-size: .75rem; color: var(--wg-muted); }
.cmp-notes:empty { display: none; }
.cmp-place-btn { padding: 0; margin-left: .25rem; font-size: .75rem; vertical-align: baseline; }
@media (pointer: coarse) {
  .cmp-seg-btn { min-height: 44px; }
  .cmp-chip { min-height: 44px; min-width: 44px; }
  .cmp-place-btn { display: inline-flex; align-items: center; min-height: 44px; }
  .cmp-credit .cap-link { display: flex; align-items: center; width: fit-content; min-height: 44px; }
  .cmp-alt-btn, .cmp-empty .cmp-link { min-height: 44px; }
}
/* narrow phones: slimmer arrow discs inside the same 44 px targets, so more of the photo shows */
@media (max-width: 480px) {
  .ov-prev .dot, .ov-next .dot { width: 28px; height: 28px; }
  .ov-prev svg, .ov-next svg { width: 15px; height: 15px; }
}
@media (prefers-reduced-motion: reduce) {
  .cmp-tile :deep(.crop-img > img), .ov-btn .dot { transition: none; }
  .cmp-tile:not(.marked):hover :deep(.crop-img > img), .cmp-tile:hover :deep(.crop-img > img) { transform: none; }
}
/* tablets: wide, shorter frames so the top match and both photos fit one screen; the reference strip shows */
@media (min-width: 768px) {
  .cmp-tile { aspect-ratio: auto; height: 300px; }
  .cmp .strip { display: flex; }
}
/* computers: taller frames; the Field / Museum switch and guides under the reference caption, above its strip */
@media (min-width: 1200px) {
  .cmp-tile { height: clamp(300px, calc(100vh - 400px), 440px); }
  .cmp-grid { column-gap: .75rem; }
  .cmp-meta { grid-column: 2; grid-row: 4; align-self: start; margin-top: .1rem; margin-bottom: .2rem; }
}
</style>
