<script setup>
// Visual guide for two look-alike butterflies in the AI Identifier results
// (match from utils/confirmarVisualRouter.js). Either:
//  - a checked comparison plate, full width and readable without a click; a click on
//    the plate (or "Enlarge guide") opens it in the gallery lightbox, with the user's
//    photo one arrow away. Pills switch between guides or regions when there are more
//    than one; when the side of the Andes is not known and the guide is for one side
//    only, a line at the top says so, with West / East to choose; or
//  - a short note when the pair cannot be told apart in photos or has no checked guide
//    for the region; or
//  - one line when the side the person chose has no guide, with West / East still there
//    so the other side brings the guide back.
import { computed, ref, watch } from 'vue'
import { usePhotoLightbox } from '../composables/usePhotoLightbox.js'

const props = defineProps({
  match: { type: Object, required: true },
  // the uploaded photo, offered beside the plate in the lightbox
  userPhotoSrc: { type: String, default: '' },
})
const emit = defineEmits(['select-card', 'select-side', 'select-guide'])

// West first, as on a map
const SIDES = ['West', 'East']
const SIDE_REGION = { West: 'West Ecuador', East: 'East Ecuador' }

const { openLightbox } = usePhotoLightbox()
const imgError = ref(false)
const imgLoaded = ref(false)
const imgEl = ref(null)

// another region or guide is another file
watch(() => props.match.imageUrl, () => { imgError.value = false; imgLoaded.value = false })
// a cached plate can be complete before the load event is bound
watch(imgEl, (el) => { if (el?.complete && el.naturalWidth > 0) imgLoaded.value = true })

// A taxon as species (genus and epithet) and form (subspecies). In a pair of two forms
// of one species the forms read strongest, since they are all that differs.
const split = (taxon) => {
  const words = String(taxon || '').trim().split(/\s+/)
  return { species: words.slice(0, 2).join(' '), form: words.slice(2).join(' ') }
}
const pair = computed(() => {
  const a = split(props.match.taxonA)
  const b = split(props.match.taxonB)
  return { a, b, byForm: !!a.form && !!b.form && a.species === b.species }
})

const isCard = computed(() => props.match.displayKind === 'card' && !!props.match.imageUrl)
// "Heliconius erato" -> "H. erato" for a pill; form pairs ("a / b") stay as they are
const shortTaxon = (label) => {
  const words = String(label).trim().split(/\s+/)
  return words.length >= 2 && !label.includes('/') ? `${words[0][0]}. ${words.slice(1).join(' ')}` : label
}
const isComimic = computed(() => ['top1_comimic', 'compared_comimic', 'runner_up_comimic'].includes(props.match.source))
const guideOptions = computed(() => (isCard.value ? (props.match.guideOptions || []) : []).map((opt) => {
  const i = opt.label.indexOf(' vs. ')
  return {
    pairId: opt.pairId,
    both: i === -1 ? null : [shortTaxon(opt.label.slice(0, i)), shortTaxon(opt.label.slice(i + 5))],
    single: i === -1 ? shortTaxon(opt.label) : null,
  }
}))
const hasRegionSwitcher = computed(() => isCard.value && props.match.canSwitchRegion && props.match.alternateCards.length > 1)
// the side is not known and the guide shown is for one side only
const unknownSide = computed(() => (isCard.value && props.match.regionFallback ? props.match.guideSide : null))
// a manual West / East choice stays switchable even when it lands on another guide
const chosenSide = computed(() => (isCard.value && !unknownSide.value ? props.match.chosenSide || null : null))
// the line above already names the region in the badge's words
const regionSaid = computed(() => (!!unknownSide.value && props.match.regionBadge === SIDE_REGION[unknownSide.value]) || (!!chosenSide.value && props.match.regionBadge === SIDE_REGION[chosenSide.value]))
const sideNote = computed(() => (isCard.value ? props.match.sideNote || null : null))
const sideNotePair = computed(() => (sideNote.value ? { a: split(sideNote.value.taxonA), b: split(sideNote.value.taxonB) } : null))
const plateStyle = computed(() => (props.match.imageWidth && props.match.imageHeight
  ? { aspectRatio: `${props.match.imageWidth} / ${props.match.imageHeight}` } : undefined))

