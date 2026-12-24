<script setup>
import Panzoom from '@panzoom/panzoom'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { usePanzoomRegistry } from '../composables/usePanzoomRegistry.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { boxKeyFromName, driveFileId, getBoxReason, getBoxes, outlinesFor } from '../composables/useCurationData.js'
import { useWingOutlines } from '../composables/useWingOutlines.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { driveViewUrl, getProxiedUrl, getProxyState, isHeicName, nextFallbackUrl, notifyTierLoaded } from '../utils/imageProxy.js'
import { panzoomInteractionMode, shouldPanzoomCapturePointer } from '../utils/photoInteraction.js'
import { canUseSplitComposite, clampSplitPan, computeSplitCompositeLayout, resolveSideSplitMeta, splitMetaFromOutlines, splitPanArea } from '../utils/wingComposite.js'
import HeicPlaceholder from './HeicPlaceholder.vue'

const props = defineProps({
  dorsal: { type: Object, required: true },
  ventral: { type: Object, required: true },
  camId: { type: String, default: '' },
  zoomWings: { type: Boolean, default: undefined },
  showBoxes: { type: Boolean, default: undefined },
  showOutlines: { type: Boolean, default: undefined },
  calibrateColors: { type: Boolean, default: undefined },
  nearViewport: { type: Boolean, default: true },
  enablePanzoom: { type: Boolean, default: true },
  interactive: { type: Boolean, default: true },
  loading: { type: String, default: 'lazy' },
  lightbox: { type: Boolean, default: false },
  externalFilters: { type: Boolean, default: false },
  dorsalFilterId: { type: String, default: null },
  ventralFilterId: { type: String, default: null },
  // Publication view: neutral texts, no links out, and only the approved part of each photo is drawn
  subject: { type: String, default: '' },
  dorsalClip: { type: Array, default: null },
  ventralClip: { type: Array, default: null }
})

const emit = defineEmits(['enlarge', 'ineligible', 'zoom-change'])

const anonymous = computed(() => Boolean(props.dorsalClip && props.ventralClip))
const altFor = (side) => anonymous.value
  ? `${side === 'Dorsal' ? 'Dorsal' : 'Ventral'} wings of ${props.subject || 'the specimen'}`
  : `${props.camId || (side === 'Dorsal' ? props.dorsal : props.ventral).Name} ${side.toLowerCase()}`
const pct = (v) => `${Math.round(v * 1e4) / 100}%`
const clipStyle = (clip) => (clip ? { clipPath: `inset(${pct(clip[1])} ${pct(1 - clip[2])} ${pct(1 - clip[3])} ${pct(clip[0])})` } : null)

const { register, unregister } = usePanzoomRegistry()
const globalOptions = useGlobalGalleryOptions()
const { outlinePhotos, ensureOutlines } = useWingOutlines()
const { lutMap, lutStatus, retainColorFilter, releaseColorFilter } = useColorCalibration()

const effectiveZoom = computed(() => (props.zoomWings === undefined ? globalOptions.zoomWings.value : props.zoomWings))
const effectiveShowBoxes = computed(() => (props.showBoxes === undefined ? globalOptions.showBoxes.value : props.showBoxes))
const effectiveShowOutlines = computed(() => (props.showOutlines === undefined ? globalOptions.showOutlines.value : props.showOutlines))
const effectiveCalibrate = computed(() => (props.calibrateColors === undefined ? globalOptions.calibrateColors.value : props.calibrateColors))

const stageRef = ref(null)
const panzoomLayerRef = ref(null)
const dorsalImgRef = shallowRef(null)
const ventralImgRef = shallowRef(null)

const stageSize = reactive({ width: 0, height: 0 })
const sideLoaded = reactive({ Dorsal: false, Ventral: false })
const sideError = reactive({ Dorsal: false, Ventral: false })
const failedHeic = reactive({ Dorsal: false, Ventral: false })
const retrySeq = reactive({ Dorsal: 0, Ventral: 0 })
const naturalSize = reactive({
  Dorsal: { width: 0, height: 0 },
  Ventral: { width: 0, height: 0 }
})

const boxState = reactive({
  Dorsal: { boxes: [], boxReason: null, loaded: false },
  Ventral: { boxes: [], boxReason: null, loaded: false }
})

// --- Image proxy resolution ---
const { mode: proxyModeRef, tierStatus: tierStatusRef } = getProxyState()
const proxyVersion = computed(() => JSON.stringify({
  mode: proxyModeRef.value,
  tiers: tierStatusRef.value
}))

