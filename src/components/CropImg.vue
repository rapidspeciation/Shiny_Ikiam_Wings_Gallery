<script setup>
// One photo filling its frame, optionally framed on a box (normalised [x1, y1, x2, y2],
// e.g. the detected wings). With a box it shows the part of the photo around the box
// in the frame's shape, so the box fits with a small margin and nothing outside the
// photo shows; when the box covers most of the photo it shows the whole photo
// (`fit`). The <img> always fills the frame: object-view-box where the browser has
// it, else an enlarged image placed inside the clipped frame. Used by the inline
// comparison (AIReferencePanel).
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'

const props = defineProps({
  src: { type: String, default: '' },
  alt: { type: String, default: '' },
  box: { type: Array, default: null },
  fit: { type: String, default: 'cover' },   // 'cover' | 'contain' (no box)
})
const emit = defineEmits(['load', 'error'])

const frame = ref(null)
const nat = ref({ w: 0, h: 0 })
const size = ref({ w: 0, h: 0 })
let ro = null

function onLoad(e) {
  nat.value = { w: e.target.naturalWidth, h: e.target.naturalHeight }
  emit('load', e)
}

const hasViewBox = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('object-view-box', 'inset(0% 0% 0% 0%)')
// the part of the photo to show (natural px), in the frame's shape; null: show it whole
const view = computed(() => {
  const b = props.box
  const { w: W, h: H } = nat.value
  const { w: CW, h: CH } = size.value
  if (!b || !W || !H || !CW || !CH) return null
  const bw = Math.max(1, (b[2] - b[0]) * W), bh = Math.max(1, (b[3] - b[1]) * H)
  const k = Math.max(bw / CW, bh / CH) / 0.94          // photo px per frame px
  if (k >= Math.min(W / CW, H / CH)) return null       // the box fills most of the photo
  const vw = CW * k, vh = CH * k
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  return { x: clamp(((b[0] + b[2]) / 2) * W - vw / 2, 0, W - vw), y: clamp(((b[1] + b[3]) / 2) * H - vh / 2, 0, H - vh), vw, vh, k }
})
const pct = (v, of) => `${((v / of) * 100).toFixed(3)}%`
const boxStyle = computed(() => {
  const v = view.value
  if (!v) return null
  const { w: W, h: H } = nat.value
  if (hasViewBox) {
    return { objectViewBox: `inset(${pct(v.y, H)} ${pct(W - v.x - v.vw, W)} ${pct(H - v.y - v.vh, H)} ${pct(v.x, W)})` }
  }
  return { width: `${W / v.k}px`, height: `${H / v.k}px`, left: `${-v.x / v.k}px`, top: `${-v.y / v.k}px`, maxWidth: 'none' }
})
const imgClass = computed(() => (!boxStyle.value ? `fit-${props.fit}` : hasViewBox ? 'fit-cover' : 'boxed'))

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !frame.value) return
  ro = new ResizeObserver(([e]) => { size.value = { w: e.contentRect.width, h: e.contentRect.height } })
  ro.observe(frame.value)
})
onBeforeUnmount(() => ro?.disconnect())
</script>

<template>
  <span ref="frame" class="crop-img">
    <img :src="src" :alt="alt" referrerpolicy="no-referrer" draggable="false"
      :class="imgClass" :style="boxStyle || undefined"
      @load="onLoad" @error="emit('error', $event)" />
  </span>
</template>

<style scoped>
.crop-img { position: absolute; inset: 0; display: block; overflow: hidden; }
.crop-img img { position: absolute; display: block; user-select: none; }
.crop-img img.fit-cover, .crop-img img.fit-contain { inset: 0; width: 100%; height: 100%; }
.crop-img img.fit-cover { object-fit: cover; }
.crop-img img.fit-contain { object-fit: contain; }
.crop-img img.boxed { max-width: none; }
</style>