function enlarge() {
  if (!props.match.imageUrl || imgError.value) return
  const caption = [`${props.match.taxonA} vs. ${props.match.taxonB}`, props.match.regionBadge].filter(Boolean).join(' · ')
  const photos = [{ src: props.match.imageUrl, alt: props.match.altText || caption, caption }]
  if (props.userPhotoSrc) photos.push({ src: props.userPhotoSrc, alt: 'Your photo', caption: 'Your photo' })
  openLightbox({ photos, index: 0 })
}
</script>

<template>
  <section v-if="isCard" class="cv-card" aria-label="Visual guide to tell look-alike species apart"
    data-testid="confirmar-visual-card" :data-card-id="match.cardId" :data-pair-id="match.pairId">
    <!-- side of the Andes unknown, or chosen manually on the card: keep West / East switchable -->
    <div v-if="unknownSide || (chosenSide && !hasRegionSwitcher)" class="cv-unknown" :class="{ 'cv-chosen': !!chosenSide }" data-testid="confirmar-region-unknown">
      <p v-if="unknownSide" class="cv-unknown-text mb-0" role="status">This guide is for {{ SIDE_REGION[unknownSide] }}. Where was the photo taken?</p>
      <p v-else class="cv-unknown-text mb-0" role="status">Showing guide for {{ SIDE_REGION[chosenSide] }}.</p>
      <div v-if="!hasRegionSwitcher" class="cv-seg" role="group" aria-label="The photo's side of the Andes">
        <button v-for="s in SIDES" :key="s" type="button" class="cv-seg-btn" :class="{ on: chosenSide === s }"
          :aria-pressed="chosenSide ? chosenSide === s : undefined" :data-testid="`confirmar-side-${s}`"
          @click="emit('select-side', s)">{{ s }}</button>
      </div>
    </div>

    <div class="cv-head">
      <div class="cv-badges">
        <span class="cv-badge cv-badge-main">Visual guide</span>
        <span v-if="match.regionBadge && !hasRegionSwitcher && !regionSaid" class="cv-badge" data-testid="confirmar-region-badge">{{ match.regionBadge }}</span>
        <span v-if="match.viewBadge" class="cv-badge" data-testid="confirmar-view-badge">{{ match.viewBadge }}</span>
        <button v-if="!imgError" type="button" class="btn btn-sm btn-outline-primary cv-zoom-btn ms-auto" data-testid="confirmar-zoom-button"
          @click="enlarge">&#x2922; Enlarge guide</button>
      </div>

      <!-- phones: one taxon per line, so a long subspecies name never breaks mid-name -->
      <h3 class="cv-pair" :class="{ 'by-form': pair.byForm }" data-testid="confirmar-pair-title">
        <span class="cv-taxon"><i class="sp">{{ pair.a.species }}</i><template v-if="pair.a.form">{{ ' ' }}<i class="fm">{{ pair.a.form }}</i></template></span>{{ ' ' }}<span class="cv-taxon"><span class="cv-vs">vs.</span>{{ ' ' }}<i class="sp">{{ pair.b.species }}</i><template v-if="pair.b.form">{{ ' ' }}<i class="fm">{{ pair.b.form }}</i></template></span>
      </h3>
      <p v-if="isComimic" class="cv-sub mb-0" data-testid="confirmar-comimic-line">A look-alike that is not among the AI's likely answers.</p>

      <div v-if="guideOptions.length > 1" class="cv-pills" role="group" aria-label="Choose which look-alike to compare with"
        data-testid="confirmar-guide-switcher">
        <button v-for="opt in guideOptions" :key="opt.pairId" type="button" class="cv-pill"
          :class="{ on: match.pairId === opt.pairId }" :aria-pressed="match.pairId === opt.pairId"
          :data-testid="`confirmar-guide-opt-${opt.pairId}`" @click="emit('select-guide', opt.pairId)">
          <template v-if="opt.both"><i>{{ opt.both[0] }}</i>&nbsp;<span class="cv-vs">vs.</span>&nbsp;<i>{{ opt.both[1] }}</i></template>
          <template v-else><span class="cv-vs">vs.</span>&nbsp;<i>{{ opt.single }}</i></template>
        </button>
      </div>

      <div v-if="hasRegionSwitcher" class="cv-pills" role="group" aria-label="Choose region for the visual guide"
        data-testid="confirmar-region-switcher">
        <button v-for="alt in match.alternateCards" :key="alt.cardId" type="button" class="cv-pill"
          :class="{ on: match.cardId === alt.cardId }" :aria-pressed="match.cardId === alt.cardId"
          :data-testid="`confirmar-region-opt-${alt.cardId}`" @click="emit('select-card', alt.cardId)">{{ alt.regionBadge }}</button>
      </div>
    </div>

    <!-- the plate; a click opens it large -->
    <button v-if="!imgError" type="button" class="cv-plate-btn" aria-label="Enlarge visual guide" data-testid="confirmar-zoom-trigger"
      @click="enlarge">
      <span class="cv-plate" :style="plateStyle">
        <span v-if="!imgLoaded" class="cv-loading" role="status" data-testid="confirmar-img-loading">Loading guide…</span>
        <img ref="imgEl" :key="match.imageUrl" :src="match.imageUrl" :alt="match.altText || ''"
          :width="match.imageWidth || undefined" :height="match.imageHeight || undefined" decoding="async"
          :class="{ pending: !imgLoaded }" data-testid="confirmar-card-image"
          @load="imgLoaded = true" @error="imgError = true" />
      </span>
      <span class="cv-zoom-row" aria-hidden="true">&#x2922; Enlarge guide to read details</span>
    </button>
    <p v-else class="cv-error mb-0" role="status" data-testid="confirmar-img-error">Couldn't load the visual guide.</p>

    <!-- a runner-up pair with only a note: said here, small, so it never takes the guide's place -->
    <div v-if="sideNote && sideNotePair" class="cv-side-note" data-testid="confirmar-side-note"
      :data-pair-id="sideNote.pairId" :data-status="sideNote.status">
      <span class="cv-info" aria-hidden="true">i</span>
      <p class="mb-0 cv-pair-inline">
        <i>{{ sideNotePair.a.species }}</i><template v-if="sideNotePair.a.form">{{ ' ' }}<i>{{ sideNotePair.a.form }}</i></template>
        <span class="cv-vs">vs.</span>
        <i>{{ sideNotePair.b.species }}</i><template v-if="sideNotePair.b.form">{{ ' ' }}<i>{{ sideNotePair.b.form }}</i></template>:
        {{ sideNote.honestNote }}
      </p>
    </div>
  </section>

  <!-- the side chosen has no guide: say so on one line and keep the switch -->
  <section v-else-if="match.displayKind === 'side_empty'" class="cv-card cv-empty" aria-label="Visual guide"
    data-testid="confirmar-side-empty" :data-pair-id="match.pairId">
    <div class="cv-unknown">
      <p class="cv-unknown-text mb-0" role="status">No checked visual guide for {{ SIDE_REGION[match.chosenSide] || 'this region' }}.</p>
      <div class="cv-seg" role="group" aria-label="The photo's side of the Andes">
        <button v-for="s in SIDES" :key="s" type="button" class="cv-seg-btn" :class="{ on: match.chosenSide === s }"
          :aria-pressed="match.chosenSide === s" :data-testid="`confirmar-side-${s}`"
          @click="emit('select-side', s)">{{ s }}</button>
      </div>
    </div>
  </section>

  <!-- pairs that cannot be told apart in photos, or have no checked guide for the region -->
  <section v-else-if="match.displayKind === 'honest_note' && match.honestNote" class="cv-note"
    aria-label="Look-alike species note" data-testid="confirmar-honest-note" :data-pair-id="match.pairId" :data-status="match.status">
    <span class="cv-info" aria-hidden="true">i</span>
    <div class="min-w-0">
      <span v-if="match.regionBadge" class="cv-badge cv-badge-warn" data-testid="confirmar-note-region">{{ match.regionBadge }}</span>
      <p class="cv-pair cv-pair-note mb-0" :class="{ 'by-form': pair.byForm }">
        <span class="d-block"><i class="sp">{{ pair.a.species }}</i><template v-if="pair.a.form">{{ ' ' }}<i class="fm">{{ pair.a.form }}</i></template></span>
        <span class="d-block"><span class="cv-vs">vs.</span>{{ ' ' }}<i class="sp">{{ pair.b.species }}</i><template v-if="pair.b.form">{{ ' ' }}<i class="fm">{{ pair.b.form }}</i></template></span>
      </p>
      <p class="cv-note-text mb-0" data-testid="confirmar-honest-note-text">{{ match.honestNote }}</p>
    </div>
  </section>