const resolveUrl = (photo) => {
  void proxyVersion.value
  return photo?.URL_to_view ? getProxiedUrl(photo.URL_to_view, { name: photo.Name || '' }) : ''
}

const dorsalSrc = computed(() => resolveUrl(props.dorsal))
const ventralSrc = computed(() => resolveUrl(props.ventral))
const dorsalOriginalHref = computed(() => (!anonymous.value && props.dorsal?.URL_to_view ? driveViewUrl(props.dorsal.URL_to_view) : ''))
const ventralOriginalHref = computed(() => (!anonymous.value && props.ventral?.URL_to_view ? driveViewUrl(props.ventral.URL_to_view) : ''))

// --- ColorChecker per-side SVG filters ---
const retainedFilters = reactive({ Dorsal: null, Ventral: null })

const releaseManagedFilters = () => {
  if (retainedFilters.Dorsal) {
    releaseColorFilter(retainedFilters.Dorsal)
    retainedFilters.Dorsal = null
  }
  if (retainedFilters.Ventral) {
    releaseColorFilter(retainedFilters.Ventral)
    retainedFilters.Ventral = null
  }
}

const syncManagedFilters = () => {
  releaseManagedFilters()
  if (props.externalFilters || !effectiveCalibrate.value || !props.nearViewport || !lutMap.value) return
  if (props.dorsal?.Name) retainedFilters.Dorsal = retainColorFilter(props.dorsal.Name)
  if (props.ventral?.Name) retainedFilters.Ventral = retainColorFilter(props.ventral.Name)
}

watch(
  [() => props.externalFilters, effectiveCalibrate, () => props.nearViewport, lutMap, () => props.dorsal?.Name, () => props.ventral?.Name],
  syncManagedFilters,
  { immediate: true }
)

const activeDorsalFilterId = computed(() => (props.externalFilters ? props.dorsalFilterId : retainedFilters.Dorsal))
const activeVentralFilterId = computed(() => (props.externalFilters ? props.ventralFilterId : retainedFilters.Ventral))

const dorsalFilterStyle = computed(() => (
  effectiveCalibrate.value && activeDorsalFilterId.value ? { filter: `url(#${activeDorsalFilterId.value})` } : null
))
const ventralFilterStyle = computed(() => (
  effectiveCalibrate.value && activeVentralFilterId.value ? { filter: `url(#${activeVentralFilterId.value})` } : null
))

// Subtle `· orig` badge note only when calibration is active and exactly one half has a ColorChecker LUT.
const dorsalOrigNote = computed(() => (
  effectiveCalibrate.value && lutStatus.value === 'ready' && !activeDorsalFilterId.value && Boolean(activeVentralFilterId.value)
    ? '· orig'
    : ''
))
const ventralOrigNote = computed(() => (
  effectiveCalibrate.value && lutStatus.value === 'ready' && !activeVentralFilterId.value && Boolean(activeDorsalFilterId.value)
    ? '· orig'
    : ''
))

// --- In-memory split metadata & wing outlines from already-loaded wing_outlines.json ---
const dorsalSplitMeta = computed(() =>
  splitMetaFromOutlines(outlinePhotos.value, boxKeyFromName(props.dorsal?.Name), driveFileId(props.dorsal?.URL_to_view))
)
const ventralSplitMeta = computed(() =>
  splitMetaFromOutlines(outlinePhotos.value, boxKeyFromName(props.ventral?.Name), driveFileId(props.ventral?.URL_to_view))
)

const dorsalOutlines = computed(() => {
  const map = outlinePhotos.value
  if (!effectiveShowOutlines.value || !props.nearViewport || !map || !props.dorsal) return []
  return outlinesFor(map, props.dorsal.Name, driveFileId(props.dorsal.URL_to_view))
})
const ventralOutlines = computed(() => {
  const map = outlinePhotos.value
  if (!effectiveShowOutlines.value || !props.nearViewport || !map || !props.ventral) return []
  return outlinesFor(map, props.ventral.Name, driveFileId(props.ventral.URL_to_view))
})

// --- Lazy wing boxes (fallback seam before outlines arrive + Wing boxes overlay) ---
let boxGen = 0
const loadSideBoxes = async () => {
  const gen = ++boxGen
  boxState.Dorsal = { boxes: [], boxReason: null, loaded: false }
  boxState.Ventral = { boxes: [], boxReason: null, loaded: false }
  const dPhoto = props.dorsal
  const vPhoto = props.ventral
  if (!dPhoto || !vPhoto) return
  const [dBoxes, dReason, vBoxes, vReason] = await Promise.all([
    getBoxes(dPhoto.Name, 'current', driveFileId(dPhoto.URL_to_view)),
    getBoxReason(dPhoto.Name),
    getBoxes(vPhoto.Name, 'current', driveFileId(vPhoto.URL_to_view)),
    getBoxReason(vPhoto.Name)
  ])
  if (gen !== boxGen) return
  boxState.Dorsal = { boxes: dBoxes, boxReason: dReason, loaded: true }
  boxState.Ventral = { boxes: vBoxes, boxReason: vReason, loaded: true }
}

