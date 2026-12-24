<script>
import { ref, shallowRef } from 'vue'
import { getChecklist } from '../composables/useCurationData.js'
import { loadTaxonNames, taxonNamesVersion } from '../utils/taxonNames.js'

// Shared across all TaxonTree instances: shallowRef avoids deep-proxying the
// 1.2 MB region checklist and avoids 200 duplicate async requests on mount.
const sharedChecklist = shallowRef(null)
let checklistStarted = false
function ensureSharedChecklist() {
  if (checklistStarted) return
  checklistStarted = true
  getChecklist()
    .then(c => { sharedChecklist.value = c })
    .catch(() => { checklistStarted = false })
}

const sharedNamesVersion = ref(taxonNamesVersion())
let namesStarted = false
function ensureSharedTaxonNames() {
  if (namesStarted) return
  namesStarted = true
  loadTaxonNames()
    .then(() => { sharedNamesVersion.value = taxonNamesVersion() })
    .catch(() => { namesStarted = false })
}
</script>

<script setup>
// Shared compact taxonomy table (Collection cards and AI Identifier):
// genus > species > subspecies, one line per taxon with its probability, a thin
// bar and (optionally) one iNaturalist thumbnail. Opens along the most likely
// path; "+ all species in <genus>" / "+ all subspecies" rows browse every taxon,
// including 0% ones. Every taxon row is selectable (click, Enter); arrows move,
// left/right collapse/expand. Guide links are NOT shown per row: the reference
// panel or drawer shows them once for the selected taxon. Logic in taxonTree.js.
import { reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import {
  buildTree, defaultExpansion, expandEverything, flattenTree, extraRows, probIndex,
  speciesCandidates, subspeciesCandidates, genusMembers, genusOf, treeKeyAction, GENUS_LIMIT,
} from '../utils/taxonTree.js'
import { fmtPct, preferredSubspeciesFor } from '../utils/aiCandidates.js'
import { fieldPhotos } from '../utils/inatPhotos.js'
import { fallbackToDirect } from '../utils/imageProxy.js'
import { formerlyText } from '../utils/taxonNames.js'

const props = defineProps({
  pred: { type: Object, default: null },
  // Collection: { species, subspecies, evidence } of the database record (RECORDED badge)
  recorded: { type: Object, default: null },
  selected: { type: String, default: '' },
  resetKey: { type: String, default: '' },        // expansion resets when this changes
  browse: { type: String, default: 'region' },    // 'region' (checklist by side) | 'vocabulary' (full model output)
  side: { type: String, default: '' },            // region mode: 'East' | 'West' | '' (either side)
  badges: { type: Boolean, default: false },      // RECORDED / PREDICTED badges
  thumbs: { type: Boolean, default: false },      // one iNaturalist thumbnail per species / genus row
  genusLimit: { type: Number, default: GENUS_LIMIT },
  expandAll: { type: Boolean, default: false },
  label: { type: String, default: 'Model predictions' },
  formerNames: { type: Boolean, default: false },  // row tooltip adds "formerly <old name>" (AI Identifier)
})
const emit = defineEmits(['select', 'activate'])

// ---- checklist (region mode) ----
const checklist = sharedChecklist
const namesVersion = sharedNamesVersion
onMounted(() => {
  if (props.browse === 'region') ensureSharedChecklist()
  ensureSharedTaxonNames()
})

// ---- tree + expansion ----
const tree = computed(() => buildTree(props.pred, props.recorded))
const idx = computed(() => probIndex(props.pred))
const topSpecies = computed(() => props.pred?.species?.[0]?.[0] || '')
const topSubsp = computed(() => props.pred?.subspecies?.[0]?.[0] || '')

const open = reactive({ genera: new Set(), species: new Set(), allSpecies: new Set(), allSubspecies: new Set() })
const showAllGenera = ref(false)
// species allowed to offer "+ all subspecies": the default path plus any the user opens
const browseSpecies = reactive(new Set())
function assign(next) {
  for (const k of ['genera', 'species', 'allSpecies', 'allSubspecies']) {
    open[k].clear()
    for (const v of next[k] || []) open[k].add(v)
  }
}
function reset() {
  const t = tree.value
  const def = defaultExpansion(t, { topSpecies: topSpecies.value, recordedSpecies: props.recorded?.species || '', selected: props.selected })
  browseSpecies.clear()
  for (const v of def.species) browseSpecies.add(v)
  if (props.expandAll) {
    showAllGenera.value = true
    const every = expandEverything(t)
    assign({ ...def, genera: every.genera, species: every.species })
  } else {
    showAllGenera.value = false
    assign(def)
  }
}
// only a new photo / specimen (or its first prediction) resets; a re-rank keeps the user's layout
watch(() => `${props.resetKey}|${tree.value.length > 0}`, reset, { immediate: true })
watch(() => props.expandAll, reset)
// a selection made outside the table (or kept across a re-rank) stays visible
watch(() => props.selected, (t) => {
  if (!t || rows.value.some((r) => r.taxon === t && r.rank)) return
  const d = defaultExpansion(tree.value, { selected: t })
  for (const k of ['genera', 'species', 'allSpecies', 'allSubspecies']) for (const v of d[k]) open[k].add(v)
  for (const v of d.species) browseSpecies.add(v)
})

// "+ all" candidates, memoised per prediction / checklist
const opts = computed(() => ({ mode: props.browse, checklist: checklist.value, side: props.side }))
const extraCache = computed(() => { void props.pred; void opts.value; void tree.value; void namesVersion.value; return { sp: new Map(), ss: new Map() } })
function extraSpecies(g) {
  const m = extraCache.value.sp
  if (!m.has(g.taxon)) {
    m.set(g.taxon, extraRows(speciesCandidates(props.pred, g.taxon, opts.value), g.species.map((s) => s.taxon), idx.value.species, 'species'))
  }
  return m.get(g.taxon)
}
function extraSubspecies(s) {
  const m = extraCache.value.ss
  if (!m.has(s.taxon)) {
    m.set(s.taxon, extraRows(subspeciesCandidates(props.pred, s.taxon, opts.value), s.subspecies.map((x) => x.taxon), idx.value.subspecies, 'subspecies'))
  }
  return m.get(s.taxon)
}

const keepGenera = computed(() => new Set([genusOf(props.selected), genusOf(props.recorded?.species || '')].filter(Boolean)))
const rows = computed(() => flattenTree(tree.value, {
  ...open, showAllGenera: showAllGenera.value, genusLimit: props.genusLimit, keepGenera: keepGenera.value,
  browseSpecies, extraSpecies, extraSubspecies,
}))

function toggle(r) {
  if (r.kind === 'genus') flip(open.genera, r.taxon)
  else if (r.kind === 'species') {
    // follow what the row shows: an open species with nothing visible counts as closed
    if (r.open) open.species.delete(r.taxon)
    else { open.species.add(r.taxon); browseSpecies.add(r.taxon) }
    // a browsed species has no model subspecies of its own: list them all at once
    if (r.extra && open.species.has(r.taxon)) open.allSubspecies.add(r.taxon)
  } else if (r.kind === 'all-species') flip(open.allSpecies, r.taxon)
  else if (r.kind === 'all-subspecies') flip(open.allSubspecies, r.taxon)
  else if (r.kind === 'more-genera') showAllGenera.value = !showAllGenera.value
}
function flip(set, v) { set.has(v) ? set.delete(v) : set.add(v) }
const isTaxonRow = (r) => r.kind === 'genus' || r.kind === 'species' || r.kind === 'subspecies'
// leaves carry no aria-expanded; toggle rows report whether their list is shown
const ariaExpanded = (r) => (isTaxonRow(r) ? (r.expandable ? r.open : undefined) : r.open)

// ---- display ----
const pct = (p) => (typeof p === 'number' && p >= 0 ? fmtPct(p) : '')
const barW = (p) => (typeof p === 'number' && p > 0 ? `${Math.max(2, Math.round(p * 100))}%` : '0')
const epithet = (t) => t.split(/\s+/).slice(2).join(' ')
const lc = (t) => String(t || '').toLowerCase()
const isRecorded = (r) => !!props.recorded && (
  (r.rank === 'species' && lc(r.taxon) === lc(props.recorded.species)) ||
  (r.rank === 'subspecies' && !!props.recorded.subspecies && lc(r.taxon) === lc(props.recorded.subspecies)))
const isPredicted = (r) => props.badges && (
  (r.rank === 'species' && lc(r.taxon) === lc(topSpecies.value)) ||
  (r.rank === 'subspecies' && lc(r.taxon) === lc(topSubsp.value)))
function toggleLabel(r) {
  if (r.kind === 'more-genera') return r.open ? '− fewer genera' : `+ ${r.count} more genera`
  const where = props.browse === 'region' && props.side ? `, ${props.side}` : ''
  if (r.kind === 'all-species') return r.open ? '− fewer species' : `+ all species in ${r.taxon} (${r.count}${where})`
  return r.open ? '− fewer subspecies' : `+ all subspecies (${r.count}${where})`
}
// tag text follows the location mode (rankLeaves: oor_label / oor_title)
const oorLabel = computed(() => props.pred?.oor_label || 'off-region')
const oorTitle = computed(() => props.pred?.oor_title || 'Not recorded in the selected region')
const rowTitle = (r) => {
  if (!isTaxonRow(r)) return undefined
  void namesVersion.value
  const f = props.formerNames && r.rank !== 'genus' ? formerlyText(r.taxon) : ''
  return f ? `${r.taxon} (${f})` : r.taxon
}
const rowLabel = (r) => {
  if (!isTaxonRow(r)) return toggleLabel(r)
  const bits = [`${r.rank} ${r.taxon}`]
  if (pct(r.prob)) bits.push(pct(r.prob))
  if (isRecorded(r)) bits.push('recorded')
  if (isPredicted(r)) bits.push('predicted')
  if (r.oor) bits.push(oorLabel.value)
  return bits.join(', ')
}

// ---- thumbnails: one per species row (genus rows use their top species) ----
const thumbFor = (r) => {
  if (!props.thumbs) return ''
  if (r.kind === 'species') return r.taxon
  if (r.kind === 'genus') {
    const g = tree.value.find((x) => x.taxon === r.taxon)
    return g?.species[0]?.taxon || genusMembers(props.pred, r.taxon, 1)[0] || ''
  }
  return ''
}
// Precompute preferred subspecies and cache key once per visible row taxon.
const thumbEntries = computed(() => {
  const m = new Map()
  if (!props.thumbs) return m
  for (const r of rows.value) {
    const taxon = thumbFor(r)
    if (!taxon || m.has(taxon)) continue
    const pref = preferredSubspeciesFor(props.pred, taxon)
    m.set(taxon, { taxon, pref, key: pref ? `${taxon}|${pref}` : taxon })
  }
  return m
})
const thumbEntry = (r) => {
  const taxon = thumbFor(r)
  return taxon ? thumbEntries.value.get(taxon) || null : null
}
const thumbUrl = ref({})   // thumbKey -> url | '' (loading / none)
// taxa whose photo failed through the proxy and directly: the empty slot, not a broken-image icon
const thumbFailed = reactive({})
function onThumbError(e, key) {
  if (!fallbackToDirect(e)) thumbFailed[key] = true
}
function loadThumb(taxon, pref = '') {
  if (!taxon) return
  const key = pref ? `${taxon}|${pref}` : taxon
  if (key in thumbUrl.value) return
  thumbUrl.value = { ...thumbUrl.value, [key]: '' }
  fieldPhotos(taxon, pref ? { preferredSubspecies: pref, max: 1 } : { max: 1 })
    .then((r) => { thumbUrl.value = { ...thumbUrl.value, [key]: r.photos[0]?.thumb || '' } })
    .catch(() => {})
}
// Only rows actually on screen fetch (respects the iNaturalist token bucket).
let io = null
function observeThumb(el) {
  if (!el || !props.thumbs) return
  if (!io) {
    if (typeof IntersectionObserver !== 'function') { loadThumb(el.dataset.thumb, el.dataset.thumbPref || ''); return }
    io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { loadThumb(e.target.dataset.thumb, e.target.dataset.thumbPref || ''); io.unobserve(e.target) }
    }, { rootMargin: '80px' })
  }
  io.observe(el)
}
onBeforeUnmount(() => io?.disconnect())

