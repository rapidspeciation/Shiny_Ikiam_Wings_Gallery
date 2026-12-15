<script setup>
import { computed, watch } from 'vue'
import { useGlobalGalleryOptions } from '../composables/useGlobalGalleryOptions.js'
import { useColorCalibration } from '../composables/useColorCalibration.js'
import { useMediaQuery } from '../composables/useMediaQuery.js'

const props = defineProps({ currentTab: { type: String, default: '' } })

const {
  columns,
  sortBy,
  sortOrder,
  side,
  stage,
  onlyPhotos,
  onePerSubspecies,
  showBoxes,
  calibrateColors
  // zoomWings + expandPredictions live in the top navbar now (App.vue)
} = useGlobalGalleryOptions()

const { lutStatus } = useColorCalibration()
const calibrateDisabled = computed(() => lutStatus.value === 'empty')
watch(lutStatus, (status) => {
  if ((status === 'empty' || status === 'error') && calibrateColors.value) calibrateColors.value = false
})

// Only the Collection tab carries model predictions, so "Model confidence" sort is
// offered there alone. Leaving it (or any tab without predictions) reverts the sort
// to the default so other tabs don't silently keep an inapplicable sort.
const DEFAULT_SORT = 'Preservation_date'
const supportsModelConfidence = computed(() => props.currentTab === 'Collection')
watch(supportsModelConfidence, (ok) => {
  if (!ok && ['ModelConfidence', 'SexConfidence'].includes(sortBy.value)) sortBy.value = DEFAULT_SORT
}, { immediate: true })

// Life-stage filter applies on the three dataset gallery tabs, never Search CAMID or Update DB.
const supportsStage = computed(() => ['Collection', 'Insectary', 'CRISPR'].includes(props.currentTab))
const sideDisabled = computed(() => supportsStage.value && (stage.value === 'Larvae' || stage.value === 'Pupae'))

// Phones: the box folds into one line that states the current choice, so the taxon
// filters and Show Photos come up into the first screen.
const isPhone = useMediaQuery('(max-width: 575.98px)')
const SORT_LABELS = { Preservation_date: 'Date', CAM_ID: 'CAMID', 'Row Number': 'Row #', ModelConfidence: 'Model confidence (taxonomy)', SexConfidence: 'Model confidence (sex)' }
const summary = computed(() => {
  const order = sortBy.value === 'Preservation_date'
    ? (sortOrder.value === 'desc' ? 'newest first' : 'oldest first')
    : (sortOrder.value === 'desc' ? 'descending' : 'ascending')
  const parts = [`${SORT_LABELS[sortBy.value] || sortBy.value}, ${order}`]
  if (!sideDisabled.value) parts.push(side.value)
  if (supportsStage.value && stage.value !== 'Adults') {
    parts.push(stage.value === 'All' ? 'All stages' : stage.value)
  }
  if (onlyPhotos.value) parts.push('Has Photos')
  if (onePerSubspecies.value) parts.push('Unique Subsp')
  if (showBoxes.value) parts.push('Wing boxes')
  if (calibrateColors.value && lutStatus.value === 'ready') parts.push('Calibrated')
  return parts.join(' · ')
})
</script>