const dorsalMeta = computed(() =>
  resolveSideSplitMeta({
    boxes: boxState.Dorsal.boxes,
    splitMeta: dorsalSplitMeta.value
  })
)
const ventralMeta = computed(() =>
  resolveSideSplitMeta({
    boxes: boxState.Ventral.boxes,
    splitMeta: ventralSplitMeta.value
  })
)

const pairEligible = computed(() =>
  canUseSplitComposite(dorsalMeta.value, ventralMeta.value, {
    hasDriveFileD: Boolean(driveFileId(props.dorsal?.URL_to_view)),
    hasDriveFileV: Boolean(driveFileId(props.ventral?.URL_to_view))
  })
)

watch(pairEligible, (ok) => {
  if (!ok) emit('ineligible')
}, { immediate: true })

const layout = computed(() => {
  if (!pairEligible.value) return null
  return computeSplitCompositeLayout({
    containerWidth: stageSize.width,
    containerHeight: stageSize.height,
    dorsal: {
      naturalWidth: naturalSize.Dorsal.width,
      naturalHeight: naturalSize.Dorsal.height,
      meta: dorsalMeta.value
    },
    ventral: {
      naturalWidth: naturalSize.Ventral.width,
      naturalHeight: naturalSize.Ventral.height,
      meta: ventralMeta.value
    },
    zoomWings: effectiveZoom.value
  })
})

// Scale 1 is the view it opens with ("Zoom to wings" or the whole photos). Zooming out from there uncovers the
// rest of the two photos (they are cut only at the seam, see .split-stage--live) until they fit whole.
const panArea = computed(() => splitPanArea(layout.value, stageSize.width, stageSize.height))
const fitScale = computed(() => panArea.value?.minScale ?? 1)

const bothSettled = computed(() =>
  (sideLoaded.Dorsal || sideError.Dorsal || failedHeic.Dorsal) &&
  (sideLoaded.Ventral || sideError.Ventral || failedHeic.Ventral)
)

const dorsalMirrorTitle = computed(() => (layout.value?.left?.mirror ? 'Dorsal (mirrored horizontally for symmetry)' : undefined))
const ventralMirrorTitle = computed(() => (layout.value?.right?.mirror ? 'Ventral (mirrored horizontally for symmetry)' : undefined))

const measureStage = () => {
  const el = stageRef.value
  if (!el) return
  const width = el.clientWidth || 0
  const height = el.clientHeight || 0
  if (width > 0 && height > 0) {
    stageSize.width = width
    stageSize.height = height
  }
}

const fmtConf = (conf) => {
  if (typeof conf !== 'number' || Number.isNaN(conf)) return ''
  return `${Math.round(conf * 100)}%`
}

// --- Image load/error/retry handlers ---
const onSideLoad = (side, event) => {
  const img = event?.target
  notifyTierLoaded(img?.currentSrc || img?.src)
  if (side === 'Dorsal') {
    dorsalImgRef.value = img || null
    naturalSize.Dorsal = { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 }
  } else {
    ventralImgRef.value = img || null
    naturalSize.Ventral = { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 }
  }
  sideLoaded[side] = true
  sideError[side] = false
  measureStage()
}

const onSideError = (side, event) => {
  const photo = side === 'Dorsal' ? props.dorsal : props.ventral
  const target = event?.target
  if (photo && target) {
    const currentSrc = target.currentSrc || target.src
    const next = nextFallbackUrl(photo.URL_to_view, currentSrc, { name: photo.Name || '' })
    if (next.url && next.url !== currentSrc) {
      target.src = next.url
      return
    }
    if (isHeicName(photo.Name) && !anonymous.value) {
      failedHeic[side] = true
      sideError[side] = false
      return
    }
  }
  sideLoaded[side] = false
  sideError[side] = true
}

const retrySide = (side) => {
  sideError[side] = false
  sideLoaded[side] = false
  failedHeic[side] = false
  naturalSize[side] = { width: 0, height: 0 }
  retrySeq[side] += 1
}

// --- Single locked Panzoom over both halves ---
let pzInstance = null