// ---- selection + keyboard (roving tabindex over the visible rows) ----
const treeEl = ref(null)
const focusKey = ref('')
const tabStop = computed(() => {
  const keys = rows.value.map((r) => r.key)
  if (keys.includes(focusKey.value)) return focusKey.value
  const sel = rows.value.find((r) => isTaxonRow(r) && r.taxon === props.selected)
  return sel ? sel.key : keys[0]
})
function focusRow(key) {
  focusKey.value = key
  nextTick(() => [...(treeEl.value?.querySelectorAll('[data-key]') || [])].find((x) => x.dataset.key === key)?.focus())
}
function choose(r) {
  if (!isTaxonRow(r)) { toggle(r); return }
  focusKey.value = r.key
  // a collapsed row only opens (and selects) on the first tap; 'activate' waits
  // for a tap on an open row or a leaf
  const opening = r.expandable && !r.open
  if (opening) toggle(r)
  emit('select', r.taxon)
  if (!opening) emit('activate', r.taxon)
}
function onKey(e, r) {
  const act = treeKeyAction(rows.value, r.key, e.key)
  if (!act) return
  e.preventDefault()
  if (act.focus) focusRow(act.focus)
  else if (act.toggle) toggle(r)
  else if (act.select) choose(r)
}
defineExpose({ rows })
</script>