<template>
  <component :is="isPhone ? 'details' : 'div'" class="opt-box wg-box rounded border" :class="isPhone ? 'opt-folded' : 'p-3'">
    <summary v-if="isPhone" class="opt-summary"><span class="fw-bold">View:</span> <span class="opt-summary-text">{{ summary }}</span></summary>
    <div class="row g-2 align-items-end m-0" :class="{ 'opt-fields': isPhone }">
    <!-- phones always show one column (PhotoGrid), so Columns is hidden there -->
    <div class="d-none d-md-block col-md-2 col-xl-1">
      <label class="form-label small fw-bold" for="opt-columns">Columns</label>
      <select id="opt-columns" class="form-select form-select-sm" v-model="columns">
        <option value="Auto">Auto</option>
        <option value="1">1</option>
        <option value="2">2</option>
        <option value="3">3</option>
      </select>
    </div>
    <div :class="supportsStage ? 'col-6 col-md-3 col-xl-2' : 'col-6 col-md-4 col-xl-2'">
      <label class="form-label small fw-bold" for="opt-sort">Sort By</label>
      <select id="opt-sort" class="form-select form-select-sm" v-model="sortBy">
        <option value="Preservation_date">Date</option>
        <option value="CAM_ID">CAMID</option>
        <option value="Row Number">Row #</option>
        <option v-if="supportsModelConfidence" value="ModelConfidence">Model confidence (taxonomy)</option>
        <option v-if="supportsModelConfidence" value="SexConfidence">Model confidence (sex)</option>
      </select>
    </div>
    <div class="col-6 col-md-2 col-xl-1">
      <label class="form-label small fw-bold" for="opt-order">Order</label>
      <select id="opt-order" class="form-select form-select-sm" v-model="sortOrder">
        <option value="desc">Desc</option>
        <option value="asc">Asc</option>
      </select>
    </div>
    <div :class="supportsStage ? 'col-6 col-md-3 col-xl-2' : 'col-12 col-md-4 col-xl-2'">
      <label class="form-label small fw-bold" for="opt-side">Side</label>
      <select
        id="opt-side"
        class="form-select form-select-sm"
        v-model="side"
        :disabled="sideDisabled"
        :title="sideDisabled ? 'Dorsal/Ventral applies to adult wings only' : undefined"
      >
        <option>Dorsal</option>
        <option>Ventral</option>
        <option>Dorsal and Ventral</option>
      </select>
    </div>
    <div v-if="supportsStage" class="col-6 col-md-2 col-xl-auto">
      <label class="form-label small fw-bold" for="opt-stage">Stage</label>
      <select id="opt-stage" class="form-select form-select-sm" v-model="stage">
        <option value="Adults">Adults</option>
        <option value="Larvae">Larvae</option>
        <option value="Pupae">Pupae</option>
        <option value="All">All stages</option>
      </select>
    </div>
    <div :class="supportsStage ? 'col-12 col-xl' : 'col-12 col-xl-6'">
      <div class="opt-checks d-flex flex-wrap align-items-center column-gap-3 row-gap-1">
        <div class="form-check mb-0">
          <input class="form-check-input" type="checkbox" v-model="onlyPhotos" id="chkPhotosGlobal">
          <label class="form-check-label small" for="chkPhotosGlobal">Has Photos</label>
        </div>
        <div class="form-check mb-0">
          <input class="form-check-input" type="checkbox" v-model="onePerSubspecies" id="chkOneGlobal">
          <label class="form-check-label small" for="chkOneGlobal">Unique Subsp</label>
        </div>
        <!-- the image cache choice moved to the page footer (troubleshooting) -->
        <div class="form-check form-switch mb-0">
          <input class="form-check-input" type="checkbox" role="switch" id="chkShowBoxes"
                 v-model="showBoxes" aria-describedby="chkShowBoxesHelp">
          <label class="form-check-label small" for="chkShowBoxes">Wing boxes</label>
        </div>
        <span id="chkShowBoxesHelp" class="visually-hidden">Draw detected wing bounding boxes over each photo</span>
        <div class="form-check form-switch mb-0" :title="calibrateDisabled ? 'Calibration data not available yet' : undefined">
          <input class="form-check-input" type="checkbox" role="switch" id="chkCalibrateColors"
                 v-model="calibrateColors" :disabled="calibrateDisabled" aria-describedby="chkCalibrateColorsHelp">
          <label class="form-check-label small" for="chkCalibrateColors">
            Calibrate colors<span v-if="calibrateColors && lutStatus === 'loading'" class="text-body-secondary"> (loading&hellip;)</span><span v-else-if="lutStatus === 'empty'" class="text-body-secondary"> (unavailable)</span>
          </label>
        </div>
        <span id="chkCalibrateColorsHelp" class="visually-hidden">
          Normalize exposure and white balance using each photo's in-frame ColorChecker card
        </span>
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