const syncInteractionMode = (pz, scale = pz?.getScale?.() ?? 1) => {
  if (!pz) return
  const { touchAction, cursor } = panzoomInteractionMode(scale / fitScale.value, 1 / fitScale.value)
  pz.setOptions({
    disablePan: scale <= fitScale.value * 1.001,   // nothing is out of view
    touchAction: props.lightbox ? 'none' : touchAction,
    cursor
  })
}

const resetZoom = ({ animate = true } = {}) => {
  if (!pzInstance) return
  pzInstance.reset({ animate })
  syncInteractionMode(pzInstance, 1)
  emit('zoom-change', 1)
}

const clampPan = (view) => clampSplitPan(panArea.value, stageSize.width, stageSize.height, view)

const attachPanzoom = () => {
  if (!props.enablePanzoom || pzInstance) return
  const el = panzoomLayerRef.value
  if (!el || !el.parentElement) return

  const pz = Panzoom(el, {
    maxScale: 8,
    minScale: fitScale.value,
    touchAction: props.lightbox ? 'none' : 'pan-y',
    disablePan: true,
    cursor: 'zoom-in',
    noBind: true,
    setTransform: (layer, { scale, x, y }) => {
      const at = clampPan({ scale, x, y })
      layer.style.transform = `scale(${scale}) translate(${at.x}px, ${at.y}px)`
    }
  })

  if (!props.lightbox) {
    register(pz, () => {
      pz.reset({ animate: true })
      syncInteractionMode(pz, 1)
      emit('zoom-change', 1)
    })
  }

  const ac = new AbortController()
  const { signal } = ac
  const activeTouchIds = new Set()
  let pendingFirstTouch = null

  const onPzDown = (e) => {
    if (e.target?.closest?.('button, a')) return
    if (e.pointerType === 'touch') {
      activeTouchIds.add(e.pointerId)
      if (!props.lightbox && !shouldPanzoomCapturePointer({
        pointerType: e.pointerType,
        scale: pz.getScale() / fitScale.value,
        baseScale: 1 / fitScale.value,
        activeTouchCount: activeTouchIds.size
      })) {
        pendingFirstTouch = e
        return
      }
      if (pendingFirstTouch) {
        pz.handleDown(pendingFirstTouch)
        pendingFirstTouch = null
      }
    }
    pz.handleDown(e)
  }
  const onPzMove = (e) => { pz.handleMove(e) }
  const onPzUp = (e) => {
    if (e.pointerType === 'touch') {
      activeTouchIds.delete(e.pointerId)
      if (activeTouchIds.size === 0) pendingFirstTouch = null
    }
    pz.handleUp(e)
  }

  el.addEventListener('pointerdown', onPzDown, { signal })
  document.addEventListener('pointermove', onPzMove, { passive: true, signal })
  document.addEventListener('pointerup', onPzUp, { passive: true, signal })
  document.addEventListener('pointercancel', onPzUp, { passive: true, signal })

  const wheelHandler = (e) => {
    // In lightbox modal the page behind does not scroll, so plain wheel zooms cleanly;
    // in the gallery grid require Ctrl+wheel so normal vertical scrolling works.
    if (props.lightbox || e.ctrlKey) {
      e.preventDefault()
      pz.zoomWithWheel(e)
    }
  }
  el.parentElement.addEventListener('wheel', wheelHandler, { passive: false, signal })

  el.addEventListener('panzoomzoom', (e) => {
    const scale = e.detail?.scale || 1
    syncInteractionMode(pz, scale)
    emit('zoom-change', scale)
  }, { signal })
  el.addEventListener('panzoomstart', (e) => {
    if (e.detail?.originalEvent?.pointerType === 'mouse' && !pz.getOptions().disablePan) {
      el.style.cursor = 'grabbing'
    }
  }, { signal })
  el.addEventListener('panzoomend', () => {
    syncInteractionMode(pz, pz.getScale())
  }, { signal })
  el.addEventListener('panzoomchange', (e) => {
    const scale = e.detail?.scale || 1
    el.style.setProperty('--pz-scale', String(scale))
    // Panzoom goes on from where the photos were drawn, not from where the pointer asked them to be
    const now = pz.getPan()
    const at = clampPan({ scale: pz.getScale(), ...now })
    if (Math.abs(at.x - now.x) > 0.01 || Math.abs(at.y - now.y) > 0.01) {
      pz.pan(at.x, at.y, { force: true, animate: false, silent: true })
    }
    emit('zoom-change', scale, Math.hypot(at.x, at.y) > 1)
  }, { signal })
  el.addEventListener('panzoomreset', () => {
    syncInteractionMode(pz, 1)
    emit('zoom-change', 1)
  }, { signal })

  pz._ac = ac
  pzInstance = pz
}

