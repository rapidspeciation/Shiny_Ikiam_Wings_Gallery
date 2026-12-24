<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { useWingOutlines } from '../composables/useWingOutlines.js'
import { useMediaQuery } from '../composables/useMediaQuery.js'
import { useEnvelopeCrop } from '../composables/useEnvelopeCrop.js'
import { ENVELOPE_SIDE, FULL_SIDE, SPLIT_SIDE, viewLabel } from '../utils/galleryViews.js'

const props = defineProps({ currentTab: { type: String, default: '' } })

const {
  columns,
  sortBy,
  sortOrder,
  side,
  onlyPhotos,
  onePerSubspecies,
  showBoxes,
  showOutlines
  // zoomWings, calibrateColors + expandPredictions live in the top navbar (App.vue)
} = useGlobalGalleryOptions()

const { outlineStatus } = useWingOutlines()

// Offered only when a specimen on the page has a valid envelope box. A shared link may ask for it
// anyway: the cards then show D | V alone, and so does the switch.
const { offered: envelopeOffered, ensureEnvelopes } = useEnvelopeCrop()
onMounted(() => ensureEnvelopes())
const splitOn = computed(() => side.value === SPLIT_SIDE || (side.value === ENVELOPE_SIDE && !envelopeOffered.value))

// The buttons choose how both sides are shown; the menu only narrows to one side, and "Both" goes back
// to the view it came from.
const lastBoth = ref(FULL_SIDE)
watch(side, (now) => { if (!['Dorsal', 'Ventral'].includes(now)) lastBoth.value = now }, { immediate: true })
const oneSide = computed({
  get: () => (['Dorsal', 'Ventral'].includes(side.value) ? side.value : ''),
  set: (value) => { side.value = value || lastBoth.value }
})

// Only the Collection tab carries model predictions, so "Model confidence" sort is
// offered there alone. Leaving it (or any tab without predictions) reverts the sort
// to the default so other tabs don't silently keep an inapplicable sort.
const DEFAULT_SORT = 'Preservation_date'
const supportsModelConfidence = computed(() => props.currentTab === 'Collection')
watch(supportsModelConfidence, (ok) => {
  if (!ok && ['ModelConfidence', 'SexConfidence'].includes(sortBy.value)) sortBy.value = DEFAULT_SORT
}, { immediate: true })

// Phones: the box folds into one line that states the current choice, so the taxon
// filters and Show Photos come up into the first screen.
const isPhone = useMediaQuery('(max-width: 575.98px)')
const SORT_LABELS = { Preservation_date: 'Date', CAM_ID: 'CAMID', 'Row Number': 'Row #', ModelConfidence: 'Model confidence (taxonomy)', SexConfidence: 'Model confidence (sex)' }
const summary = computed(() => {
  const order = sortBy.value === 'Preservation_date'
    ? (sortOrder.value === 'desc' ? 'newest first' : 'oldest first')
    : (sortOrder.value === 'desc' ? 'descending' : 'ascending')
  const parts = [`${SORT_LABELS[sortBy.value] || sortBy.value}, ${order}`, viewLabel(side.value)]
  if (onlyPhotos.value) parts.push('Has Photos')
  if (onePerSubspecies.value) parts.push('Unique Subsp')
  if (showBoxes.value) parts.push('Wing boxes')
  if (showOutlines.value) parts.push('Wing outlines')
  return parts.join(' · ')
})
</script>

