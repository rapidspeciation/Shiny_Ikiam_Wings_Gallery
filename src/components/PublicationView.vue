<script setup>
// ?publication=1&species=...&sex=...&modelVsRecorded=Differs&card=2
// The gallery's focused card for one approved specimen, without anything that identifies it and with
// nothing that opens. The usual link filters choose among the approved specimens; `card` counts them.
import { onMounted, ref, shallowRef } from 'vue'
import ColorCalibrationDefs from './ColorCalibrationDefs.vue'
import PredictionPreview from './PredictionPreview.vue'
import SexStrip from './SexStrip.vue'
import SplitWingCard from './SplitWingCard.vue'
import { useDataset } from '../composables/useDataset.js'
import { useWingOutlines } from '../composables/useWingOutlines.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { getAllPredictions, getAllSexPredictions, predictionDiffers, resolveCamid } from '../composables/useCurationData.js'
import { publicationFacts, publicationSpecimens } from '../composables/usePublicationView.js'
import { predictionPreview } from '../utils/predictionPreview.js'
import { sexStrip } from '../utils/sexPrediction.js'

const status = ref('loading')   // loading | ready | empty | error
const shown = shallowRef(null)
const { ensureOutlines } = useWingOutlines()
const { ensureColorLuts } = useColorCalibration()

onMounted(async () => {
  document.title = 'Ikiam Wings Gallery'
  try {
    ensureOutlines()
    ensureColorLuts()
    const [rows, predictions, sexes, approved] = await Promise.all([
      useDataset('collection', './data/collection.json').ensureLoaded(), getAllPredictions(), getAllSexPredictions(),
      fetch(`${import.meta.env.BASE_URL}data/publication_approved.json`).then(r => { if (!r.ok) throw new Error('approval list'); return r.json() })
    ])
    const params = new URLSearchParams(window.location.search)
    const species = params.getAll('species').filter(Boolean)
    const wanted = rows.filter(item => {
      const pred = predictions[resolveCamid(item)]
      if (!pred || (species.length && !species.includes(item.Species))) return false
      if (['male', 'female'].includes(params.get('sex')) && item.Sex !== params.get('sex')) return false
      const relation = params.get('modelVsRecorded')
      return relation === 'Differs' ? predictionDiffers(item, pred) : relation === 'Matches' ? !predictionDiffers(item, pred) : true
    })
    const hit = publicationSpecimens(wanted, approved)[Math.max(1, Number.parseInt(params.get('card'), 10) || 1) - 1]
    if (!hit) { status.value = 'empty'; return }
    const id = resolveCamid(hit.item)
    const facts = publicationFacts(hit.item)
    shown.value = {
      id, facts, approved, dorsal: hit.dorsal, ventral: hit.ventral, clips: hit.clips,
      preview: predictionPreview(hit.item, predictions[id]),
      sex: sexStrip({ Sex: facts.sex }, sexes[id], facts.species)
    }
    status.value = 'ready'
  } catch { status.value = 'error' }
})
</script>

<template>
  <main class="publication container-fluid" data-testid="publication-view">
    <article v-if="shown" class="gallery-card spec-card focused">
      <header class="spec-head">
        <span class="wg-tag wg-tag--recorded">Recorded</span>
        <h1 class="spec-title"><em>{{ shown.facts.species }}</em></h1>
        <span v-if="shown.facts.andes" class="spec-code">{{ shown.facts.andes }} of Andes</span>
      </header>
      <div class="spec-main">
        <div class="spec-media">
          <SplitWingCard :dorsal="shown.dorsal" :ventral="shown.ventral" :subject="shown.facts.species"
            :dorsal-clip="shown.clips.dorsal" :ventral-clip="shown.clips.ventral" :interactive="false" :enable-panzoom="false"
            :zoom-wings="true" :show-boxes="false" :show-outlines="false" :calibrate-colors="true" loading="eager" />
        </div>
        <div class="spec-decision">
          <section class="publication-box" aria-label="Model predictions">
            <div class="publication-head">
              <h2>Model predictions</h2>
              <span v-if="shown.preview.differs" class="wg-tag wg-tag--differs">Species differs</span>
            </div>
            <PredictionPreview :preview="shown.preview" :exclude="shown.id" :approved="shown.approved" :interactive="false" />
          </section>
          <SexStrip :strip="shown.sex" />
        </div>
      </div>
    </article>
    <p v-else class="publication-note" role="status">
      {{ status === 'loading' ? 'Loading…' : status === 'empty' ? 'No specimen approved for publication matches this link.' : 'The approved specimens could not be loaded. Reload the page to try again.' }}
    </p>
    <ColorCalibrationDefs />
  </main>
</template>

<style scoped>
.publication { padding-top: 12px; padding-bottom: 12px; }
.publication .gallery-card { height: auto; transform: none; box-shadow: none; }
.publication-box { padding: 8px 10px; border: 1px solid var(--wg-card-border); border-radius: 6px; }
.publication-head { display: flex; align-items: center; justify-content: space-between; min-height: 24px; padding-bottom: 4px; border-bottom: 1px solid var(--wg-line); }
.publication-head h2 { margin: 0; color: var(--wg-text-strong); font-size: 0.875rem; font-weight: 700; }
.publication-note { padding: 48px 0; text-align: center; color: var(--wg-text-2); }
</style>