const detachPanzoom = () => {
  if (!pzInstance) return
  pzInstance._ac?.abort()
  pzInstance.destroy()
  if (!props.lightbox) unregister(pzInstance)
  pzInstance = null
}

// The photos arrived or the card changed size
watch(panArea, () => {
  if (!pzInstance) return
  pzInstance.setOptions({ minScale: fitScale.value })
  pzInstance.zoom(pzInstance.getScale(), { animate: false })
  syncInteractionMode(pzInstance)
})

// Reset manual pan/zoom offset whenever Zoom-to-wings toggles so the new framing is centered.
watch(effectiveZoom, () => {
  resetZoom({ animate: false })
})

// --- Click-vs-drag gesture guard for lightbox opening / lightbox click-to-zoom ---
let downAt = null
let dragged = false
let clearDragTimer = null
const DRAG_THRESHOLD_PX = 6

const clearGestureState = () => {
  if (clearDragTimer) { clearTimeout(clearDragTimer); clearDragTimer = null }
  downAt = null
  dragged = false
}
const removeGestureWindowListeners = () => {
  window.removeEventListener('pointerup', onPointerEnd, true)
  window.removeEventListener('pointercancel', onPointerCancel, true)
}
const onPointerEnd = () => {
  removeGestureWindowListeners()
  clearDragTimer = setTimeout(clearGestureState, 0)
}
const onPointerCancel = () => {
  removeGestureWindowListeners()
  clearGestureState()
}
const onPointerDown = (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return
  clearGestureState()
  downAt = { x: e.clientX, y: e.clientY }
  window.addEventListener('pointerup', onPointerEnd, { capture: true, once: true })
  window.addEventListener('pointercancel', onPointerCancel, { capture: true, once: true })
}
const onPointerMove = (e) => {
  if (!downAt || dragged) return
  if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > DRAG_THRESHOLD_PX) {
    dragged = true
  }
}

const emitEnlarge = (side = 'Dorsal') => {
  emit('enlarge', {
    side,
    dorsalSrc: dorsalImgRef.value?.currentSrc || dorsalImgRef.value?.src || dorsalSrc.value,
    ventralSrc: ventralImgRef.value?.currentSrc || ventralImgRef.value?.src || ventralSrc.value
  })
}

const onHalfClick = (e, side) => {
  const moved = downAt ? Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) : 0
  const wasDragged = dragged || moved > DRAG_THRESHOLD_PX
  clearGestureState()
  if (wasDragged) return
  if (e.target?.closest?.('a, button')) return

  if (props.lightbox && pzInstance) {
    const scale = pzInstance.getScale()
    if (scale > 1.05) {
      resetZoom({ animate: true })
    } else {
      pzInstance.zoomToPoint(2.25, { clientX: e.clientX, clientY: e.clientY }, { animate: true })
    }
    return
  }

  if (!props.interactive) return
  stageRef.value?.focus?.({ preventScroll: true })
  emitEnlarge(side)
}

// Reset state when specimen pair changes
watch(
  () => `${props.dorsal?.Name || ''}|${props.dorsal?.URL_to_view || ''}|${props.ventral?.Name || ''}|${props.ventral?.URL_to_view || ''}`,
  () => {
    sideLoaded.Dorsal = false
    sideLoaded.Ventral = false
    sideError.Dorsal = false
    sideError.Ventral = false
    failedHeic.Dorsal = false
    failedHeic.Ventral = false
    retrySeq.Dorsal = 0
    retrySeq.Ventral = 0
    naturalSize.Dorsal = { width: 0, height: 0 }
    naturalSize.Ventral = { width: 0, height: 0 }
    dorsalImgRef.value = null
    ventralImgRef.value = null
    resetZoom({ animate: false })
    loadSideBoxes()
  }
)

let resizeObserver = null
onMounted(async () => {
  ensureOutlines()
  await nextTick()
  measureStage()
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(measureStage)
    resizeObserver.observe(stageRef.value)
  }
  attachPanzoom()
  loadSideBoxes()
})

onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  removeGestureWindowListeners()
  clearGestureState()
  releaseManagedFilters()
  detachPanzoom()
})

defineExpose({ resetZoom })
</script>