</template>

<style scoped>
.cv-card { background: var(--wg-card); border: 1px solid var(--wg-guide-accent); border-left: 4px solid var(--wg-guide-accent); border-radius: 8px; overflow: hidden; box-shadow: 0 1px 3px var(--wg-shadow); }

/* side unknown */
.cv-unknown { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .75rem; padding: .5rem .85rem; background: var(--wg-warn-bg); border-bottom: 1px solid var(--wg-warn-border); }
.cv-unknown.cv-chosen { background: var(--wg-card-2); border-bottom-color: var(--wg-line); }
.cv-unknown-text { flex: 1 1 14rem; min-width: 0; font-size: .85rem; color: var(--wg-warn-text); font-weight: 500; }
.cv-unknown.cv-chosen .cv-unknown-text { color: var(--wg-text-2); }
.cv-seg { display: inline-flex; flex: 0 0 auto; border: 1px solid var(--wg-control-border); border-radius: 6px; overflow: hidden; background: var(--wg-card); }
.cv-seg-btn { min-height: 34px; padding: 0 .9rem; border: 0; background: transparent; color: var(--wg-text-strong); font-size: .85rem; font-weight: 600; }
.cv-seg-btn + .cv-seg-btn { border-left: 1px solid var(--wg-control-border); }
.cv-seg-btn:hover { background: var(--wg-chip-bg); color: var(--wg-chip-text); }
.cv-seg-btn:active { background: var(--wg-chip-hover); }
.cv-seg-btn.on { background: var(--wg-chip-bg); color: var(--wg-chip-text); box-shadow: inset 0 0 0 1px var(--wg-guide-accent); }
.cv-empty .cv-unknown { border-bottom: 0; }