<template>
  <component :is="isPhone ? 'details' : 'div'" class="opt-box wg-box rounded border" :class="isPhone ? 'opt-folded' : 'p-3'">
    <summary v-if="isPhone" class="opt-summary"><span class="fw-bold">View:</span> <span class="opt-summary-text">{{ summary }}</span></summary>
    <div class="row g-2 align-items-end m-0" :class="{ 'opt-fields': isPhone }">
    <!-- phones always show one column (PhotoGrid), so Columns is hidden there -->
    <div class="d-none d-md-block col-md-2 col-xl-auto opt-col-sm">
      <label class="form-label small fw-bold" for="opt-columns">Columns</label>
      <select id="opt-columns" class="form-select form-select-sm" v-model="columns">
        <option value="Auto">Auto</option>
        <option value="1">1</option>
        <option value="2">2</option>
        <option value="3">3</option>
      </select>
    </div>
    <div class="col-6 col-md-4 col-xl-auto opt-col-sort">
      <label class="form-label small fw-bold" for="opt-sort">Sort By</label>
      <select id="opt-sort" class="form-select form-select-sm" v-model="sortBy">
        <option value="Preservation_date">Date</option>
        <option value="CAM_ID">CAMID</option>
        <option value="Row Number">Row #</option>
        <option v-if="supportsModelConfidence" value="ModelConfidence">Model confidence (taxonomy)</option>
        <option v-if="supportsModelConfidence" value="SexConfidence">Model confidence (sex)</option>
      </select>
    </div>
    <div class="col-6 col-md-2 col-xl-auto opt-col-sm">
      <label class="form-label small fw-bold" for="opt-order">Order</label>
      <select id="opt-order" class="form-select form-select-sm" v-model="sortOrder">
        <option value="desc">Desc</option>
        <option value="asc">Asc</option>
      </select>
    </div>
    <div class="col-12 col-md-4 col-xl-auto opt-col-side">
      <label class="form-label small fw-bold" for="opt-side">Side</label>
      <select id="opt-side" class="form-select form-select-sm" v-model="oneSide">
        <option value="">Both</option>
        <option value="Dorsal">Dorsal only</option>
        <option value="Ventral">Ventral only</option>
      </select>
    </div>
    <div class="col-12 col-md-auto">
      <span id="opt-view-label" class="form-label d-block small fw-bold">View</span>
      <div class="opt-side-seg" role="group" aria-labelledby="opt-view-label" data-testid="side-quick-toggle">
        <button
          v-if="envelopeOffered"
          type="button"
          class="opt-side-seg-btn"
          :class="{ on: side === ENVELOPE_SIDE }"
          :aria-pressed="side === ENVELOPE_SIDE"
          data-testid="side-toggle-envelope"
          title="One specimen at a time: envelope, wings and predictions side by side"
          @click="side = ENVELOPE_SIDE"
        >Envelope + D | V</button>
        <button
          type="button"
          class="opt-side-seg-btn"
          :class="{ on: splitOn }"
          :aria-pressed="splitOn"
          data-testid="side-toggle-split"
          title="Dorsal left half and ventral right half as one butterfly"
          @click="side = 'Split (D | V)'"
        >D | V</button>
        <button
          type="button"
          class="opt-side-seg-btn"
          :class="{ on: side === 'Dorsal and Ventral' }"
          :aria-pressed="side === 'Dorsal and Ventral'"
          data-testid="side-toggle-default"
          title="Both whole photos, side by side"
          @click="side = 'Dorsal and Ventral'"
        >Full D &amp; V</button>
      </div>
    </div>
    <div class="col-12 col-md col-xl">
      <div class="opt-checks d-flex flex-wrap align-items-center column-gap-2 column-gap-xxl-3 row-gap-1">
        <div class="form-check mb-0">
          <input class="form-check-input" type="checkbox" v-model="onlyPhotos" id="chkPhotosGlobal">
          <label class="form-check-label small" for="chkPhotosGlobal">Has Photos</label>
        </div>
        <div class="form-check mb-0">
          <input class="form-check-input" type="checkbox" v-model="onePerSubspecies" id="chkOneGlobal">
          <label class="form-check-label small" for="chkOneGlobal">Unique Subsp</label>
        </div>
        <!-- Geometry overlays grouped together -->
        <div class="form-check form-switch mb-0">
          <input class="form-check-input" type="checkbox" role="switch" id="chkShowBoxes"
                 v-model="showBoxes" aria-describedby="chkShowBoxesHelp">
          <label class="form-check-label small" for="chkShowBoxes">Wing boxes</label>
        </div>
        <span id="chkShowBoxesHelp" class="visually-hidden">Draw detected wing bounding boxes over each photo</span>
        <div class="form-check form-switch mb-0" title="Forewings orange, hindwings blue">
          <input class="form-check-input" type="checkbox" role="switch" id="chkShowOutlines"
                 v-model="showOutlines" aria-describedby="chkShowOutlinesHelp">
          <label class="form-check-label small" for="chkShowOutlines">
            Wing outlines<span v-if="showOutlines && outlineStatus === 'loading'" class="text-body-secondary"> (loading&hellip;)</span><span v-else-if="showOutlines && ['empty', 'error'].includes(outlineStatus)" class="text-body-secondary"> (not available)</span>
          </label>
        </div>
        <span id="chkShowOutlinesHelp" class="visually-hidden">Draw detected forewing and hindwing outlines over each photo</span>
      </div>
    </div>
    </div>
  </component>