<template>
  <div ref="treeEl" class="taxon-tree" :class="{ 'with-thumbs': thumbs, 'with-badges': badges }" role="tree" :aria-label="label">
    <div v-for="r in rows" :key="r.key" :data-key="r.key" role="treeitem"
      class="tt-row" :class="[`lv${r.level}`, `k-${r.kind}`, {
        sel: isTaxonRow(r) && r.taxon === selected, extra: r.extra, 'rec-hit': isTaxonRow(r) && isRecorded(r) }]"
      :aria-level="r.level" :aria-expanded="ariaExpanded(r)"
      :aria-selected="isTaxonRow(r) ? r.taxon === selected : undefined" :aria-label="rowLabel(r)"
      :tabindex="r.key === tabStop ? 0 : -1" :title="rowTitle(r)"
      @click="choose(r)" @keydown="onKey($event, r)">
      <template v-if="isTaxonRow(r)">
        <span v-if="r.expandable" class="tt-chev" :class="{ open: r.open }" aria-hidden="true"
          @click.stop="toggle(r)">&#9656;</span>
        <span v-else class="tt-chev none" aria-hidden="true"></span>
        <span v-if="thumbEntry(r)" :ref="observeThumb" :data-thumb="thumbEntry(r).taxon" :data-thumb-pref="thumbEntry(r).pref" class="tt-thumb"
          :class="{ empty: thumbFailed[thumbEntry(r).key] }" aria-hidden="true">
          <img v-if="thumbUrl[thumbEntry(r).key] && !thumbFailed[thumbEntry(r).key]" :src="thumbUrl[thumbEntry(r).key]" alt="" loading="lazy"
            referrerpolicy="no-referrer" @error="onThumbError($event, thumbEntry(r).key)" />
        </span>
        <span v-else-if="thumbs && r.kind !== 'subspecies'" class="tt-thumb empty" aria-hidden="true"></span>
        <span class="tt-label">
          <span class="tt-name">
            <template v-if="r.rank === 'genus'">{{ r.taxon }}</template>
            <template v-else-if="r.rank === 'species'"><em>{{ r.taxon }}</em></template>
            <template v-else><span class="ssp">ssp.</span> <em>{{ epithet(r.taxon) }}</em></template>
          </span>
          <span v-if="isRecorded(r) || isPredicted(r) || r.oor" class="tt-badges">
            <span v-if="isRecorded(r)" class="tt-badge rec" title="Recorded ID in the database">recorded</span>
            <span v-if="isPredicted(r)" class="tt-badge pred" title="Model's top prediction">predicted</span>
            <span v-if="r.oor" class="tt-badge oor" :title="oorTitle">{{ oorLabel }}</span>
          </span>
        </span>
        <span class="tt-bar" aria-hidden="true"><span class="fill" :style="{ width: barW(r.prob) }"></span></span>
        <span class="tt-pct">{{ pct(r.prob) }}</span>
      </template>
      <span v-else class="tt-more">{{ toggleLabel(r) }}</span>
    </div>
  </div>