<template>
  <div
    ref="stageRef"
    class="split-stage"
    :class="{
      'split-stage--publication': anonymous,
      'split-stage--lightbox': lightbox,
      'split-stage--live': enablePanzoom,
      'is-loading': !bothSettled
    }"
    :role="interactive ? 'button' : undefined"
    :tabindex="interactive ? 0 : undefined"
    :aria-label="interactive ? `Enlarge split photo: ${camId || dorsal.Name} dorsal and ventral` : undefined"
    data-testid="split-wing-card"
    @keydown.enter.self.prevent="interactive && emitEnlarge('Dorsal')"
    @keydown.space.self.prevent="interactive && emitEnlarge('Dorsal')"
  >
    <div ref="panzoomLayerRef" class="split-panzoom-layer">
      <!-- Left half: Dorsal -->
      <div
        class="split-half split-half--left"
        data-half="Dorsal"
        @pointerdown.capture="(interactive || lightbox) && onPointerDown($event)"
        @pointermove.capture="(interactive || lightbox) && onPointerMove($event)"
        @click="(interactive || lightbox) && onHalfClick($event, 'Dorsal')"
      >
        <HeicPlaceholder v-if="failedHeic.Dorsal" :url="dorsal.URL_to_view" />
        <div v-else-if="sideError.Dorsal" class="split-error-panel" role="status" data-testid="split-error-dorsal">
          <span class="split-error-text">Dorsal failed to load</span>
          <div class="split-error-actions">
            <button type="button" class="btn btn-sm btn-outline-secondary split-error-btn" @click.stop="retrySide('Dorsal')">
              Retry
            </button>
            <a
              v-if="dorsalOriginalHref"
              class="split-error-link"
              :href="dorsalOriginalHref"
              target="_blank"
              rel="noopener noreferrer"
              @click.stop
            >
              Open original
            </a>
          </div>
        </div>
        <template v-else>
          <div v-if="!sideLoaded.Dorsal" class="split-loading-overlay" aria-hidden="true">
            <span class="split-spinner" />
          </div>
          <div
            class="split-media-frame"
            :class="{ 'split-media-frame--positioned': Boolean(layout?.left) }"
            :style="[layout?.left?.style, clipStyle(dorsalClip)]"
          >
            <img
              ref="dorsalImgRef"
              :key="`${dorsalSrc}|${retrySeq.Dorsal}`"
              :src="dorsalSrc"
              :style="dorsalFilterStyle"
              class="split-img"
              :class="{ 'split-img--pending': !sideLoaded.Dorsal }"
              :loading="loading"
              referrerpolicy="no-referrer"
              draggable="false"
              data-side="Dorsal"
              :data-mirrored="layout?.left?.mirror ? 'true' : undefined"
              :alt="altFor('Dorsal')"
              @load="onSideLoad('Dorsal', $event)"
              @error="onSideError('Dorsal', $event)"
            >
            <svg
              v-if="effectiveShowBoxes && boxState.Dorsal.boxes.length"
              class="wing-overlay"
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                v-for="(b, bi) in boxState.Dorsal.boxes"
                :key="'db-' + bi"
                :x="b.box[0]"
                :y="b.box[1]"
                :width="Math.max(0, b.box[2] - b.box[0])"
                :height="Math.max(0, b.box[3] - b.box[1])"
                class="wing-rect"
              />
            </svg>
            <svg
              v-if="dorsalOutlines.length"
              class="wing-overlay"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path
                v-for="(w, wi) in dorsalOutlines"
                :key="'do-' + wi"
                :d="w.d"
                :class="w.kind === 'fw' ? 'wing-outline-fw' : 'wing-outline-hw'"
              />
            </svg>
            <template v-if="effectiveShowBoxes">
              <span
                v-for="(b, bi) in boxState.Dorsal.boxes"
                :key="'dlbl-' + bi"
                class="wing-conf"
                :class="{ 'wing-conf--mirrored': layout?.left?.mirror }"
                :style="{
                  left: ((layout?.left?.mirror ? b.box[2] : b.box[0]) * 100) + '%',
                  top: (b.box[1] * 100) + '%'
                }"
              >{{ fmtConf(b.conf) }}</span>
            </template>
          </div>
        </template>
        <div
          v-if="(effectiveShowBoxes || effectiveZoom) && boxState.Dorsal.loaded && !boxState.Dorsal.boxes.length && boxState.Dorsal.boxReason?.reason"
          class="box-status small"
          role="status"
        >
          {{ boxState.Dorsal.boxReason.reason }}
        </div>
      </div>

      <!-- Right half: Ventral -->
      <div
        class="split-half split-half--right"
        data-half="Ventral"
        @pointerdown.capture="(interactive || lightbox) && onPointerDown($event)"
        @pointermove.capture="(interactive || lightbox) && onPointerMove($event)"
        @click="(interactive || lightbox) && onHalfClick($event, 'Ventral')"
      >
        <HeicPlaceholder v-if="failedHeic.Ventral" :url="ventral.URL_to_view" />
        <div v-else-if="sideError.Ventral" class="split-error-panel" role="status" data-testid="split-error-ventral">
          <span class="split-error-text">Ventral failed to load</span>
          <div class="split-error-actions">
            <button type="button" class="btn btn-sm btn-outline-secondary split-error-btn" @click.stop="retrySide('Ventral')">
              Retry
            </button>
            <a
              v-if="ventralOriginalHref"
              class="split-error-link"
              :href="ventralOriginalHref"
              target="_blank"
              rel="noopener noreferrer"
              @click.stop
            >
              Open original
            </a>
          </div>
        </div>
        <template v-else>
          <div v-if="!sideLoaded.Ventral" class="split-loading-overlay" aria-hidden="true">
            <span class="split-spinner" />
          </div>
          <div
            class="split-media-frame"
            :class="{ 'split-media-frame--positioned': Boolean(layout?.right) }"
            :style="[layout?.right?.style, clipStyle(ventralClip)]"
          >
            <img
              ref="ventralImgRef"
              :key="`${ventralSrc}|${retrySeq.Ventral}`"
              :src="ventralSrc"
              :style="ventralFilterStyle"
              class="split-img"
              :class="{ 'split-img--pending': !sideLoaded.Ventral }"
              :loading="loading"
              referrerpolicy="no-referrer"
              draggable="false"
              data-side="Ventral"
              :data-mirrored="layout?.right?.mirror ? 'true' : undefined"
              :alt="altFor('Ventral')"
              @load="onSideLoad('Ventral', $event)"
              @error="onSideError('Ventral', $event)"
            >
            <svg
              v-if="effectiveShowBoxes && boxState.Ventral.boxes.length"
              class="wing-overlay"
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                v-for="(b, bi) in boxState.Ventral.boxes"
                :key="'vb-' + bi"
                :x="b.box[0]"
                :y="b.box[1]"
                :width="Math.max(0, b.box[2] - b.box[0])"
                :height="Math.max(0, b.box[3] - b.box[1])"
                class="wing-rect"
              />
            </svg>
            <svg
              v-if="ventralOutlines.length"
              class="wing-overlay"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path
                v-for="(w, wi) in ventralOutlines"
                :key="'vo-' + wi"
                :d="w.d"
                :class="w.kind === 'fw' ? 'wing-outline-fw' : 'wing-outline-hw'"
              />
            </svg>
            <template v-if="effectiveShowBoxes">
              <span
                v-for="(b, bi) in boxState.Ventral.boxes"
                :key="'vlbl-' + bi"
                class="wing-conf"
                :class="{ 'wing-conf--mirrored': layout?.right?.mirror }"
                :style="{
                  left: ((layout?.right?.mirror ? b.box[2] : b.box[0]) * 100) + '%',
                  top: (b.box[1] * 100) + '%'
                }"
              >{{ fmtConf(b.conf) }}</span>
            </template>
          </div>
        </template>
        <div
          v-if="(effectiveShowBoxes || effectiveZoom) && boxState.Ventral.loaded && !boxState.Ventral.boxes.length && boxState.Ventral.boxReason?.reason"
          class="box-status small"
          role="status"
        >
          {{ boxState.Ventral.boxReason.reason }}
        </div>
      </div>
    </div>

    <!-- Fixed corner badges outside panzoom layer so they never drift or obscure wings -->
    <span
      class="split-badge split-badge--dorsal"
      :class="{ 'split-badge--mirrored': Boolean(dorsalMirrorTitle) }"
      :title="dorsalMirrorTitle"
      data-badge="Dorsal"
      aria-hidden="true"
    >
      D<span v-if="dorsalOrigNote" class="split-badge-note">{{ ` ${dorsalOrigNote}` }}</span>
    </span>
    <span
      class="split-badge split-badge--ventral"
      :class="{ 'split-badge--mirrored': Boolean(ventralMirrorTitle) }"
      :title="ventralMirrorTitle"
      data-badge="Ventral"
      aria-hidden="true"
    >
      V<span v-if="ventralOrigNote" class="split-badge-note">{{ ` ${ventralOrigNote}` }}</span>
    </span>
  </div>
