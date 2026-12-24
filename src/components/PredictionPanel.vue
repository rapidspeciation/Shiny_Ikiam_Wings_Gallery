<script setup>
// Model predictions on each gallery card: the leading species with wing miniatures
// (PredictionPreview), the ID guide for the species in question (IdGuideStrip), a button for the
// rest (the taxonomy tree: genus > species > subspecies, region browsing, how the prediction was
// made), and the recorded | predicted sex line.
// A miniature, Compare or a taxon in the tree opens the compare drawer (TaxonDrawer).
import { ref, shallowRef, computed, watch, toRaw, useId } from 'vue'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import {
  getPredictions, getSexPrediction, getFormPrediction, predictionDiffers, getPredictionMissingReason,
} from '../composables/useCurationData.js'
import { useTaxonDrawer } from '../composables/useTaxonDrawer.js'
import TaxonTree from './TaxonTree.vue'
import PredictionPreview from './PredictionPreview.vue'
import IdGuideStrip from './IdGuideStrip.vue'
import SexStrip from './SexStrip.vue'
import { resolveCamid } from '../utils/galleryPipeline.js'
import { recordedTaxonomy } from '../utils/taxonomy.js'
import { sexStrip } from '../utils/sexPrediction.js'
import { predictionPreview, disclosureLabel } from '../utils/predictionPreview.js'
import { fmtPct } from '../utils/aiCandidates.js'
import { predictionFitNote } from '../utils/predictionCoverage.js'
import {
  formatCalibratedPct,
  formatDiffersText,
  publicMissingReason,
  suggestedSubspecies,
  formatSuggestedSubspecies,
  buildRecordedTreeContext,
} from '../utils/predictionSummary.js'

// `item` drives the existing CAMID-based curation flow (Collection tab).
// `prediction` passes a model result directly (no CAMID, no recorded taxon).
const props = defineProps({
  item: { type: Object, default: () => ({}) },
  prediction: { type: Object, default: null },
  startOpen: { type: Boolean, default: false },
  nearViewport: { type: Boolean, default: true },
})

const { expandPredictions } = useGlobalGalleryOptions()

const state = ref('loading')   // 'loading' | 'ready' | 'none' | 'error'
const pred = shallowRef(null)
const missingReason = ref('')
const formPred = shallowRef(null)     // model FORM prediction (polymorphic morph), or null
const sexPred = shallowRef(null)
const sexState = ref('loading')   // 'loading' | 'ready' | 'none' | 'error'
const sexLine = computed(() => sexStrip(props.item, sexPred.value, recordedSpecies.value, { loading: sexState.value === 'loading' }))
const open = ref(props.startOpen || expandPredictions.value)   // the leaders always show; "All predictions" opens the rest
// Mount the heavy TaxonTree body only while open AND near the viewport (latched while
// open so scrolled-past cards above never collapse and shift scroll position).
const bodyMounted = ref(open.value && props.nearViewport)
// "All predictions" global toggle: open every panel (the table expands fully too)
watch(expandPredictions, (on) => { open.value = on })
watch([open, () => props.nearViewport], ([isOpen, near]) => {
  if (!isOpen) bodyMounted.value = false
  else if (near) bodyMounted.value = true
}, { immediate: true })
function toggleOpen() {
  open.value = !open.value
  if (open.value) bodyMounted.value = true
}

const uid = useId()   // element ids never carry the specimen code
const camid = computed(() => resolveCamid(props.item))

const recorded = computed(() => recordedTaxonomy(props.item))
const recordedSpecies = computed(() => recorded.value.species)
const hasRecordedSubsp = computed(() => !!recorded.value.subspecies)

const side = computed(() => pred.value?.side || '')
// Out-of-fold or final-fit, and which file the row came from (predictionCoverage.js).
const fitNote = computed(() => predictionFitNote(toRaw(pred.value)))
const topSpeciesName = computed(() => pred.value?.species?.[0]?.[0] || '')
// A direct prediction from a calibrated head carries the top species' calibrated
// confidence (Collection predictions have none, so their header is unchanged).
const calibratedPct = computed(() => formatCalibratedPct(pred.value))

// The "Species differs" chip and the gallery filter share this helper.
const differs = computed(() => predictionDiffers(props.item, pred.value))
const sexDiffers = computed(() => sexState.value === 'ready' && sexLine.value.differs)
const differsText = computed(() => formatDiffersText({
  ready: state.value === 'ready',
  speciesDiffers: differs.value,
  sexDiffers: sexDiffers.value,
}))

