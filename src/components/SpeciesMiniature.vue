<script setup>
// 48 x 42 px wing picture of a species (another specimen, or a field photo). Emits `kind` with what it found.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import CropFrame from './CropFrame.vue'
import { speciesMiniature } from '../composables/useSpeciesMiniature.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { getProxiedUrl } from '../utils/imageProxy.js'

const props = defineProps({
  taxon: { type: String, required: true },
  exclude: { type: String, default: '' },     // the specimen on this card
  approved: { type: Object, default: null },  // Publication view: the approved files and crops
  width: { type: Number, default: 48 },
  height: { type: Number, default: 42 }
})
const emit = defineEmits(['kind'])

const found = ref(null)
let seq = 0
watch(() => [props.taxon, props.exclude, props.approved], async () => {
  const mine = ++seq
  found.value = null
  const hit = await speciesMiniature(props.taxon, { exclude: props.exclude, approved: props.approved }).catch(() => null)
  if (mine !== seq) return
  found.value = hit
  emit('kind', hit?.source || 'none', hit?.observer || '')
}, { immediate: true })
function drop() { found.value = null; emit('kind', 'none', '') }

const { calibrateColors } = useGlobalGalleryOptions()
const { lutMap, retainColorFilter, releaseColorFilter } = useColorCalibration()
const filter = ref('')
const release = () => { if (filter.value) releaseColorFilter(filter.value); filter.value = '' }
watch([found, calibrateColors, lutMap], () => {
  release()
  if (found.value?.source === 'museum' && calibrateColors.value && lutMap.value) filter.value = retainColorFilter(found.value.name) || ''
}, { immediate: true })
onBeforeUnmount(() => { seq += 1; release() })

// the 400 px copy is enough at 1x; sharper screens take the full one
const src = computed(() => found.value?.source === 'museum'
  ? getProxiedUrl(found.value.url, { width: (globalThis.window?.devicePixelRatio || 1) > 1.5 ? 2000 : 400 }) : '')
</script>

<template>
  <span class="mini" :style="{ width: `${width}px`, height: `${height}px` }" :class="{ field: found?.source === 'field' }">
    <CropFrame v-if="found?.source === 'museum'" :key="found.file" :src="src" :original="found.url" :crop="found.box" :filter="filter" :width="width" :height="height" @reject="drop" />
    <img v-else-if="found?.source === 'field'" :src="found.thumb" alt="" loading="lazy" referrerpolicy="no-referrer" @error="drop">
  </span>
</template>

<style scoped>
.mini { display: block; overflow: hidden; border-radius: 3px; }
.mini img { width: 100%; height: 100%; object-fit: cover; }
.mini :deep(.crop-frame), .mini > img { transition: transform 0.15s ease; }
</style>