</template>

<style scoped>
/* the same place and inner spacing as the former .row.g-2.p-3 box */
.opt-box { margin: -0.5rem -0.25rem 1rem; }
.opt-folded { margin: 0 0 0.75rem; }
.opt-summary {
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.45rem 2.25rem 0.45rem 0.75rem;
  position: relative;
  cursor: pointer;
  list-style: none;
  font-size: 0.875rem;
}
.opt-summary::-webkit-details-marker { display: none; }
.opt-summary-text { min-width: 0; }
/* the form-select chevron, turned when open */
.opt-summary::after {
  content: "";
  position: absolute;
  right: 0.75rem;
  top: 50%;
  width: 16px;
  height: 12px;
  margin-top: -6px;
  background: var(--wg-chevron) center / 16px 12px no-repeat;
  transition: transform 0.15s ease;
}
details[open] > .opt-summary::after { transform: rotate(180deg); }
details[open] > .opt-summary { border-bottom: 1px solid var(--bs-border-color); }
.opt-fields { padding: 0.5rem 0.75rem 0.75rem; }
.opt-checks { min-height: 31px; }
.opt-side-seg {
  display: inline-flex;
  flex: 0 0 auto;
  border: 1px solid var(--wg-control-border);
  border-radius: var(--bs-border-radius-sm, 0.25rem);
  overflow: hidden;
  background: var(--wg-card);
}
.opt-side-seg-btn {
  min-height: 29px;
  padding: 0.22rem 0.65rem;
  border: 0;
  background: transparent;
  color: var(--wg-text-strong);
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.opt-side-seg-btn + .opt-side-seg-btn {
  border-left: 1px solid var(--wg-control-border);
}
.opt-side-seg-btn:hover {
  background: var(--wg-chip-bg);
  color: var(--wg-chip-text);
}
.opt-side-seg-btn.on {
  background: var(--wg-chip-bg);
  color: var(--wg-chip-text);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--wg-chip-text);
}
.opt-side-seg-btn:focus-visible {
  outline: 2px solid var(--wg-focus);
  outline-offset: -3px;
}
@media (min-width: 1200px) {
  .opt-col-sm { width: 5.5rem; }
  .opt-col-sort { width: 9.5rem; }
  .opt-col-side { width: 8.5rem; }
}
@media (min-width: 1400px) {
  .opt-col-sort { width: 10.5rem; }
  .opt-col-side { width: 9rem; }
}
@media (max-width: 575.98px) {
  .opt-side-seg { display: flex; width: 100%; }
  .opt-side-seg-btn { flex: 1 1 auto; padding-inline: 0.4rem; text-align: center; }
}
@media (pointer: coarse) {
  .opt-side-seg-btn { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .opt-side-seg-btn { transition: none; }
}
.curation-legend {
  /* legend resets to block/auto width; keep it inline-sized + un-bold-large */
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--wg-muted);
  width: auto;
  float: none;
}
/* Comfortable touch targets for the switches */
.curation-switch {
  min-height: 36px;
  display: inline-flex;
  align-items: center;
}
.curation-switch .form-check-input {
  cursor: pointer;
}
.curation-switch .form-check-label {
  cursor: pointer;
  padding-left: 0.15rem;
}
</style>
