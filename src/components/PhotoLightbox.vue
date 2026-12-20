<script setup>
// One large view of a gallery photo (same proxied image the card shows), plus
// seamless Split (D | V) composite inspection when both dorsal and ventral photos exist.
// A click on a single photo (or "Full size") switches between fitting the screen and its
// natural size, where it scrolls and drags to pan. Left/Right or the side buttons flip
// between photos (dorsal, ventral). Esc, the close button or a click outside the photo
// dismiss it; the page behind does not scroll while it is open.
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { nextFallbackUrl, notifyTierLoaded, driveViewUrl, isHeicName } from '../utils/imageProxy.js'
import HeicPlaceholder from './HeicPlaceholder.vue'
import SplitWingCard from './SplitWingCard.vue'

const { state, current, setViewMode, step, closeLightbox } = usePhotoLightbox()
const { calibrateColors, showBoxes, showOutlines } = useGlobalGalleryOptions()
const { lutMap, retainColorFilter, releaseColorFilter } = useColorCalibration()
const root = ref(null)
const closeBtn = ref(null)
const stage = ref(null)
const full = ref(false)
const showTray = ref(false)
const peekOriginal = ref(false)
const heicFailed = ref(false)
const activeFilterId = computed(() => (
  isSplitView.value ? (splitDorsalFilterId.value || splitVentralFilterId.value) : singleFilterId.value
))
const singleFilterId = ref(null)
const splitDorsalFilterId = ref(null)
const splitVentralFilterId = ref(null)

const hasSplitPair = computed(() => Boolean(state.splitPair?.dorsal && state.splitPair?.ventral))
const isSplitView = computed(() => hasSplitPair.value && state.viewMode === 'split')
const multi = computed(() => state.photos.length > 1)

const activeSideTab = computed(() => {
  if (isSplitView.value) return 'split'
  const curName = current.value?.name
  if (curName && state.splitPair?.dorsal?.Name === curName) return 'dorsal'
  if (curName && state.splitPair?.ventral?.Name === curName) return 'ventral'
  if (/d\d*\./i.test(String(curName || ''))) return 'dorsal'
  if (/v\d*\./i.test(String(curName || ''))) return 'ventral'
  return ''
})

const displayCaption = computed(() => {
  if (isSplitView.value) {
    const label = state.splitPair?.camId || ''
    return label ? `${label} split (D | V)` : 'Split (D | V)'
  }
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
  [() => state.open, () => state.viewMode, () => state.splitPair, () => current.value?.name, calibrateColors, lutMap],
  syncLightboxFilter,
  { immediate: true }
)
watch([() => state.open, () => state.index, () => state.viewMode], () => {
  heicFailed.value = false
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
  full.value = false
  heicFailed.value = false
  setViewMode(mode)
}

// keys are read on the document: a click on the photo leaves focus on the page body
watch(() => state.open, (on) => {
  document.body.style.overflow = on ? 'hidden' : ''
  full.value = false
  showTray.value = false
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
    <div v-if="state.open" ref="root" class="lb-backdrop" role="dialog" aria-modal="true" :aria-label="displayCaption || 'Photo'"
      @click.self="closeLightbox">
      <button ref="closeBtn" type="button" class="btn-close btn-close-white lb-close" aria-label="Close" @click="closeLightbox"></button>
      <figure class="lb-figure" @click.self="closeLightbox">
        <div ref="stage" class="lb-stage" :class="{ full: full && !isSplitView, 'lb-stage--split': isSplitView }" @click.self="closeLightbox"
          @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp" @pointerleave="onPointerUp">
          <div v-if="isSplitView" class="lb-split-wrap">
            <SplitWingCard
              :dorsal="state.splitPair.dorsal"
              :ventral="state.splitPair.ventral"
              :cam-id="state.splitPair.camId"
              :zoom-wings="!showTray"
              :show-boxes="showBoxes"
              :show-outlines="showOutlines"
              :calibrate-colors="calibrateColors && !peekOriginal"
              :enable-panzoom="false"
              :interactive="false"
              :lightbox="true"
              :external-filters="true"
              :dorsal-filter-id="peekOriginal ? null : splitDorsalFilterId"
              :ventral-filter-id="peekOriginal ? null : splitVentralFilterId"
              loading="eager"
            />
          </div>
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
          <span>{{ displayCaption }}</span>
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
          <button v-if="isSplitView" type="button" class="btn btn-sm btn-outline-light lb-btn" :aria-pressed="!showTray" @click="showTray = !showTray">
            {{ showTray ? 'Zoom to wings' : 'Show full photo' }}
          </button>
          <button v-if="!isSplitView && !heicFailed" type="button" class="btn btn-sm btn-outline-light lb-btn" :aria-pressed="full" @click="setFull(!full)">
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
            <a v-if="!heicFailed" class="lb-link" :href="openOriginalHref" target="_blank" rel="noopener noreferrer">Open original</a>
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
.lb-heic { width: min(420px, 88vw); }
/* natural size: the photo scrolls (and drags) inside the stage; margin auto centres a small one safely */
.lb-stage.full { width: 96vw; height: var(--lb-h); overflow: auto; overscroll-behavior: contain; cursor: grab; }
.lb-stage.full:active { cursor: grabbing; }
.lb-stage.full img { max-width: none; max-height: none; margin: auto; flex: 0 0 auto; border-radius: 0; cursor: zoom-out; }
.lb-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; column-gap: 0.9rem; row-gap: 0.3rem; color: #e9ecef; font-size: 0.85rem; }
.lb-view-group { display: inline-flex; }
.lb-btn { padding: 0.1rem 0.55rem; font-size: 0.8rem; }
.lb-link { color: #9ec5fe; }
.lb-link:hover { color: #cfe2ff; }
@media (pointer: coarse) { .lb-link { display: inline-flex; align-items: center; min-height: 44px; } }
.lb-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 44px; height: 44px; border: 1px solid rgba(255, 255, 255, 0.5); border-radius: 50%; background: rgba(20, 23, 27, 0.7); color: #fff; font-size: 1.8rem; line-height: 1; padding: 0 0 0.2rem; display: flex; align-items: center; justify-content: center; z-index: 2; }
.lb-nav:hover { background: rgba(50, 55, 62, 0.9); }
.lb-prev { left: 0.6rem; }
.lb-next { right: 0.6rem; }
</style>
