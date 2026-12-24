<script setup>
import Panzoom from '@panzoom/panzoom'
import { onMounted, onBeforeUnmount, ref, reactive, computed, watch, nextTick } from 'vue'
import { usePanzoomRegistry } from '../composables/usePanzoomRegistry.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { getBoxes, getBoxReason, outlinesFor, driveFileId } from '../composables/useCurationData.js'
import { useWingOutlines } from '../composables/useWingOutlines.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { useNearViewport } from '../composables/useNearViewport.js'
import { getProxiedUrl, nextFallbackUrl, notifyTierLoaded, getProxyState, isHeicName } from '../utils/imageProxy.js'
import HeicPlaceholder from './HeicPlaceholder.vue'
import SplitWingCard from './SplitWingCard.vue'
import { unionBox, unionBoxScale } from '../utils/wingBoxes.js'
import { evaluateSplitEligibility, selectSplitPair } from '../utils/wingComposite.js'
import { panzoomInteractionMode, shouldPanzoomCapturePointer } from '../utils/photoInteraction.js'
import PredictionPanel from './PredictionPanel.vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import EnvelopeCrop from './EnvelopeCrop.vue'
import SpecimenFacts from './SpecimenFacts.vue'
import { envelopeCrop, specimenEnvelope, useEnvelopeCrop } from '../composables/useEnvelopeCrop.js'
import { ENVELOPE_SIDE, isFocusedView, isSplitSide } from '../utils/galleryViews.js'
import { isAboveGenus, recordedTaxonomy } from '../utils/taxonomy.js'

const props = defineProps({
  item: Object,
  side: String
})

const { register, unregister } = usePanzoomRegistry()
const { showBoxes, zoomWings, showOutlines, calibrateColors, columns } = useGlobalGalleryOptions()
const { lutMap, retainColorFilter, releaseColorFilter } = useColorCalibration()

// Wing outlines: one small SVG per photo, only while the card is near the viewport.
const cardRef = ref(null)
const nearViewport = useNearViewport(cardRef)
const { outlinePhotos, outlineStatus, ensureOutlines } = useWingOutlines()
const photoOutlines = computed(() => {
  const map = outlinePhotos.value
  if (!showOutlines.value || !nearViewport.value || !map) return []
  return shownPhotos.value.map(photo => outlinesFor(map, photo.Name, driveFileId(photo.URL_to_view)))
})
const outlinesOf = (index) => photoOutlines.value[index] || []

// Color calibration: retain per-photo SVG filters only while calibrateColors is ON
// and this card is near the viewport, releasing them when scrolled away or unmounted.
const colorFilterIds = ref([])
const releaseRetainedFilters = () => {
  for (const id of colorFilterIds.value) releaseColorFilter(id)
  colorFilterIds.value = []
}
const syncColorFilters = () => {
  releaseRetainedFilters()
  if (showSplitComposite.value || showSplitPending.value || !calibrateColors.value || !nearViewport.value || !lutMap.value) return
  colorFilterIds.value = shownPhotos.value.map(photo => retainColorFilter(photo.Name))
}
const filterStyleFor = (index) => {
  const id = colorFilterIds.value[index]
  return id ? { filter: `url(#${id})` } : null
}

const imgRefs = ref([])
const layerRefs = ref([])

// Per-photo curation state, keyed by render index.
//   boxes:  array of { box:[x1,y1,x2,y2], conf }
//   loaded: whether a fetch for this photo has resolved
const photoState = reactive({})

// --- IMAGE PROXY LOGIC ---
const { mode: proxyModeRef, tierStatus: tierStatusRef } = getProxyState()

const proxyVersion = computed(() => JSON.stringify({
  mode: proxyModeRef.value,
  tiers: tierStatusRef.value
}))

const resolvePhotoUrl = (url, name = '') => {
  void proxyVersion.value
  return getProxiedUrl(url, { name })
}

