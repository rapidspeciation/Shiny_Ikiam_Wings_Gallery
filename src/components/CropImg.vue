<script setup>
// One photo filling its frame, optionally framed on a box (normalised [x1, y1, x2, y2],
// e.g. the detected wings). With a box and `zoomed` it shows the part of the photo
// around the box in the frame's shape, with a clear margin; a close-up (the box already
// fills most of the photo) stays whole. Geometry: utils/cropGeometry.js (object-view-box
// where the browser has it, else an enlarged image placed inside the clipped frame).
// `marks` draws numbered outlines (e.g. several detected wings) on the photo, aligned
// in both modes; clicking a number emits `mark`. Used by the inline comparison
// (AIReferencePanel).
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { cropLayout, boxInFrame } from '../utils/cropGeometry.js'

const props = defineProps({
  src: { type: String, default: '' },
  alt: { type: String, default: '' },
  box: { type: Array, default: null },
  zoomed: { type: Boolean, default: true },   // false: the whole photo even with a box
  fit: { type: String, default: 'cover' },     // 'cover' | 'contain' (whole photo)
  marks: { type: Array, default: () => [] },   // [{ box, label, active, title }]
})
const emit = defineEmits(['load', 'error', 'zoomable', 'mark'])

const frame = ref(null)
const nat = ref({ w: 0, h: 0 })
const size = ref({ w: 0, h: 0 })
let ro = null

function onLoad(e) {
  nat.value = { w: e.target.naturalWidth, h: e.target.naturalHeight }
  emit('load', e)
}

const hasViewBox = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('object-view-box', 'inset(0% 0% 0% 0%)')
const layout = computed(() => cropLayout({ box: props.box, nat: nat.value, frame: size.value, fit: props.fit, zoomed: props.zoomed, hasViewBox }))
// tells the parent whether its "Zoom to wings" button would change anything
watch(() => layout.value.zoomable, (z) => emit('zoomable', z), { immediate: true })

const BADGE = 22
const drawn = computed(() => {
  const r = layout.value.rect
  if (!r || !props.marks?.length) return []
  const { w: CW, h: CH } = size.value
  return props.marks.map((m) => {
    const b = boxInFrame(m.box, r)
    if (!b) return null
    // the number sits in the outline's top-left corner, kept inside the frame
    const bx = Math.min(Math.max(b.left + 3, 3), CW - BADGE - 3)
    const by = Math.min(Math.max(b.top + 3, 3), CH - BADGE - 3)
    return { ...m, style: { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` },
      badge: { left: `${bx}px`, top: `${by}px` } }
  })
})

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
      :class="layout.imgClass" :style="layout.imgStyle || undefined"
      @load="onLoad" @error="emit('error', $event)" />
    <template v-for="(m, i) in drawn" :key="i">
      <span v-if="m" class="crop-mark" :class="{ on: m.active }" :style="m.style" aria-hidden="true"></span>
      <button v-if="m" type="button" class="crop-mark-n" :class="{ on: m.active }" :style="m.badge" tabindex="-1"
        :aria-label="m.title || `Wings ${m.label}`" :aria-pressed="!!m.active" data-testid="wing-mark"
        @click.stop="emit('mark', i)">{{ m.label }}</button>
    </template>
  </span>
</template>

<style scoped>
.crop-img { position: absolute; inset: 0; display: block; overflow: hidden; }
.crop-img img { position: absolute; display: block; user-select: none; }
.crop-img img.fit-cover, .crop-img img.fit-contain { inset: 0; width: 100%; height: 100%; }
.crop-img img.fit-cover { object-fit: cover; }
.crop-img img.fit-contain { object-fit: contain; }
.crop-img img.boxed { max-width: none; }
/* numbered wing outlines: the wings the model reads in green, the others white */
.crop-mark { position: absolute; z-index: 2; pointer-events: none; border: 2px dashed rgba(255, 255, 255, 0.9); border-radius: 4px;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.55), inset 0 0 0 1px rgba(15, 23, 42, 0.35); }
.crop-mark.on { border: 2px solid #16a34a; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.75), inset 0 0 0 1px rgba(255, 255, 255, 0.4); }
.crop-mark-n { position: absolute; z-index: 2; display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 1px solid rgba(255, 255, 255, 0.85);
  border-radius: 50%; background: rgba(15, 23, 42, 0.85); color: #fff; font-size: .75rem; font-weight: 700; line-height: 1; cursor: pointer;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); }
.crop-mark-n.on { background: #16a34a; border-color: #fff; }
.crop-mark-n:hover { transform: scale(1.1); }
.crop-mark-n:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
/* touch: a 44 px target around the 22 px number */
.crop-mark-n::before { content: ""; position: absolute; inset: -11px; }
</style>