const preview = computed(() => predictionPreview(props.item, pred.value))
const moreLabel = computed(() => disclosureLabel(preview.value, open.value)
  || (pred.value?.subspecies?.length ? `${open.value ? 'Hide' : 'Show'} full list` : ''))

const publicReason = publicMissingReason

// model form (colour morph) disagrees with a recorded form
const formDiffers = computed(() => {
  const f = formPred.value
  return !!(f && f.recorded && f.recorded !== f.form)
})

const suggestedSubsp = computed(() => suggestedSubspecies(pred.value, topSpeciesName.value))
const suggestedSubspText = computed(() => formatSuggestedSubspecies(pred.value, topSpeciesName.value))

// --- Taxonomy table (shared TaxonTree; logic in utils/taxonTree.js) ----------
// The recorded taxon always appears in the table: the collection row supplies its
// identity and the prediction arrays supply any matching probability.
const treeRecorded = computed(() => buildRecordedTreeContext(props.item, pred.value))
// A taxon clicked in the table opens the compare drawer next to this specimen.
const { state: drawer, openDrawer } = useTaxonDrawer()
const selectedHere = computed(() => (drawer.open && drawer.item === props.item ? drawer.taxon : ''))
function inspect(taxon) {
  openDrawer({ item: props.item, pred: pred.value, taxon, recorded: treeRecorded.value })
}

let loadSeq = 0
async function load() {
  const seq = ++loadSeq
  state.value = 'loading'
  missingReason.value = ''
  formPred.value = null
  sexPred.value = null
  sexState.value = 'loading'
  // A direct taxonomy prediction belongs to the AI Identifier upload flow,
  // where sex prediction is not yet supported.
  if (!props.prediction) {
    const id = camid.value
    const sexPromise = getSexPrediction(camid.value).then(
      s => { if (seq === loadSeq) { sexPred.value = s; sexState.value = s ? 'ready' : 'none' } },
      () => { if (seq === loadSeq) sexState.value = 'error' }
    )
    const formPromise = getFormPrediction(id).then(
      f => { if (seq === loadSeq) formPred.value = f },
      () => {}
    )
    try {
      const p = await getPredictions(id)
      if (seq !== loadSeq) return
      if (!p) {
        pred.value = null
        missingReason.value = await getPredictionMissingReason(id)
        if (seq !== loadSeq) return
        state.value = 'none'
      } else {
        pred.value = p
        state.value = 'ready'
        if (expandPredictions.value) open.value = true
      }
    } catch {
      if (seq === loadSeq) state.value = 'error'
    }
    await Promise.all([sexPromise, formPromise])
    return
  }
  pred.value = props.prediction
  state.value = 'ready'
  if (expandPredictions.value) open.value = true
}
watch([camid, () => props.prediction], load, { immediate: true })
</script>

