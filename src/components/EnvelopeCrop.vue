<script setup>
// The envelope beside the wings (Envelope + D | V); on phones a strip above them, filled with the
// written part of the envelope. A click opens the whole envelope large.
import { computed } from 'vue'
import CropFrame from './CropFrame.vue'
import { envelopeCrop } from '../composables/useEnvelopeCrop.js'
import { useMediaQuery } from '../composables/useMediaQuery.js'
import { getProxiedUrl } from '../utils/imageProxy.js'

const props = defineProps({
  photo: { type: Object, required: true },
  entry: { type: Object, required: true }
})
defineEmits(['enlarge', 'reject'])
const isPhone = useMediaQuery('(max-width: 575.98px)')
const src = computed(() => getProxiedUrl(props.photo.URL_to_view, { name: props.photo.Name }))
const crop = (natural) => envelopeCrop(props.entry, natural)
</script>

<template>
  <button type="button" class="envelope" aria-label="Enlarge the envelope" data-testid="envelope-crop" @click="$emit('enlarge')">
    <span class="envelope-crop">
      <CropFrame :key="src" :src="src" :original="photo.URL_to_view" :crop="crop" :turn="entry.turn" :strip="isPhone" alt="Handwritten specimen envelope" @reject="$emit('reject')" />
    </span>
    <span class="envelope-label">Envelope</span>
  </button>
</template>

<style scoped>
.envelope { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 0; overflow: hidden; border: 1px solid var(--wg-card-border); border-radius: 6px; background: var(--wg-card-2); color: var(--wg-text-2); font-size: 0.75rem; font-weight: 600; cursor: zoom-in; }
.envelope-crop { flex: 1 1 0; min-height: 0; padding: 6px; transition: transform 0.15s ease; }
.envelope-label { flex: none; padding: 4px 8px; border-top: 1px solid var(--wg-line); text-align: left; background: var(--wg-card); }
.envelope:hover { border-color: var(--wg-focus); }
.envelope:hover .envelope-crop { transform: scale(1.03); }
.envelope:active .envelope-crop { transform: scale(1); }
@media (max-width: 575.98px) {
  .envelope { position: relative; }
  .envelope-crop { padding: 0; }
  .envelope-label { position: absolute; right: 6px; bottom: 6px; padding: 1px 6px; border: 0; border-radius: 5px; background: rgba(15, 18, 24, 0.78); color: #f8fafc; }
}
@media (prefers-reduced-motion: reduce) { .envelope-crop { transition: none; } .envelope:hover .envelope-crop { transform: none; } }
</style>