/* head: badges, pair, switchers */
.cv-head { padding: .65rem .85rem .7rem; border-bottom: 1px solid var(--wg-line); }
.cv-badges { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; }
.cv-badge { display: inline-block; font-size: .72rem; font-weight: 600; line-height: 1.5; padding: 0 .45rem; border-radius: 4px; background: var(--wg-hover); color: var(--wg-text-2); }
.cv-badge-main { background: var(--wg-chip-bg); color: var(--wg-chip-text); }
.cv-badge-warn { background: transparent; border: 1px solid var(--wg-warn-border); color: var(--wg-warn-text); margin-bottom: .25rem; }
.cv-zoom-btn { font-size: .78rem; padding: .1rem .55rem; }
.cv-pair { margin: .45rem 0 0; font-size: 1.02rem; line-height: 1.35; font-weight: 400; color: var(--wg-text-strong); }
.cv-pair .sp { font-weight: 600; }
.cv-pair .fm { font-weight: 400; }
.cv-pair.by-form .sp { font-weight: 400; }
.cv-pair.by-form .fm { font-weight: 600; }
.cv-vs { font-style: normal; font-size: .85em; color: var(--wg-muted); }
.cv-sub { margin-top: .2rem; font-size: .82rem; color: var(--wg-muted); }
.cv-pills { display: flex; flex-wrap: wrap; gap: .35rem; margin-top: .55rem; }
.cv-pill { min-height: 34px; padding: .2rem .7rem; border: 1px solid var(--wg-control-border); border-radius: 6px; background: var(--wg-card); color: var(--wg-text-strong); font-size: .84rem; font-weight: 500; transition: border-color .12s, background .12s, transform .12s; }
.cv-pill:hover { border-color: var(--wg-guide-accent); background: var(--wg-chip-bg); }
.cv-pill:active { transform: scale(.97); }
.cv-pill.on { border-color: var(--wg-guide-accent); background: var(--wg-chip-bg); color: var(--wg-chip-text); box-shadow: inset 0 0 0 1px var(--wg-guide-accent); font-weight: 600; }

