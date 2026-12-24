<script setup>
// The model's leading species, one line each: wing miniature, name, bar, percentage. The recorded
// species is always among them when it is not the model's first choice (utils/predictionPreview.js).
import { computed, reactive, watch } from 'vue'
import SpeciesMiniature from './SpeciesMiniature.vue'
import { publicationPreview } from '../composables/usePublicationView.js'
import { fmtPct } from '../utils/aiCandidates.js'

const props = defineProps({
  preview: { type: Object, required: true },
  exclude: { type: String, default: '' },
  approved: { type: Object, default: null },
  interactive: { type: Boolean, default: true },   // false in Publication view: nothing opens
  nearViewport: { type: Boolean, default: true }
})
defineEmits(['compare'])
// Publication view: nothing is drawn unless every name passes the check again here
const rows = computed(() => (props.interactive ? props.preview.rows : publicationPreview(props.preview)?.rows || []))
const picture = computed(() => (props.interactive ? { width: 48, height: 42 } : { width: 64, height: 72 }))

const kinds = reactive({})   // taxon -> { source, observer }
watch(() => props.exclude, () => { for (const k of Object.keys(kinds)) delete kinds[k] })
const setKind = (taxon, source, observer) => { kinds[taxon] = { source, observer } }
const hasPicture = (taxon) => kinds[taxon]?.source !== 'none'
const seen = reactive({ near: props.nearViewport })
watch(() => props.nearViewport, (near) => { if (near) seen.near = true })
</script>

<template>
  <div class="pp" :class="{ print: !interactive }">
    <p v-if="preview.weak" class="pp-weak">No strong match</p>
    <ol v-if="rows.length" class="pp-list" :aria-label="interactive ? 'Species predictions' : 'Predicted species'">
      <li v-for="row in rows" :key="row.taxon" class="pp-row" :class="{ predicted: row.predicted, recorded: row.recorded, 'no-pic': !hasPicture(row.taxon) }">
        <component :is="interactive ? 'button' : 'span'" v-if="hasPicture(row.taxon)" :type="interactive ? 'button' : undefined" class="pp-mini"
          :aria-label="interactive ? `Compare with ${row.taxon}` : undefined" :title="interactive ? 'Compare photos' : undefined"
          @click="interactive && $emit('compare', row.taxon)">
          <SpeciesMiniature v-if="seen.near" :taxon="row.taxon" :exclude="exclude" :approved="approved" v-bind="picture" @kind="(source, observer) => setKind(row.taxon, source, observer)" />
        </component>
        <span class="pp-name">
          <em>{{ row.taxon }}</em>
          <span v-if="row.predicted || row.recorded || kinds[row.taxon]?.source === 'field'" class="pp-tags">
            <span v-if="row.predicted" class="wg-tag wg-tag--predicted">Predicted</span>
            <span v-if="row.recorded" class="wg-tag wg-tag--recorded">Recorded</span>
            <span v-if="kinds[row.taxon]?.source === 'field'" class="pp-field" :title="`Photo: ${kinds[row.taxon].observer}, iNaturalist`">Field photo</span>
          </span>
        </span>
        <button v-if="interactive && !hasPicture(row.taxon)" type="button" class="pp-compare" :aria-label="`Compare with ${row.taxon}`" @click="$emit('compare', row.taxon)">Compare</button>
        <span v-if="row.score === null" class="pp-absent">Not in top 5</span>
        <span v-else class="pp-score">
          <span class="pp-bar" aria-hidden="true"><span :style="{ width: `${Math.max(2, row.score * 100)}%` }"></span></span>
          <span class="pp-pct">{{ fmtPct(row.score) }}</span>
        </span>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.pp { text-align: left; }
.pp-weak { margin: 0; padding: 8px 0; color: var(--wg-text-2); font-size: 0.875rem; font-weight: 600; }
.pp-list { list-style: none; margin: 0; padding: 0; }
.pp-row { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 3px 0; }
.pp-row + .pp-row { border-top: 1px solid var(--wg-line); }
/* a real 50 x 44 px button; the picture clips itself, so nothing of the tap area is cut off */
.pp-mini { flex: none; display: flex; align-items: center; justify-content: center; min-width: 50px; min-height: 44px; padding: 0; border: 1px solid var(--wg-card-border); border-radius: 4px; background: var(--wg-card-2); }
button.pp-mini { cursor: pointer; }
button.pp-mini:hover { border-color: var(--wg-focus); }
button.pp-mini:hover :deep(.mini > *) { transform: scale(1.08); }
button.pp-mini:active :deep(.mini > *) { transform: scale(1); }
.pp-name { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; color: var(--wg-text-strong); font-size: 0.9375rem; line-height: 1.25; overflow-wrap: break-word; }
.predicted .pp-name em { font-weight: 600; }
.pp-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.pp-field { color: var(--wg-muted); font-size: 0.75rem; }
.pp-score { flex: none; display: flex; align-items: center; gap: 8px; }
.pp-bar { width: 64px; height: 8px; border-radius: 4px; overflow: hidden; background: var(--wg-bar-track); }
.print .pp-bar { width: 48px; }
.pp-bar > span { display: block; height: 100%; border-radius: 4px; background: var(--wg-bar); }
.predicted .pp-bar > span { background: var(--wg-predicted); }
.recorded:not(.predicted) .pp-bar > span { background: var(--wg-recorded); }
.pp-pct { min-width: 40px; text-align: right; font-size: 0.9375rem; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--wg-text-strong); }
.pp-absent { flex: none; color: var(--wg-text-3); font-size: 0.8125rem; }
.pp-compare { flex: none; min-height: 32px; padding: 0 10px; border: 1px solid var(--wg-control-border); border-radius: 6px; background: var(--wg-card); color: var(--wg-text-strong); font-size: 0.8125rem; }
.pp-compare:hover { border-color: var(--wg-focus); background: var(--wg-chip-bg); }
@media (pointer: coarse) { .pp-compare { min-height: 44px; } }
@media (max-width: 575.98px) {
  /* the bar goes under the percentage, so a species name keeps one line and a row stays 48 px */
  .pp-row { padding: 1px 0; }
  .pp-score { flex-direction: column-reverse; align-items: flex-end; gap: 4px; }
  .pp-bar { width: 48px; height: 6px; }
}
@media (prefers-reduced-motion: reduce) { button.pp-mini:hover :deep(.mini > *) { transform: none; } }
</style>
