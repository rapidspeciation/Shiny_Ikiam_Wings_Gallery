<script setup>
// One large view of a gallery photo (same proxied image the card shows), plus
// seamless Split (D | V) composite inspection with locked Panzoom when both dorsal
// and ventral photos qualify. A click on a single photo (or "Full size") switches
// between fitting the screen and its natural size, where it scrolls and drags to pan.
// Left/Right or the side buttons flip across all photos (dorsal, ventral, extras).
// Esc, the close button or a click outside the photo dismiss it.
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { useWingOutlines } from '../composables/useWingOutlines.js'
import { nextFallbackUrl, notifyTierLoaded, driveViewUrl, isHeicName } from '../utils/imageProxy.js'
import { evaluateSplitEligibility } from '../utils/wingComposite.js'
import CropFrame from './CropFrame.vue'
import HeicPlaceholder from './HeicPlaceholder.vue'
import SplitWingCard from './SplitWingCard.vue'

const { state, current, setViewMode, showWholePhoto, invalidateSplitPair, step, closeLightbox } = usePhotoLightbox()
const { calibrateColors, showBoxes, showOutlines } = useGlobalGalleryOptions()
const { lutMap, retainColorFilter, releaseColorFilter } = useColorCalibration()
const { outlinePhotos, outlineStatus, ensureOutlines } = useWingOutlines()

const root = ref(null)
const closeBtn = ref(null)
const stage = ref(null)
const splitCardRef = ref(null)
const full = ref(false)
const showTray = ref(false)
const splitMoved = ref(false)   // zoomed or dragged away from the view it opened with
const peekOriginal = ref(false)
const heicFailed = ref(false)
const singleFilterId = ref(null)
const splitDorsalFilterId = ref(null)
const splitVentralFilterId = ref(null)

// Live reactive eligibility check: never keep an unsplit ('u'), field, or failed-outline pair in Split.
const splitEligibility = computed(() => {
  if (!state.splitPair?.dorsal || !state.splitPair?.ventral) {
    return { status: 'ineligible', reason: 'missing_pair', dorsalMeta: null, ventralMeta: null, needsMirror: false }
  }
  return evaluateSplitEligibility({
    dorsal: state.splitPair.dorsal,
    ventral: state.splitPair.ventral,
    outlinePhotos: outlinePhotos.value,
    outlineStatus: outlineStatus.value,
    zoomWings: true
  })
})

const splitPending = computed(() => Boolean(state.splitPair) && splitEligibility.value.status === 'pending')
const hasSplitPair = computed(() => Boolean(state.splitPair) && splitEligibility.value.status === 'eligible')
const isSplitView = computed(() => state.viewMode === 'split' && (hasSplitPair.value || splitPending.value))
const canShowSplitTray = computed(() => hasSplitPair.value && !splitEligibility.value.needsMirror)
const multi = computed(() => state.photos.length > 1)
const withPlate = computed(() => state.photos.some(p => p.download))   // an ID guide: its text runs to the edges

watch([() => state.open, () => state.splitPair], ([open, pair]) => {
  if (open && pair) ensureOutlines()
}, { immediate: true })

watch(
  [() => state.open, () => state.splitPair, () => splitEligibility.value.status],
  ([open, pair, status]) => {
    if (!open || !pair) return
    if (status === 'ineligible') {
      invalidateSplitPair()
    }
  },
  { immediate: true }
)

watch(canShowSplitTray, (allowed) => {
  if (!allowed && showTray.value) showTray.value = false
})

const activeFilterId = computed(() => (
  isSplitView.value ? (splitDorsalFilterId.value || splitVentralFilterId.value) : singleFilterId.value
))

const activeSideTab = computed(() => {
  if (isSplitView.value) return 'split'
  const curName = current.value?.name
  if (curName && state.splitPair?.dorsal?.Name === curName) return 'dorsal'
  if (curName && state.splitPair?.ventral?.Name === curName) return 'ventral'
  if (/(?:^|[^a-z])d\d*\.[a-z0-9]+$/i.test(String(curName || ''))) return 'dorsal'
  if (/(?:^|[^a-z])v\d*\.[a-z0-9]+$/i.test(String(curName || ''))) return 'ventral'
  return ''
})

// Accessible dialog name stays complete; visible caption drops redundant "split (D | V)".
const dialogAriaLabel = computed(() => {
  if (isSplitView.value) {
    const label = state.splitPair?.camId || ''
    return label ? `${label} split (D | V)` : 'Split (D | V)'
  }
  return current.value.caption || 'Photo'
})

const visibleCaption = computed(() => {
  if (isSplitView.value) return state.splitPair?.camId || ''
  return current.value.caption
})

const lbFilterStyle = computed(() => (
  singleFilterId.value && !peekOriginal.value ? { filter: `url(#${singleFilterId.value})` } : null
))