</template>

<style scoped>
.split-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 2;
  overflow: hidden;
  border-radius: 6px;
  background: var(--wg-line, #e2e8f0);
  user-select: none;
}

.split-stage:focus-visible {
  outline: 2px solid var(--wg-focus, #3b82f6);
  outline-offset: 2px;
}

.split-stage.is-loading {
  background: var(--wg-line, #e2e8f0);
}

.split-stage--lightbox {
  aspect-ratio: auto;
  height: 100%;
  background: #111;
  border-radius: 4px;
}

.split-stage--lightbox.is-loading {
  background: #14171d;
}

/* Single locked panzoom target across both halves; stays horizontal even on 390px phones */
.split-panzoom-layer {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 0;
  transform-origin: 50% 50%;
}

.split-half {
  position: relative;
  overflow: hidden;
  min-width: 0;
  min-height: 0;
  cursor: inherit;
}

/* Crisp center seam hairline so white-on-white 2-wing mirrored pairs stay clearly divided */
.split-half--left::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 1px;
  background: rgba(128, 128, 128, 0.42);
  pointer-events: none;
  z-index: 2;
}

/* With pan and zoom each photo is cut only at the seam: the stage cuts the rest, so zooming out uncovers it */
.split-stage--live .split-half { overflow: visible; }
.split-stage--live .split-half--left { clip-path: inset(-1000% 0 -1000% -1000%); }
.split-stage--live .split-half--right { clip-path: inset(-1000% -1000% -1000% 0); }
.split-stage--live .split-half--left::after {
  top: -1000%;
  bottom: -1000%;
  width: calc(1px / var(--pz-scale, 1));
}

.split-loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 1;
}