// HEIC photos that wsrv.nl could not convert, after one retry (a first conversion can time out):
// a placeholder with a link to the file on Drive
const failedHeic = reactive({})

const handleImgError = (e, originalUrl, name = '') => {
  const currentSrc = e.target.currentSrc || e.target.src
  const next = nextFallbackUrl(originalUrl, currentSrc, { name })
  if (next.url) {
    e.target.src = next.url
    return
  }
  if (isHeicName(name)) failedHeic[name] = true
}
// -------------------------

// --- Panzoom ---
// Attached to the .zoom-layer (NOT the <img>) so the image and its wing-box
// overlay pan/zoom together. Stays live in every mode; "zoom to wings" just sets
// the initial frame via panzoom (see applyWingFrame) instead of replacing it.
const pzInstances = []   // parallels layerRefs by index

const syncInteractionMode = (pz, scale = pz?.getScale?.() ?? 1) => {
  if (!pz) return
  const { disablePan, touchAction, cursor } = panzoomInteractionMode(scale, pz._baseScale || 1)
  pz.setOptions({ disablePan, touchAction, cursor })
}

const initZoom = (el, index) => {
  if (!el) return null

  // noBind: true lets us forward pointer events via AbortController while leaving
  // single-finger touch gestures to the browser at neutral / automatic wing framing
  // so vertical page scrolling works natively on phones.
  const pz = Panzoom(el, {
    maxScale: 8,
    minScale: 0.5,
    touchAction: 'pan-y',
    disablePan: true,
    cursor: 'zoom-in',   // a click opens the photo large (see enlarge)
    noBind: true
  })
  pz._baseScale = 1

  register(pz, () => {
    if (zoomWings.value && photoState[index]?.loaded) {
      applyWingFrame(index)
    } else {
      pz._baseScale = 1
      pz.reset({ animate: true })
      syncInteractionMode(pz, 1)
    }
  })

  const ac = new AbortController()
  const { signal } = ac

  const activeTouchIds = new Set()
  let pendingFirstTouch = null
  const onPzDown = (e) => {
    if (e.pointerType === 'touch') {
      activeTouchIds.add(e.pointerId)
      if (!shouldPanzoomCapturePointer({
        pointerType: e.pointerType,
        scale: pz.getScale(),
        baseScale: pz._baseScale || 1,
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
    if (e.ctrlKey) {
      e.preventDefault()
      pz.zoomWithWheel(e)
    }
  }
  el.parentElement.addEventListener('wheel', wheelHandler, { signal })

  el.addEventListener('panzoomzoom', (e) => {
    syncInteractionMode(pz, e.detail.scale)
  }, { signal })

  el.addEventListener('panzoomstart', (e) => {
    if (e.detail?.originalEvent?.pointerType === 'mouse' && !pz.getOptions().disablePan) {
      el.style.cursor = 'grabbing'
    }
  }, { signal })

  el.addEventListener('panzoomend', () => {
    syncInteractionMode(pz, pz.getScale())
  }, { signal })

  // non-scaling-stroke ignores the layer's CSS transform: thin the overlay
  // strokes by the zoom so they stay ~1.5 px on screen.
  el.addEventListener('panzoomchange', (e) => {
    el.style.setProperty('--pz-scale', String(e.detail.scale || 1))
  }, { signal })

  el.addEventListener('panzoomreset', () => {
    pz._baseScale = 1
    syncInteractionMode(pz, 1)
  }, { signal })

  // @panzoom/panzoom schedules its own `setTimeout(() => pan(startX, startY, { force: true }))`
  // during construction, which can overwrite an immediate cached-data wing crop.
  // Re-apply after that timer fires so cached Side switches always stay centered.
  pz._initTimer = setTimeout(() => {
    pz._initTimer = null
    if (pzInstances[index] === pz && zoomWings.value && photoState[index]?.loaded) {
      applyWingFrame(index)
    }
  }, 0)

  pz._ac = ac
  return pz
}

const destroyPz = (pz) => {
  if (!pz) return
  if (pz._initTimer) { clearTimeout(pz._initTimer); pz._initTimer = null }
  pz._ac?.abort()
  pz.destroy()
  unregister(pz)
}

const attachPanzoomAll = () => {
  layerRefs.value.forEach((el, i) => {
    if (el && !pzInstances[i]) {
      pzInstances[i] = initZoom(el, i)
    }
  })
}

const detachPanzoomAll = () => {
  pzInstances.forEach((pz) => destroyPz(pz))
  pzInstances.length = 0
}

// --- Wing-box loading (lazy, on first need per photo) ---
let boxGen = 0
const ensureBoxes = async (index, photo) => {
  const gen = boxGen
  if (photoState[index] && photoState[index].loaded) return
  if (!photoState[index]) photoState[index] = { boxes: [], loaded: false }
  const name = photo.Name
  const [boxes, boxReason] = await Promise.all([getBoxes(name, 'current', driveFileId(photo.URL_to_view)), getBoxReason(name)])
  if (gen !== boxGen) return
  photoState[index] = { boxes, boxReason, loaded: true }
}

// Returns a promise that resolves once every visible photo's boxes are in
// photoState, so callers can `await` it before framing (avoids a race where
// framing runs before the boxes have loaded).
const loadVisibleBoxes = () => {
  const photos = shownPhotos.value
  return Promise.all(photos.map((photo, index) => ensureBoxes(index, photo)))
}

// Frame the union wing bbox THROUGH panzoom, so the user can keep zooming/panning
// from there. Panzoom transform is `scale(S) translate(Xpx,Ypx)` about the layer's
// centre, so to put the bbox centre (cx,cy) at the viewport centre: X=W(0.5-cx),
// Y=H(0.5-cy). No-op (and retried later) until both boxes and image size are ready.
const applyWingFrame = (index) => {
  const el = layerRefs.value[index]
  const pz = pzInstances[index]
  const st = photoState[index]
  if (!el || !pz || !st || !st.loaded) return
  // The box is already padded (1.5 % of the photo's shorter side for the
  // Database Manager's boxes): frame it as is, filling the photo's frame.
  const u = unionBox(st.boxes, { padding: 0, aspect: null })
  if (!u) {
    pz._baseScale = 1
    pz.reset({ animate: false })
    syncInteractionMode(pz, 1)
    return
  }
  const W = el.offsetWidth, H = el.offsetHeight
  if (!W || !H) return
  const cx = (u.x1 + u.x2) / 2, cy = (u.y1 + u.y2) / 2
  const scale = unionBoxScale(u, 8, 1)
  pz._baseScale = scale
  pz.zoom(scale, { animate: false })
  // force: true — pan() is a no-op while disablePan is set (the panel's default),
  // which would frame off-centre wings on the image middle instead of the bbox.
  pz.pan(W * (0.5 - cx), H * (0.5 - cy), { animate: false, force: true })
  syncInteractionMode(pz, scale)
}

const applyWingFramesAll = () => shownPhotos.value.forEach((_, i) => applyWingFrame(i))

// Photos that have arrived (by file name): until then the frame is a tinted 3:2 slot.
const loadedPhotos = reactive({})

// img onload: dimensions are now known, so (re)apply the wing frame if active.
const onImgLoad = (e, index, photo) => {
  notifyTierLoaded(e?.target?.currentSrc || e?.target?.src)
  if (photo) loadedPhotos[photo.Name] = true
  if (zoomWings.value) applyWingFrame(index)
}

const boxesFor = (index) => {
  const st = photoState[index]
  return st && st.loaded ? st.boxes : []
}

const boxReasonFor = (index) => {
  const st = photoState[index]
  return st && st.loaded ? st.boxReason : null
}

const fmtConf = (conf) => {
  if (typeof conf !== 'number' || Number.isNaN(conf)) return ''
  return `${Math.round(conf * 100)}%`
}

// --- Enlarge: a click or tap on a photo (without dragging) or Enter/Space
// on it opens the lightbox with the image the card already shows — works whether
// "Zoom to wings" is ON or OFF while dragging a zoomed photo still pans smoothly.
const { openLightbox } = usePhotoLightbox()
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
  // Keep `dragged` through the synchronous click right after pointerup, then clear
  // so a drag ending outside the photo never swallows a later synthetic/keyboard click.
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
const viewName = (photo) => {
  const name = String(photo?.Name || '')
  const dm = name.match(/(?:^|[^a-z])d(\d*)\.[a-z0-9]+$/i)
  if (dm) return dm[1] ? `dorsal ${dm[1]}` : 'dorsal'
  const vm = name.match(/(?:^|[^a-z])v(\d*)\.[a-z0-9]+$/i)
  if (vm) return vm[1] ? `ventral ${vm[1]}` : 'ventral'
  return ''
}
const photoCaption = (photo) => [props.item.CAM_ID, viewName(photo)].filter(Boolean).join(' ')
const buildLightboxPhotos = (overrides = {}) => {
  const shown = shownPhotos.value
  const all = photosForSide('Dorsal and Ventral')
  const photos = all.map(p => {
    const i = shown.findIndex(q => q.Name === p.Name)
    const img = i >= 0 ? imgRefs.value[i] : null
    return {
      src: overrides[p.Name] || img?.currentSrc || img?.src || resolvePhotoUrl(p.URL_to_view, p.Name),
      originalUrl: p.URL_to_view,
      name: p.Name,
      alt: `${photoCaption(p)}, large`,
      caption: photoCaption(p),
    }
  })
  return { all, photos }
}
const lightboxSplitPair = () => {
  const pair = candidateSplitPair.value
  if (!pair || splitDisqualified.value) return null
  const hasDrive = Boolean(driveFileId(pair.dorsal.URL_to_view) || driveFileId(pair.ventral.URL_to_view))
  if (!hasDrive && !outlinePhotos.value) return null
  if (outlineStatus.value === 'ready' && splitDecision.value.status === 'ineligible' && splitDecision.value.reason !== 'mirrored_full_tray') {
    return null
  }
  return { dorsal: pair.dorsal, ventral: pair.ventral, camId: props.item.CAM_ID }
}
// The lightbox gets all of the card's photos (dorsal and ventral,
// whatever the Side option shows), so the arrow keys flip between them.
const enlarge = (index, photo, crop = null) => {
  const { all, photos } = buildLightboxPhotos()
  openLightbox({
    photos,
    index: Math.max(0, all.findIndex(p => p.Name === photo.Name)),
    splitPair: lightboxSplitPair(),
    initialView: 'photo',
    crop
  })
}
const enlargeFromSplit = ({ side: clickedSide, dorsalSrc, ventralSrc } = {}) => {
  const pair = candidateSplitPair.value
  if (!pair) return
  const overrides = {}
  if (dorsalSrc) overrides[pair.dorsal.Name] = dorsalSrc
  if (ventralSrc) overrides[pair.ventral.Name] = ventralSrc
  const { all, photos } = buildLightboxPhotos(overrides)
  const targetPhoto = clickedSide === 'Ventral' ? pair.ventral : pair.dorsal
  openLightbox({
    photos,
    index: Math.max(0, all.findIndex(p => p.Name === targetPhoto.Name)),
    splitPair: lightboxSplitPair(),
    initialView: 'split'
  })
}
const openExtraPhoto = () => {
  const firstExtra = splitExtras.value[0]
  if (!firstExtra) return
  const { all, photos } = buildLightboxPhotos()
  openLightbox({
    photos,
    index: Math.max(0, all.findIndex(p => p.Name === firstExtra.Name)),
    splitPair: lightboxSplitPair(),
    initialView: 'photo'
  })
}
const onPhotoClick = (e, index, photo) => {
  const moved = downAt ? Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) : 0
  const wasDragged = dragged || moved > DRAG_THRESHOLD_PX
  clearGestureState()
  if (wasDragged) return   // dragging pans the photo without opening the lightbox
  if (e.target?.closest?.('a')) return   // let HEIC placeholder link work directly
  // panzoom's pointerdown keeps the photo from taking focus; give it focus so closing returns here
  e.currentTarget?.focus?.({ preventScroll: true })
  enlarge(index, photo)
}

// --- Reactive orchestration --------------------------------------------

// Zoom-to-wings keeps panzoom LIVE and just sets the initial frame. When it turns
// on, load boxes then frame each photo; when off, reset every instance to neutral.
watch(zoomWings, async (on) => {
  if (showSplitComposite.value || showSplitPending.value) return
  if (on) {
    await loadVisibleBoxes()
    await nextTick()
    if (zoomWings.value && !showSplitComposite.value && !showSplitPending.value) applyWingFramesAll()
  } else {
    pzInstances.forEach(pz => {
      if (!pz) return
      pz._baseScale = 1
      pz.reset({ animate: false })
      syncInteractionMode(pz, 1)
    })
  }
})

// Boxes are needed when overlays are on OR when zooming to wings.
watch([showBoxes, zoomWings], ([sb, zw]) => {
  if (!showSplitComposite.value && !showSplitPending.value && (sb || zw)) loadVisibleBoxes()
})

onMounted(async () => {
  await nextTick()
  if (showSplitComposite.value || showSplitPending.value) return
  attachPanzoomAll()
  if (showBoxes.value || zoomWings.value) {
    await loadVisibleBoxes()
    await nextTick()
    if (zoomWings.value && !showSplitComposite.value && !showSplitPending.value) applyWingFramesAll()
  }
})

onBeforeUnmount(() => {
  removeGestureWindowListeners()
  clearGestureState()
  releaseRetainedFilters()
  detachPanzoomAll()
})

function photosForSide(side = props.side) {
  let raw = []
  if (props.item.all_photos && props.item.all_photos.length > 0) {
    raw = props.item.all_photos
  } else {
    if (props.item.URLd) raw.push({ URL_to_view: props.item.URLd, Name: `${props.item.CAM_ID}d.JPG` })
    if (props.item.URLv) raw.push({ URL_to_view: props.item.URLv, Name: `${props.item.CAM_ID}v.JPG` })
  }

  let list = raw
  if (side === 'Dorsal') {
    list = raw.filter(p => /[d]\d*\./i.test(String(p?.Name || '')))
  } else if (side === 'Ventral') {
    list = raw.filter(p => /[v]\d*\./i.test(String(p?.Name || '')))
  }

  return [...list].sort((a, b) => {
    const nameA = a.Name.toLowerCase()
    const nameB = b.Name.toLowerCase()
    const isDorsalA = nameA.includes('d.jpg')
    const isDorsalB = nameB.includes('d.jpg')
    const isVentralA = nameA.includes('v.jpg')
    const isVentralB = nameB.includes('v.jpg')

    if (isDorsalA && !isDorsalB) return -1
    if (!isDorsalA && isDorsalB) return 1
    if (isVentralA && !isVentralB) return -1
    if (!isVentralA && isVentralB) return 1
    return nameA.localeCompare(nameB)
  })
}

const shownPhotos = computed(() => photosForSide(props.side))

const candidateSplitPair = computed(() => selectSplitPair(photosForSide('Dorsal and Ventral')))
const splitDisqualified = ref(false)

watch(
  [() => props.side, candidateSplitPair],
  ([currentSide, pair]) => {
    if (isSplitSide(currentSide) && pair) ensureOutlines()
  },
  { immediate: true }
)

const splitDecision = computed(() => {
  const pair = candidateSplitPair.value
  if (!pair || splitDisqualified.value) {
    return { status: 'ineligible', reason: 'missing_or_disqualified', dorsalMeta: null, ventralMeta: null, needsMirror: false }
  }
  return evaluateSplitEligibility({
    dorsal: pair.dorsal,
    ventral: pair.ventral,
    outlinePhotos: outlinePhotos.value,
    outlineStatus: outlineStatus.value,
    zoomWings: zoomWings.value
  })
})

const showSplitPending = computed(() => isSplitSide(props.side) && splitDecision.value.status === 'pending')
const showSplitComposite = computed(() => isSplitSide(props.side) && splitDecision.value.status === 'eligible')
// Envelope + D | V: the envelope column exists only for a specimen whose own photo has a valid box
const { manifest: envelopes } = useEnvelopeCrop()
const envelopeRejected = ref(false)
const envelope = computed(() => (props.side === ENVELOPE_SIDE && !envelopeRejected.value
  ? specimenEnvelope(envelopes.value, photosForSide('Dorsal and Ventral')) : null))
watch(() => props.item, () => { envelopeRejected.value = false })
const enlargeEnvelope = () => {
  if (!envelope.value) return
  const { photo, entry } = envelope.value
  enlarge(-1, photo, { crop: (natural) => envelopeCrop(entry, natural), turn: entry.turn, label: 'Handwritten specimen envelope' })
}

const focused = computed(() => isFocusedView(props.side, columns.value))
const recorded = computed(() => recordedTaxonomy(props.item))
const subspeciesEpithet = computed(() => recorded.value.subspecies.slice(recorded.value.species.length).trim())

const splitExtras = computed(() => candidateSplitPair.value?.extras || [])

watch([calibrateColors, nearViewport, lutMap, shownPhotos, showSplitComposite, showSplitPending], () => {
  syncColorFilters()
}, { immediate: true })

watch([() => props.item, () => props.side], () => {
  splitDisqualified.value = false
})

watch([() => props.item, () => props.side, showSplitComposite, showSplitPending], async () => {
  boxGen += 1
  for (const key of Object.keys(photoState)) delete photoState[key]
  await nextTick()
  detachPanzoomAll()
  if (showSplitComposite.value || showSplitPending.value) return
  attachPanzoomAll()
  if (showBoxes.value || zoomWings.value) {
    await loadVisibleBoxes()
    await nextTick()
    if (zoomWings.value && !showSplitComposite.value && !showSplitPending.value) applyWingFramesAll()
  }
})
</script>

<template>
  <div ref="cardRef" class="gallery-card spec-card" :class="{ focused }">
    <header class="spec-head">
      <span v-if="recorded.species" class="wg-tag wg-tag--recorded">Recorded</span>
      <h5 class="spec-title"><template v-if="isAboveGenus(recorded.species)">{{ recorded.species }}</template><em v-else-if="recorded.species">{{ recorded.species }}</em><template v-else>No species recorded</template><small v-if="subspeciesEpithet">{{ subspeciesEpithet.startsWith('ssp') ? ' ' : ' ssp. ' }}<em>{{ subspeciesEpithet }}</em></small></h5>
      <span class="spec-code">{{ item.CAM_ID }}</span>
    </header>

    <div class="spec-main" :class="{ 'with-envelope': envelope }">
    <EnvelopeCrop v-if="envelope && nearViewport" class="spec-envelope" :photo="envelope.photo" :entry="envelope.entry" @enlarge="enlargeEnvelope" @reject="envelopeRejected = true" />
    <div v-else-if="envelope" class="spec-envelope" aria-hidden="true"></div>
    <div class="spec-media">
    <div v-if="showSplitPending" class="photo-grid-container photo-grid-container--split">
      <div class="split-pending-placeholder" role="status" aria-label="Loading wing layout" data-testid="split-pending-placeholder">
        <span class="split-pending-spinner" aria-hidden="true" />
      </div>
    </div>
    <div v-else-if="showSplitComposite" class="photo-grid-container photo-grid-container--split">
      <SplitWingCard
        :dorsal="candidateSplitPair.dorsal"
        :ventral="candidateSplitPair.ventral"
        :cam-id="item.CAM_ID"
        :near-viewport="nearViewport"
        @enlarge="enlargeFromSplit"
        @ineligible="splitDisqualified = true"
      />
        <button
          v-if="splitExtras.length"
          type="button"
          class="split-extras-chip"
          data-testid="split-extras-chip"
          :aria-label="`View ${splitExtras.length} additional ${splitExtras.length === 1 ? 'photo' : 'photos'} of ${item.CAM_ID}`"
          @click="openExtraPhoto"
        >
          <span>+{{ splitExtras.length }}<span class="split-extras-noun">{{ splitExtras.length === 1 ? ' photo' : ' photos' }}</span></span>
        </button>
    </div>
    <div v-else class="photo-grid-container">
       <div v-for="(photo, index) in shownPhotos" :key="index" class="img-wrapper" :class="{ 'is-loading': !loadedPhotos[photo.Name] }"
         role="button" tabindex="0" :aria-label="`Enlarge photo: ${photoCaption(photo)}`"
         @pointerdown.capture="onPointerDown" @pointermove.capture="onPointerMove" @click="onPhotoClick($event, index, photo)"
         @keydown.enter.self.prevent="enlarge(index, photo)" @keydown.space.self.prevent="enlarge(index, photo)">
         <!-- zoom-layer holds img + overlay together so the SVG zooms WITH the image -->
         <!-- a HEIC photo that could not be converted: placeholder with a link to the file -->
         <HeicPlaceholder v-if="failedHeic[photo.Name]" :url="photo.URL_to_view" />
         <div
           v-else
           class="zoom-layer"
           :ref="el => layerRefs[index] = el"
         >
           <img
             :ref="el => imgRefs[index] = el"
             :src="resolvePhotoUrl(photo.URL_to_view, photo.Name)"
             :style="filterStyleFor(index)"
             class="panzoom-img"
             loading="lazy"
             referrerpolicy="no-referrer"
             :alt="photo.Name"
             @load="(e) => onImgLoad(e, index, photo)"
             @error="(e) => handleImgError(e, photo.URL_to_view, photo.Name)"
           >

           <!-- Wing-box SVG overlay (stroke only; no fill, no svg text) -->
           <svg
             v-if="showBoxes && boxesFor(index).length"
             class="wing-overlay"
             viewBox="0 0 1 1"
             preserveAspectRatio="none"
             aria-hidden="true"
           >
             <rect
               v-for="(b, bi) in boxesFor(index)"
               :key="bi"
               :x="b.box[0]"
               :y="b.box[1]"
               :width="Math.max(0, b.box[2] - b.box[0])"
               :height="Math.max(0, b.box[3] - b.box[1])"
               class="wing-rect"
             />
           </svg>

           <!-- Wing outlines: 0..1000 grid of the photo as displayed; the layer is the
                image's own box, so the grid is stretched onto it (preserveAspectRatio none) -->
           <svg
             v-if="outlinesOf(index).length"
             class="wing-overlay"
             viewBox="0 0 1000 1000"
             preserveAspectRatio="none"
             aria-hidden="true"
           >
             <path
               v-for="(w, wi) in outlinesOf(index)"
               :key="'o-' + wi"
               :d="w.d"
               :class="w.kind === 'fw' ? 'wing-outline-fw' : 'wing-outline-hw'"
             />
           </svg>

           <!-- Confidence labels as HTML (so they don't distort with the SVG) -->
           <template v-if="showBoxes">
           <span
               v-for="(b, bi) in boxesFor(index)"
               :key="'lbl-' + bi"
               class="wing-conf"
               :style="{ left: (b.box[0] * 100) + '%', top: (b.box[1] * 100) + '%' }"
           >{{ fmtConf(b.conf) }}</span>
           </template>
           <div v-if="(showBoxes || zoomWings) && !boxesFor(index).length && boxReasonFor(index)?.reason" class="box-status small" role="status">
             {{ boxReasonFor(index).reason }}
           </div>
         </div>
       </div>
    </div>

    </div>

    <div class="spec-decision">
      <!-- Curation aid: model predictions + source cross-links -->
      <PredictionPanel :item="item" :near-viewport="nearViewport" />
      <SpecimenFacts :item="item" />
    </div>
    </div>
  </div>
</template>

<style scoped>
.photo-grid-container {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  align-content: start;   /* top-align images so cards in a row line up (don't centre in stretched height) */
  min-height: min(200px, 25vw);   /* phones: 200px left a blank band under ~110px photos */
}
.photo-grid-container--split {
  position: relative;
  display: block;
}
.split-pending-placeholder {
  width: 100%;
  aspect-ratio: 3 / 2;
  border-radius: 6px;
  background: var(--wg-line, #e2e8f0);
  display: flex;
  align-items: center;
  justify-content: center;
}
.split-pending-spinner {
  width: 24px;
  height: 24px;
  border: 2.5px solid rgba(128, 128, 128, 0.28);
  border-top-color: var(--bs-primary, #3b82f6);
  border-radius: 50%;
  animation: split-card-spin 0.85s linear infinite;
}
@keyframes split-card-spin {
  to { transform: rotate(360deg); }
}
/* in the corner of the photo, like the D and V badges; the 44 px button is larger than its label */
.split-extras-chip { position: absolute; top: 0; right: 0; z-index: 4; display: flex; justify-content: flex-end; align-items: flex-start; min-width: 44px; min-height: 44px; padding: 8px; border: 0; background: none; }
.split-extras-chip > span { padding: 1px 7px; border: 1px solid rgba(255, 255, 255, 0.24); border-radius: 5px; background: rgba(15, 18, 24, 0.78); color: #f8fafc; font-size: 0.75rem; font-weight: 600; line-height: 1.35; }
.split-extras-noun { white-space: pre; }
.split-extras-chip:hover > span { background: rgb(15, 18, 24); border-color: rgba(255, 255, 255, 0.6); }
@media (max-width: 575.98px) { .split-extras-noun { display: none; } }   /* the full label would cover a wing tip */
.img-wrapper {
  display: flex;
  justify-content: center;
  align-items: center;
  overflow: hidden;
  width: 100%;
  position: relative;
}
.img-wrapper:only-child { grid-column: span 2; }
/* while a photo streams in, its frame shows as a tinted slot of the usual 3:2 shape */
.img-wrapper.is-loading { aspect-ratio: 3 / 2; background: var(--wg-line); border-radius: 4px; }
/* phones: dorsal over ventral at the card's full width (about 340 px each at 390 px) */
@media (max-width: 575.98px) {
  .photo-grid-container { grid-template-columns: 1fr; }
  .photo-grid-container--split { display: block; }
  .img-wrapper:only-child { grid-column: auto; }
}

/* The zoom-layer wraps img + overlay so panzoom transforms them together. */
.zoom-layer {
  position: relative;
  width: 100%;
  line-height: 0;
  cursor: zoom-in;
}

.panzoom-img {
  width: 100%;
  height: auto;
  object-fit: contain;
  display: block;
}

/* SVG overlay covers exactly the image box. */
.wing-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.wing-outline-fw, .wing-outline-hw {
  stroke-width: calc(1.5px / var(--pz-scale, 1));
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.wing-outline-fw { fill: rgba(255, 122, 0, 0.22); stroke: #ff7a00; }
.wing-outline-hw { fill: rgba(0, 170, 255, 0.22); stroke: #00aaff; }
.wing-rect {
  fill: none;
  stroke: #00e0ff;
  stroke-width: calc(2px / var(--pz-scale, 1));
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

/* HTML confidence label pinned to a box's top-left corner. */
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
.box-status {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 4px;
  padding: 2px 4px;
  line-height: 1.2;
  background: rgba(255, 255, 255, 0.88);
  color: #475569;   /* fixed: it sits on the photo, not on the themed card */
  border-radius: 3px;
  pointer-events: none;
}
</style>
