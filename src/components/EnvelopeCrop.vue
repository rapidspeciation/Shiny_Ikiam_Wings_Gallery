<script setup>
// The envelope beside the wings (Envelope + D | V). A click opens the whole photo.
import { computed } from 'vue'
import CropFrame from './CropFrame.vue'
import { envelopeCrop } from '../composables/useEnvelopeCrop.js'
import { getProxiedUrl } from '../utils/imageProxy.js'

const props = defineProps({
  photo: { type: Object, required: true },
  entry: { type: Object, required: true }
})
defineEmits(['enlarge', 'reject'])
const src = computed(() => getProxiedUrl(props.photo.URL_to_view, { name: props.photo.Name }))
const crop = (natural) => envelopeCrop(props.entry, natural)
</script>

<template>
  <button type="button" class="envelope" aria-label="Enlarge the photo with this envelope" data-testid="envelope-crop" @click="$emit('enlarge')">
    <span class="envelope-crop">
      <CropFrame :key="src" :src="src" :original="photo.URL_to_view" :crop="crop" :turn="entry.turn" alt="Handwritten specimen envelope" @reject="$emit('reject')" />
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
/* above the wings: the label moves beside the envelope, which gets the whole height of the strip */
@media (max-width: 1279.98px) {
  .envelope { flex-direction: row; }
  .envelope-crop { flex: 0 0 160px; height: 100%; }
  .envelope-label { flex: 1 1 auto; display: flex; align-items: center; padding: 0 12px; border-top: 0; border-left: 1px solid var(--wg-line); font-size: 0.8125rem; }
}
@media (prefers-reduced-motion: reduce) { .envelope-crop { transition: none; } .envelope:hover .envelope-crop { transform: none; } }
</style>