</template>

<style scoped>
.taxon-tree { font-size: .8rem; line-height: 1.25; }
.tt-row { display: flex; align-items: center; gap: .35rem; min-height: 20px; padding: 1px 6px; border-radius: 4px; cursor: pointer; }
.tt-row:hover { background: var(--wg-hover); }
.tt-row:focus-visible { outline-offset: -2px;   /* inside the row: the shared ring, drawn inset */ }
.lv1 { margin-top: 2px; }
.lv1.k-genus { background: var(--wg-genus); font-weight: 700; color: var(--wg-text-strong); }
.lv1.k-genus:hover { background: var(--wg-genus-hover); }
.lv2 { padding-left: calc(6px + 1rem); }
.lv3 { padding-left: calc(6px + 2.3rem); }
.tt-row.sel { background: var(--wg-sel-bg); box-shadow: inset 3px 0 0 #16a34a; }
.tt-row.sel:hover { background: var(--wg-sel-hover); }
.rec-hit:not(.sel) { background: var(--wg-rec-bg); box-shadow: inset 3px 0 0 var(--wg-recorded); }
.tt-chev { flex: 0 0 14px; width: 14px; text-align: center; color: var(--wg-text-3); font-size: .7rem; transition: transform .15s ease; }
.tt-chev.open { transform: rotate(90deg); }
.tt-thumb { flex: 0 0 auto; width: 28px; height: 28px; border-radius: 4px; background: var(--wg-line); overflow: hidden; }
.tt-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.with-thumbs .tt-row { min-height: 32px; }
.with-thumbs .k-subspecies, .with-thumbs .tt-row:not(.k-genus):not(.k-species) { min-height: 24px; }
.tt-label { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: .35rem; }
.tt-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tt-badges { flex: 0 0 auto; display: flex; gap: .35rem; }
.ssp { color: var(--wg-faint); font-size: .9em; }
.extra .tt-name { color: var(--wg-muted); }
.tt-badge { flex: 0 0 auto; font-size: .58rem; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; border-radius: 4px; padding: 0 4px; border: 1px solid; }
.tt-badge.rec { color: var(--wg-recorded); background: var(--wg-card); border-color: currentColor; }
.tt-badge.pred { color: var(--wg-predicted); background: var(--wg-card); border-color: currentColor; }
.tt-badge.oor { color: #b45309; background: #fff7ed; border-color: #fed7aa; text-transform: none; font-weight: 400; letter-spacing: 0; font-size: .62rem; }
.tt-bar { flex: 0 0 44px; height: 4px; background: var(--wg-line); border-radius: 2px; overflow: hidden; }
.tt-bar .fill { display: block; height: 100%; background: #16a34a; }
.k-genus .tt-bar .fill { background: var(--wg-muted); }
.extra .tt-bar .fill { background: var(--wg-faint); }
.tt-pct { flex: 0 0 2.4rem; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--wg-text-3); }
.tt-more { color: var(--wg-text-3); font-size: .72rem; border: 1px dashed var(--wg-line-strong); background: var(--wg-card-2); border-radius: 999px; padding: 0 8px; }
.tt-row:hover .tt-more { border-color: var(--wg-faint); background: var(--wg-hover); }
.k-all-species, .k-all-subspecies, .k-more-genera { min-height: 22px; }
.k-all-species { padding-left: calc(6px + 1rem + 14px + .35rem); }
.k-all-subspecies { padding-left: calc(6px + 2.3rem); }
/* in the prediction cards a name is never cut: it wraps, and its badges go under it */
.with-badges .tt-label { flex-direction: column; align-items: flex-start; gap: 1px; }
.with-badges .tt-label .tt-name { flex: none; max-width: 100%; overflow: visible; white-space: normal; overflow-wrap: break-word; }
/* narrowest phones: a shorter bar, so species names such as Peridroma chersotoides fit */
@media (max-width: 400px) { .tt-bar { flex: 0 0 22px; } }
/* touch screens: every row, the "+ all" rows too, is a 44 px tap target */
@media (pointer: coarse) {
  .taxon-tree .tt-row, .taxon-tree.with-thumbs .tt-row,
  .taxon-tree.with-thumbs .k-subspecies, .taxon-tree.with-thumbs .tt-row:not(.k-genus):not(.k-species),
  .taxon-tree .k-all-species, .taxon-tree .k-all-subspecies, .taxon-tree .k-more-genera { min-height: 44px; }
}
</style>