<template>
  <div class="pred-wrap">
    <section class="pred-panel" aria-label="Model predictions">
      <div class="pred-head">
        <h6 class="pred-title" :title="fitNote.title">Model predictions</h6>
        <span v-if="differs" class="wg-tag wg-tag--differs" :title="differsText" data-testid="species-differs">Species differs</span>
        <span v-if="state === 'ready' && calibratedPct" class="wg-tag wg-tag--predicted"
          :title="`Calibrated confidence of the top species, ${topSpeciesName}`">{{ calibratedPct }} calibrated</span>
        <span
          v-if="state === 'ready' && !hasRecordedSubsp && suggestedSubsp"
          class="wg-tag wg-tag--quiet"
          :title="suggestedSubsp"
        >{{ suggestedSubspText }}</span>
      </div>

      <div v-if="state === 'loading'" class="pred-note d-flex align-items-center gap-2">
        <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
        Loading predictions&hellip;
      </div>
      <div v-else-if="state === 'error'" class="pred-note text-danger">Could not load predictions.</div>
      <div v-else-if="state === 'none'" class="pred-note">
        No model prediction available for this specimen.
        <span v-if="missingReason">{{ publicReason(missingReason) }}.</span>
      </div>

      <template v-else>
        <PredictionPreview :preview="preview" :exclude="camid || ''" :near-viewport="nearViewport" @compare="inspect" />
        <IdGuideStrip :item="item" :pred="pred" :near-viewport="nearViewport" />
        <button v-if="moreLabel" type="button" class="pred-more" :aria-expanded="open"
          :aria-controls="(open && bodyMounted) ? 'pred-body-' + uid : undefined" @click="toggleOpen">
          <span class="chevron" :class="{ open }" aria-hidden="true">&#9656;</span><span class="pred-more-label">{{ moreLabel }}</span>
        </button>

        <div v-if="open && bodyMounted" :id="'pred-body-' + uid" class="pred-body">
          <div class="pred-tree">
            <TaxonTree :pred="pred" :recorded="treeRecorded" :selected="selectedHere" :reset-key="camid"
              browse="region" :side="side" badges :genus-limit="5" :expand-all="expandPredictions"
              label="All model predictions" @select="inspect" />
          </div>

          <!-- Model FORM prediction (colour morph): a sub-level within the species -->
          <div v-if="formPred" class="pred-form mt-2">
            <div class="pred-group-title">
              Model form, <em>{{ formPred.species }}</em>
              <span v-if="formDiffers" class="wg-tag wg-tag--differs ms-1" :title="`Recorded form: f. ${formPred.recorded}`">Form differs</span>
            </div>
            <div v-for="(a, i) in formPred.alts" :key="'fm-' + a[0]" class="pred-row pred-subsp"
                 :class="{ 'rec-hit': formPred.recorded && a[0] === formPred.recorded }">
              <span class="pred-name italic">f. {{ a[0] }}</span>
              <span class="pred-pct">{{ fmtPct(a[1]) }}</span>
              <span v-if="i === 0" class="wg-tag wg-tag--predicted" title="Model's top form prediction">Predicted</span>
              <span v-if="formPred.recorded && a[0] === formPred.recorded" class="wg-tag wg-tag--recorded" title="Recorded form in the database">Recorded</span>
            </div>
          </div>

          <details class="pred-how">
            <summary>How this prediction was made</summary>
            <p>{{ fitNote.title }}<template v-if="side"> The model was told the specimen comes from {{ side }} of the Andes.</template></p>
            <p v-if="sexLine.predicted.state === 'uncertain'">The sex model leans to {{ sexLine.predicted.estimate }}, but it is not reliable enough here to be shown as a prediction.</p>
          </details>
        </div>
      </template>
    </section>

    <SexStrip v-if="!prediction && sexState !== 'error'" :strip="sexLine" />
    <div v-else-if="sexState === 'error'" class="pred-note">Sex prediction could not be loaded.</div>
  </div>
</template>

<style scoped>
.pred-wrap { display: flex; flex-direction: column; gap: 10px; }
.pred-panel { padding: 8px 10px; border: 1px solid var(--wg-card-border); border-radius: 6px; background: var(--wg-card); font-size: 0.8125rem; text-align: left; }
.pred-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; min-height: 24px; padding-bottom: 4px; border-bottom: 1px solid var(--wg-line); }
.pred-title { margin: 0; color: var(--wg-text-strong); font-size: 0.875rem; font-weight: 700; }
.pred-note { padding: 8px 0; color: var(--wg-text-3); font-size: 0.8125rem; text-align: left; }
.pred-more { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 32px; padding: 0; border: 0; border-top: 1px solid var(--wg-line); background: none; color: var(--wg-chip-text); font-size: 0.8125rem; font-weight: 600; text-align: left; }
.pred-more:hover .pred-more-label { text-decoration: underline; }
@media (pointer: coarse) { .pred-more, .pred-how summary { min-height: 44px; } }
.pred-body { padding-top: 6px; border-top: 1px solid var(--wg-line); }
.pred-how { margin-top: 8px; border-top: 1px solid var(--wg-line); color: var(--wg-text-2); }
.pred-how summary { display: flex; align-items: center; min-height: 32px; color: var(--wg-chip-text); font-weight: 600; cursor: pointer; }
.pred-how p { margin: 0 0 6px; line-height: 1.4; }
.chevron { transition: transform 0.15s ease; }
.chevron.open { transform: rotate(90deg); }
@media (prefers-reduced-motion: reduce) { .chevron { transition: none; } }
.pred-tree { text-align: left; }

/* model form rows: one line per form (name · % · badges) */
.pred-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 1px 0;
}
.pred-subsp { padding: 1px 6px 1px 1.4rem; }
.pred-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pred-name.italic { font-style: italic; }
.pred-pct {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--wg-text-3);
  flex: 0 0 auto;
}
.pred-group-title {
  font-size: 0.75rem;
  color: var(--wg-text-3);
  font-weight: 700;
  margin-bottom: 0.1rem;
}
.pred-form { border-top: 1px solid var(--wg-line); padding-top: 0.35rem; text-align: left; }
/* the recorded (database) form */
.rec-hit { background: var(--wg-rec-bg); box-shadow: inset 3px 0 0 var(--wg-recorded); border-radius: 3px; }
@media (max-width: 576px) {
  .pred-panel { padding-block: 4px 0; }
  .pred-tree :deep(.tt-bar) { flex-basis: 28px; }
}
</style>