const openOriginalHref = computed(() => (
  current.value?.originalUrl ? driveViewUrl(current.value.originalUrl) : (current.value?.src || '')
))

function releaseAllLightboxFilters() {
  if (singleFilterId.value) {
    releaseColorFilter(singleFilterId.value)
    singleFilterId.value = null
  }
  if (splitDorsalFilterId.value) {
    releaseColorFilter(splitDorsalFilterId.value)
    splitDorsalFilterId.value = null
  }
  if (splitVentralFilterId.value) {
    releaseColorFilter(splitVentralFilterId.value)
    splitVentralFilterId.value = null
  }
}

function syncLightboxFilter() {
  releaseAllLightboxFilters()
  if (!state.open || !calibrateColors.value || !lutMap.value) return
  if (isSplitView.value && state.splitPair) {
    if (state.splitPair.dorsal?.Name) splitDorsalFilterId.value = retainColorFilter(state.splitPair.dorsal.Name)
    if (state.splitPair.ventral?.Name) splitVentralFilterId.value = retainColorFilter(state.splitPair.ventral.Name)
  } else if (current.value?.name) {
    singleFilterId.value = retainColorFilter(current.value.name)
  }
}

watch(
  [() => state.open, () => state.viewMode, () => state.splitPair, () => current.value?.name, calibrateColors, lutMap, isSplitView],
  syncLightboxFilter,
  { immediate: true }
)
watch([() => state.open, () => state.index, () => state.viewMode], () => {
  heicFailed.value = false
  splitMoved.value = false
  if (isSplitView.value) full.value = false
})

function onImgLoad(e) {
  notifyTierLoaded(e?.target?.currentSrc || e?.target?.src)
}

function onImgError(e) {
  const p = current.value
  if (!p?.originalUrl) return
  const failedSrc = e?.target?.currentSrc || e?.target?.src || p.src
  const next = nextFallbackUrl(p.originalUrl, failedSrc, { name: p.name || '' })
  if (next.url && next.url !== failedSrc) {
    p.src = next.url
    return
  }
  if (isHeicName(p.name)) {
    heicFailed.value = true
    full.value = false
  }
}

function switchView(mode) {
  if (mode === 'split' && !hasSplitPair.value) return
  full.value = false
  heicFailed.value = false
  splitMoved.value = false
  setViewMode(mode)
}

function resetSplitZoom() {
  splitCardRef.value?.resetZoom?.({ animate: true })
  splitMoved.value = false
}

// keys are read on the document: a click on the photo leaves focus on the page body
watch(() => state.open, (on) => {
  document.body.style.overflow = on ? 'hidden' : ''
  full.value = false
  showTray.value = false
  splitMoved.value = false
  peekOriginal.value = false
  heicFailed.value = false
  if (on) {
    document.addEventListener('keydown', onKey)
    nextTick(() => closeBtn.value?.focus())
  } else document.removeEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  releaseAllLightboxFilters()
  document.body.style.overflow = ''
  document.removeEventListener('keydown', onKey)
})

// rx, ry: the point (0..1 of the photo) to bring to the middle at natural size
async function setFull(on, rx = 0.5, ry = 0.5) {
  full.value = on
  if (!on) return
  await nextTick()
  const el = stage.value
  if (!el) return
  el.scrollLeft = rx * el.scrollWidth - el.clientWidth / 2
  el.scrollTop = ry * el.scrollHeight - el.clientHeight / 2
}

// mouse drag pans the natural-size photo (touch scrolls it natively)
let drag = null
let dragged = false
function onPointerDown(e) {
  dragged = false
  if (!full.value || isSplitView.value || e.pointerType !== 'mouse' || e.button !== 0) return
  drag = { x: e.clientX, y: e.clientY, left: stage.value.scrollLeft, top: stage.value.scrollTop }
}
function onPointerMove(e) {
  if (!drag) return
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y
  if (Math.hypot(dx, dy) > 5) dragged = true
  stage.value.scrollLeft = drag.left - dx
  stage.value.scrollTop = drag.top - dy
}
function onPointerUp() { drag = null }

function onImgClick(e) {
  if (dragged) { dragged = false; return }
  if (full.value) { setFull(false); return }
  const img = e.currentTarget
  setFull(true, e.offsetX / (img.clientWidth || 1), e.offsetY / (img.clientHeight || 1))
}

function onKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); closeLightbox() }
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (multi.value || isSplitView.value)) {
    e.preventDefault()
    step(e.key === 'ArrowLeft' ? -1 : 1)
  } else if (e.key === 'Tab') {
    // keep focus inside the dialog
    const items = [...(root.value?.querySelectorAll('button, a[href]') || [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === -1 || i === items.length - 1 ? 0 : i + 1)
    e.preventDefault()
    items[next].focus()
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="state.open" ref="root" class="lb-backdrop" :class="{ 'with-plate': withPlate }" role="dialog" aria-modal="true" :aria-label="dialogAriaLabel"
      @click.self="closeLightbox">
      <button ref="closeBtn" type="button" class="btn-close btn-close-white lb-close" aria-label="Close" @click="closeLightbox"></button>
      <figure class="lb-figure" @click.self="closeLightbox">
        <div ref="stage" class="lb-stage" :class="{ full: full && !isSplitView, 'lb-stage--split': isSplitView }" @click.self="closeLightbox"
          @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp" @pointerleave="onPointerUp">
          <div v-if="isSplitView && splitPending" class="lb-split-pending" role="status" aria-label="Loading wing layout" data-testid="lb-split-pending">
            <span class="lb-spinner" aria-hidden="true" />
          </div>
          <div v-else-if="isSplitView && hasSplitPair" class="lb-split-wrap">
            <SplitWingCard
              ref="splitCardRef"
              :dorsal="state.splitPair.dorsal"
              :ventral="state.splitPair.ventral"
              :cam-id="state.splitPair.camId"
              :zoom-wings="!(showTray && canShowSplitTray)"
              :show-boxes="showBoxes"
              :show-outlines="showOutlines"
              :calibrate-colors="calibrateColors && !peekOriginal"
              :enable-panzoom="true"
              :interactive="false"
              :lightbox="true"
              :external-filters="true"
              :dorsal-filter-id="peekOriginal ? null : splitDorsalFilterId"
              :ventral-filter-id="peekOriginal ? null : splitVentralFilterId"
              loading="eager"
              @zoom-change="(scale, panned) => { splitMoved = Boolean(panned) || Math.abs(scale - 1) > 0.05 }"
              @ineligible="invalidateSplitPair"
            />
          </div>
          <button v-else-if="state.crop" type="button" class="lb-crop" aria-label="Show the whole photo" data-testid="lb-crop" @click="showWholePhoto">
            <CropFrame :key="current.src" :src="current.src" :original="current.originalUrl" :crop="state.crop.crop" :turn="state.crop.turn"
              :filter="singleFilterId && !peekOriginal ? singleFilterId : ''" :alt="state.crop.label" @reject="showWholePhoto" />
          </button>
          <div v-else-if="heicFailed && current.originalUrl" class="lb-heic">
            <HeicPlaceholder :url="current.originalUrl" />
          </div>
          <img
            v-else
            :src="current.src"
            :alt="current.alt"
            :style="lbFilterStyle"
            referrerpolicy="no-referrer"
            draggable="false"
            @click="onImgClick"
            @load="onImgLoad"
            @error="onImgError"
          />
        </div>
        <figcaption class="lb-bar">
          <span v-if="visibleCaption" data-testid="lb-caption">{{ visibleCaption }}</span>
          <span v-if="!isSplitView && state.photos.length > 2" class="lb-counter" data-testid="lb-counter">
            {{ state.index + 1 }} / {{ state.photos.length }}
          </span>
          <div v-if="hasSplitPair" class="btn-group btn-group-sm lb-view-group" role="group" aria-label="Lightbox view mode" data-testid="lightbox-view-toggle">
            <button type="button" class="btn btn-sm lb-btn" :class="activeSideTab === 'split' ? 'btn-light' : 'btn-outline-light'" :aria-pressed="activeSideTab === 'split'" @click="switchView('split')">
              Split
            </button>
            <button type="button" class="btn btn-sm lb-btn" :class="activeSideTab === 'dorsal' ? 'btn-light' : 'btn-outline-light'" :aria-pressed="activeSideTab === 'dorsal'" @click="switchView('dorsal')">
              Dorsal
            </button>
            <button type="button" class="btn btn-sm lb-btn" :class="activeSideTab === 'ventral' ? 'btn-light' : 'btn-outline-light'" :aria-pressed="activeSideTab === 'ventral'" @click="switchView('ventral')">
              Ventral
            </button>
          </div>
          <button
            v-if="isSplitView && canShowSplitTray"
            type="button"
            class="btn btn-sm lb-btn"
            :class="showTray ? 'btn-light' : 'btn-outline-light'"
            :aria-pressed="showTray"
            data-testid="lb-split-tray-btn"
            @click="showTray = !showTray"
          >
            Show split tray
          </button>
          <button
            v-if="isSplitView && splitMoved"
            type="button"
            class="btn btn-sm btn-outline-light lb-btn"
            data-testid="lb-reset-zoom-btn"
            @click="resetSplitZoom"
          >
            Reset zoom
          </button>
          <button v-if="state.crop && !isSplitView" type="button" class="btn btn-sm btn-outline-light lb-btn" @click="showWholePhoto">Whole photo</button>
          <button v-else-if="!isSplitView && !heicFailed" type="button" class="btn btn-sm btn-outline-light lb-btn" :aria-pressed="full" @click="setFull(!full)">
            {{ full ? 'Fit to screen' : 'Full size' }}
          </button>
          <button
            v-if="calibrateColors && activeFilterId && !heicFailed"
            type="button"
            class="btn btn-sm lb-btn"
            :class="peekOriginal ? 'btn-outline-light' : 'btn-light'"
            :aria-pressed="!peekOriginal"
            @click="peekOriginal = !peekOriginal"
          >
            Calibrated
          </button>
          <template v-if="!isSplitView">
            <a v-if="current.download" class="lb-link" :href="current.src" :download="current.download">Download</a>
            <template v-else>
              <a v-if="!heicFailed" class="lb-link" :href="openOriginalHref" target="_blank" rel="noopener noreferrer">Open original</a>
            </template>
          </template>
        </figcaption>
      </figure>
      <template v-if="multi && !isSplitView">
        <button type="button" class="lb-nav lb-prev" aria-label="Previous photo" @click="step(-1)">&lsaquo;</button>
        <button type="button" class="lb-nav lb-next" aria-label="Next photo" @click="step(1)">&rsaquo;</button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.lb-backdrop { --wg-focus: #fff; position: fixed; inset: 0; z-index: 1070; background: rgba(10, 12, 15, 0.9); display: flex; align-items: center; justify-content: center; padding: 3rem 1rem 1rem; }
.lb-close { position: absolute; top: 0.5rem; right: 0.5rem; width: 28px; height: 28px; padding: 8px; background-size: 18px; opacity: 0.9; z-index: 2; }   /* 44 x 44 px */
.lb-figure { margin: 0; max-width: 100%; max-height: 100%; display: flex; flex-direction: column; align-items: center; gap: 0.4rem; }
.lb-stage { --lb-h: calc(100vh - 7rem); display: flex; max-width: 96vw; max-height: var(--lb-h); }
@supports (height: 100dvh) { .lb-stage { --lb-h: calc(100dvh - 7rem); } }
.lb-stage img { max-width: 96vw; max-height: var(--lb-h); object-fit: contain; border-radius: 4px; background: #111; cursor: zoom-in; user-select: none; }
.lb-stage--split { width: min(94vw, 1280px); height: min(var(--lb-h), 780px); }
.lb-split-wrap { width: 100%; height: 100%; }
.lb-split-pending { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; background: #14171d; border-radius: 4px; }
.lb-spinner { width: 32px; height: 32px; border: 3px solid rgba(255, 255, 255, 0.18); border-top-color: #fff; border-radius: 50%; animation: lb-spin 0.85s linear infinite; }
@keyframes lb-spin { to { transform: rotate(360deg); } }
/* an envelope: whole, as large as the screen allows */
.lb-crop { width: min(92vw, 1100px); height: var(--lb-h); padding: 0; border: 0; background: none; cursor: zoom-out; }
.lb-crop :deep(img) { max-width: none; max-height: none; object-fit: fill; border-radius: 0; cursor: inherit; }
.lb-heic { width: min(420px, 88vw); }
/* natural size: the photo scrolls (and drags) inside the stage; margin auto centres a small one safely */
.lb-stage.full { width: 96vw; height: var(--lb-h); overflow: auto; overscroll-behavior: contain; cursor: grab; }
.lb-stage.full:active { cursor: grabbing; }
.lb-stage.full img { max-width: none; max-height: none; margin: auto; flex: 0 0 auto; border-radius: 0; cursor: zoom-out; }
.lb-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; column-gap: 0.9rem; row-gap: 0.3rem; color: #e9ecef; font-size: 0.85rem; }
.lb-counter { opacity: 0.78; font-variant-numeric: tabular-nums; }
.lb-view-group { display: inline-flex; }
.lb-btn { padding: 0.1rem 0.55rem; font-size: 0.8rem; }
.lb-link { color: #9ec5fe; }
.lb-link:hover { color: #cfe2ff; }
@media (pointer: coarse) { .lb-link { display: inline-flex; align-items: center; min-height: 44px; } }
.lb-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 44px; height: 44px; border: 1px solid rgba(255, 255, 255, 0.5); border-radius: 50%; background: rgba(20, 23, 27, 0.7); color: #fff; font-size: 1.8rem; line-height: 1; padding: 0 0 0.2rem; display: flex; align-items: center; justify-content: center; z-index: 2; }
.lb-nav:hover { background: rgba(50, 55, 62, 0.9); }
.lb-prev { left: 0.6rem; }
.lb-next { right: 0.6rem; }
@media (max-width: 575.98px) { .with-plate .lb-nav { top: auto; bottom: 1rem; transform: none; } }
</style>
