<script>
import { shallowRef } from 'vue'

// the list of guides, fetched only when a card has a question, once for the page
const manifest = shallowRef(null)
</script>

<script setup>
// The identification guides that settle this card's question (utils/idGuides.js), one line each:
// the plate in small, the two species. A click opens the plate large, this specimen's photos one arrow away.
import { computed, reactive, watch } from 'vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'
import { isPublication } from '../composables/usePublicationView.js'
import { loadConfirmarManifest } from '../utils/confirmarVisualRouter.js'
import { guideQuestions, guidesApply, specimenGuides } from '../utils/idGuides.js'
import { getProxiedUrl } from '../utils/imageProxy.js'

const props = defineProps({
  item: { type: Object, default: () => ({}) },
  pred: { type: Object, default: null },
  nearViewport: { type: Boolean, default: true }
})
const BASE = import.meta.env.BASE_URL

const wanted = computed(() => props.nearViewport && !isPublication() && guidesApply(props.item) && guideQuestions(props.item, props.pred).length > 0)
watch(wanted, (on) => {
  if (on && !manifest.value) loadConfirmarManifest(BASE).then(m => { manifest.value = m }, () => {})   // no list, no guide
}, { immediate: true })

const broken = reactive({})   // a plate that does not load has no line
const guides = computed(() => (isPublication() ? [] : specimenGuides(manifest.value, props.item, props.pred, { baseUrl: BASE }).filter(g => !broken[g.imageUrl])))

const { openLightbox } = usePhotoLightbox()
function open(guide) {
  const caption = [`${guide.speciesA} vs ${guide.speciesB}`, guide.region].filter(Boolean).join(' · ')
  const own = (props.item.all_photos || []).filter(p => p?.URL_to_view).map(p => {
    const name = String(p.Name || '').replace(/\.[^.]*$/, '')
    return { src: getProxiedUrl(p.URL_to_view, { name: p.Name }), originalUrl: p.URL_to_view, name: p.Name, alt: `${name}, large`, caption: name }
  })
  openLightbox({ photos: [{ src: guide.imageUrl, alt: guide.altText, caption, download: `${guide.speciesA} vs ${guide.speciesB}.webp`.replaceAll(' ', '_') }, ...own] })
}
</script>

<template>
  <div v-if="guides.length" class="guides">
    <button v-for="g in guides" :key="g.cardId" type="button" class="guide" data-testid="id-guide" :data-card-id="g.cardId"
      :aria-label="`Open the ID guide: ${g.speciesA} vs ${g.speciesB}${g.region ? `, ${g.region}` : ''}`" @click="open(g)">
      <span class="guide-plate"><img :src="g.imageUrl" alt="" :width="g.imageWidth" :height="g.imageHeight" loading="lazy" decoding="async" @error="broken[g.imageUrl] = true"></span>
      <span class="guide-text">
        <span class="guide-kind">ID guide<span v-if="g.region" class="guide-region">{{ g.region }}</span></span>
        <span class="guide-pair"><em>{{ g.speciesA }}</em> vs <em>{{ g.speciesB }}</em></span>
      </span>
      <svg class="guide-cue" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M9.5 2H14v4.5M14 2 9 7M6.5 14H2V9.5M2 14l5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  </div>
</template>

<style scoped>
.guides { display: flex; flex-direction: column; gap: 6px; padding: 6px 0 8px; border-top: 1px solid var(--wg-line); }
.guide { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 60px; padding: 5px 10px 5px 5px; border: 1px solid var(--wg-guide-accent); border-radius: 6px; background: var(--wg-chip-bg); color: var(--wg-text-strong); text-align: left; cursor: zoom-in; transition: background 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease; }
.guide:hover { background: var(--wg-chip-hover); box-shadow: 0 2px 6px var(--wg-shadow); transform: translateY(-1px); }
.guide:active { transform: none; box-shadow: none; }
/* the top of the plate: both names and the first pair of wings */
.guide-plate { flex: none; width: 84px; height: 58px; overflow: hidden; border-radius: 4px; background: #f6f3ec; }
.guide-plate img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; transition: transform 0.15s ease; }
.guide:hover .guide-plate img { transform: scale(1.06); }
.guide-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; line-height: 1.3; }
.guide-kind { display: flex; flex-wrap: wrap; gap: 0 8px; color: var(--wg-chip-text); font-size: 0.75rem; font-weight: 700; }
.guide-region { color: var(--wg-text-2); font-weight: 400; }
.guide-pair { font-size: 0.875rem; }
.guide-pair em { display: inline-block; font-weight: 600; }   /* a name never breaks between genus and species */
.guide-cue { flex: none; color: var(--wg-chip-text); }
@media (prefers-reduced-motion: reduce) { .guide, .guide-plate img { transition: none; } .guide:hover, .guide:hover .guide-plate img { transform: none; } }
</style>
