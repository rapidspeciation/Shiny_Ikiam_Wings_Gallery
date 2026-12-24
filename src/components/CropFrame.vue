<script setup>
// Shows exactly one part of a photo, whole and centred in its frame: nothing outside the crop is drawn.
// `crop` is [left, top, right, bottom] as fractions, or a function of the decoded size that may refuse
// (null) once the real shape is known; then `reject` is emitted.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { containCrop, stripCrop } from '../composables/useEnvelopeCrop.js'
import { nextFallbackUrl } from '../utils/imageProxy.js'

const props = defineProps({
  src: { type: String, required: true },
  original: { type: String, default: '' },   // the Drive address, for the usual image fallbacks
  alt: { type: String, default: '' },
  crop: { type: [Array, Function], required: true },
  turn: { type: Number, default: 0 },
  strip: { type: Boolean, default: false },  // fill a wide, low frame with the written part of the crop
  filter: { type: String, default: '' },
  width: { type: Number, default: 0 },       // a fixed frame skips measuring
  height: { type: Number, default: 0 }
})
const emit = defineEmits(['reject', 'shown'])

const frame = ref(null)
const measured = ref({ width: 0, height: 0 })
const natural = ref(null)
const size = computed(() => (props.width && props.height ? { width: props.width, height: props.height } : measured.value))
const placed = computed(() => {
  if (!natural.value) return null
  const crop = typeof props.crop === 'function' ? props.crop(natural.value) : props.crop
  return containCrop(props.strip ? stripCrop(crop, natural.value, size.value, props.turn) : crop, natural.value, size.value)
})
const px = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${Math.round(v * 100) / 100}px`]))

function onLoad(e) {
  natural.value = { width: e.target.naturalWidth, height: e.target.naturalHeight }
  if (typeof props.crop === 'function' && !props.crop(natural.value)) emit('reject')
  else emit('shown')
}
function onError(e) {
  const next = props.original ? nextFallbackUrl(props.original, e.target.currentSrc || e.target.src) : null
  if (next?.url && next.url !== e.target.src) e.target.src = next.url
  else emit('reject')
}

let ro = null
onMounted(() => {
  if (props.width || !frame.value || typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver(([entry]) => { measured.value = { width: entry.contentRect.width, height: entry.contentRect.height } })
  ro.observe(frame.value)
})
onBeforeUnmount(() => ro?.disconnect())
</script>

<template>
  <span ref="frame" class="crop-frame">
    <span class="crop-window" :style="placed ? { ...px(placed.window), transform: turn ? `rotate(${turn}deg)` : undefined } : { visibility: 'hidden' }">
      <img :src="src" :alt="alt" referrerpolicy="no-referrer" draggable="false"
        :style="[placed ? px(placed.image) : null, filter ? { filter: `url(#${filter})` } : null]" @load="onLoad" @error="onError">
    </span>
  </span>
</template>

<style scoped>
.crop-frame { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; overflow: hidden; }
.crop-window { position: relative; display: block; flex: none; overflow: hidden; }
.crop-window img { position: absolute; display: block; max-width: none; user-select: none; }
</style>