.split-spinner {
  width: 24px;
  height: 24px;
  border: 2.5px solid rgba(128, 128, 128, 0.28);
  border-top-color: var(--bs-primary, #3b82f6);
  border-radius: 50%;
  animation: split-spin 0.85s linear infinite;
}

@keyframes split-spin {
  to { transform: rotate(360deg); }
}

.split-error-panel {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  padding: 0.75rem;
  text-align: center;
  background: rgba(15, 18, 24, 0.08);
  color: var(--bs-body-color, #475569);
  font-size: 0.8rem;
  z-index: 2;
}

.split-stage--lightbox .split-error-panel {
  background: rgba(255, 255, 255, 0.06);
  color: #dee2e6;
}

.split-error-text {
  font-weight: 600;
}

.split-error-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
}

.split-error-btn {
  padding: 0.1rem 0.5rem;
  font-size: 0.75rem;
}

.split-error-link {
  font-size: 0.75rem;
  text-decoration: underline;
}

.split-media-frame {
  position: relative;
  width: 100%;
  height: 100%;
  line-height: 0;
}

.split-media-frame--positioned {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
}

.split-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  max-width: none;
  max-height: none;
  user-select: none;
  pointer-events: none;
}

.split-media-frame--positioned .split-img {
  object-fit: fill;
}

.split-img--pending {
  visibility: hidden;
}

/* SVG overlays sit inside split-media-frame so they align and mirror identically to the photo */
.wing-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.wing-outline-fw,
.wing-outline-hw {
  stroke-width: calc(1.5px / var(--pz-scale, 1));
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

.wing-outline-fw {
  fill: rgba(255, 122, 0, 0.22);
  stroke: #ff7a00;
}

.wing-outline-hw {
  fill: rgba(0, 170, 255, 0.22);
  stroke: #00aaff;
}

.wing-rect {
  fill: none;
  stroke: #00e0ff;
  stroke-width: calc(2px / var(--pz-scale, 1));
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.wing-conf {
  position: absolute;
  transform: translateY(-100%);
  background: #00e0ff;
  color: #003a44;
  font-size: 9px;
  font-weight: 700;
  line-height: 1.1;
  padding: 0 2px;
  border-radius: 2px;
  pointer-events: none;
  white-space: nowrap;
}

.wing-conf--mirrored {
  transform-origin: 0 0;
  transform: translateY(-100%) scaleX(-1);
}

.box-status {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 28px;
  padding: 2px 4px;
  line-height: 1.2;
  background: rgba(255, 255, 255, 0.88);
  color: #475569;
  border-radius: 3px;
  pointer-events: none;
  z-index: 3;
}

.split-badge {
  position: absolute;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(15, 18, 24, 0.78);
  color: #f8fafc;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.25;
  pointer-events: none;
  z-index: 4;
  backdrop-filter: blur(4px);
}

.split-badge--mirrored {
  pointer-events: auto;
  cursor: help;
}

.split-badge--dorsal {
  left: 8px;
}

.split-badge--ventral {
  right: 8px;
}

.split-badge-note {
  font-weight: 500;
  font-size: 10px;
  opacity: 0.88;
}

@media (max-width: 575.98px) {
  .split-badge {
    bottom: 6px;
    padding: 1px 6px;
    font-size: 10px;
  }
  .split-badge--dorsal {
    left: 6px;
  }
  .split-badge--ventral {
    right: 6px;
  }
}
</style>