/* the plate */
.cv-plate-btn { display: block; width: 100%; padding: .6rem; border: 0; background: var(--wg-card-2); color: inherit; text-align: left; cursor: zoom-in; }
.cv-plate-btn:focus-visible { outline-offset: -3px; }
.cv-plate { position: relative; display: block; overflow: hidden; border-radius: 6px; border: 1px solid var(--wg-line-strong); background: #f6f3ec; }
.cv-plate img { position: relative; display: block; width: 100%; height: auto; transition: transform .15s ease, opacity .15s ease; }
.cv-plate img.pending { opacity: 0; }
.cv-loading { position: absolute; inset: 0; display: grid; place-items: center; font-size: .85rem; color: #5e6e84; }
.cv-zoom-row { display: none; }
@media (hover: hover) {
  .cv-plate-btn:hover img { transform: scale(1.02); }
}
.cv-plate-btn:active img { transform: scale(1.01); }
@media (prefers-reduced-motion: reduce) {
  .cv-plate img, .cv-pill { transition: none; }
  .cv-plate-btn:hover img, .cv-plate-btn:active img, .cv-pill:active { transform: none; }
}
.cv-error { margin: .6rem; padding: .6rem .75rem; border: 1px solid var(--wg-line-strong); border-radius: 6px; font-size: .85rem; color: var(--wg-muted); }

/* runner-up note under the plate, and the standalone note */
.cv-side-note { display: flex; align-items: flex-start; gap: .5rem; padding: .55rem .85rem; border-top: 1px solid var(--wg-warn-border); background: var(--wg-warn-bg); font-size: .84rem; color: var(--wg-text-strong); }
.cv-note { display: flex; align-items: flex-start; gap: .6rem; padding: .7rem .85rem; border: 1px solid var(--wg-warn-border); border-left: 4px solid var(--wg-uncertain-accent); border-radius: 8px; background: var(--wg-warn-bg); font-size: .88rem; color: var(--wg-text-strong); }
.cv-pair-note { margin-top: 0; font-size: .95rem; color: var(--wg-warn-text); }
.cv-note-text { margin-top: .3rem; line-height: 1.4; }
.cv-info { flex: 0 0 auto; display: inline-grid; place-items: center; width: 18px; height: 18px; margin-top: .1rem; border-radius: 50%; border: 1.5px solid var(--wg-warn-text); color: var(--wg-warn-text); font: italic 700 .72rem/1 Georgia, serif; }
.min-w-0 { min-width: 0; }

/* phones: the plate edge to edge, one taxon per line, the zoom action under the plate */
@media (max-width: 767.98px) {
  .cv-card { border-left-width: 0; border-right-width: 0; border-radius: 0; box-shadow: none; }
  /* beats the global touch rule that makes every .btn inline-flex */
  .cv-badges .cv-zoom-btn.btn { display: none; }
  .cv-taxon { display: block; }
  .cv-plate-btn { padding: 0; }
  .cv-plate { border-radius: 0; border-width: 0 0 1px; }
  .cv-zoom-row { display: flex; align-items: center; justify-content: center; gap: .35rem; min-height: 44px; font-size: .88rem; font-weight: 600; color: var(--wg-chip-text); background: var(--wg-card); }
  .cv-plate-btn:active .cv-zoom-row { background: var(--wg-chip-bg); }
}
@media (pointer: coarse) {
  .cv-pill, .cv-seg-btn { min-height: 44px; }
}
</style>
