<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { usePanzoomRegistry } from './composables/usePanzoomRegistry.js'
import { useGlobalGalleryOptions } from './composables/useGlobalGalleryOptions.js'
import { useDataset } from './composables/useDataset.js'
import { preloadBoxes, getChecklist } from './composables/useCurationData.js'
import { useWingOutlines } from './composables/useWingOutlines.js'
import { useColorCalibration } from './composables/useColorCalibration.js'
import { isSplitSide } from './utils/galleryViews.js'
import { extractGoogleDriveFileId, checkAllTiers } from './utils/imageProxy.js'

import CollectionTab from './components/CollectionTab.vue'
import InsectaryTab from './components/InsectaryTab.vue'
import CrisprTab from './components/CrisprTab.vue'
import SearchTab from './components/SearchTab.vue'
import UpdateTab from './components/UpdateTab.vue'
import AIIdTab from './components/AIIdTab.vue'
import GalleryOptionsBar from './components/GalleryOptionsBar.vue'
import TaxonDrawer from './components/TaxonDrawer.vue'
import PhotoLightbox from './components/PhotoLightbox.vue'
import ColorCalibrationDefs from './components/ColorCalibrationDefs.vue'
import SettingsMenu from './components/SettingsMenu.vue'
import ThemeToggle from './components/ThemeToggle.vue'
import { useTaxonDrawer } from './composables/useTaxonDrawer.js'
import PublicationView from './components/PublicationView.vue'
import { usePublicationView } from './composables/usePublicationView.js'

// ?publication=1: a page with one approved, anonymous specimen instead of the gallery
const { publication } = usePublicationView()

// Pinned in the top navbar so they stay reachable while scrolling through photos.
const { side, zoomWings, showOutlines, expandPredictions, calibrateColors } = useGlobalGalleryOptions()

// The outlines file is fetched once when either Wing outlines or Split (D | V)
// is active so exact seam_x / layout / wing-box geometry is derived in-memory.
const { outlineStatus, ensureOutlines } = useWingOutlines()
watch([showOutlines, side], ([outlinesOn, currentSide], prev) => {
  if (outlinesOn || currentSide === 'Split (D | V)' || isSplitSide(currentSide)) {
    const userToggledOn = Boolean(prev) && ((outlinesOn && !prev[0]) || (isSplitSide(currentSide) && !isSplitSide(prev[1])))
    ensureOutlines(undefined, { force: userToggledOn && outlineStatus.value === 'error' })
  }
}, { immediate: true })

// ColorChecker LUTs load in the background whenever "Calibrate colors" is on.
// Never overwrite calibrateColors on empty/error (preserves user preference & URL)
// and allow retrying when lutStatus === 'error'.
const { lutStatus, ensureColorLuts } = useColorCalibration()
const calibrateUnavailable = computed(() => lutStatus.value === 'empty' || lutStatus.value === 'error')
const calibrateTitle = computed(() => {
  if (lutStatus.value === 'loading') return 'Loading color calibration data…'
  if (lutStatus.value === 'error') return 'Color calibration failed to load — toggle off and on to retry'
  if (lutStatus.value === 'empty') return 'Calibration data not available yet'
  return 'Normalize exposure and white balance using each photo\'s in-frame ColorChecker card'
})
watch(calibrateColors, (on) => {
  if (on) ensureColorLuts()
}, { immediate: true })

const tabs = {
  'Collection': CollectionTab,
  'Insectary': InsectaryTab,
  'CRISPR': CrisprTab,
  'Search CAMID': SearchTab,
  'Update DB': UpdateTab,
  'AI Identifier': AIIdTab
}

// --- URL <-> tab routing (shareable deep links, e.g. .../ai_identifier) ---------
// Path-based under the Vite base (/Shiny_Ikiam_Wings_Gallery/). The dev server and a
// 404.html SPA fallback (see vite.config.js) serve the app for these deep links.
const BASE = import.meta.env.BASE_URL
const slugByTab = {
  'Collection': 'collection',
  'Insectary': 'insectary',
  'CRISPR': 'crispr',
  'Search CAMID': 'search',
  'Update DB': 'update',
  'AI Identifier': 'ai_identifier'
}
const tabBySlug = Object.fromEntries(Object.entries(slugByTab).map(([t, s]) => [s, t]))
function tabFromUrl() {
  let p = window.location.pathname
  if (p.startsWith(BASE)) p = p.slice(BASE.length)
  const slug = p.replace(/^\/+|\/+$/g, '').toLowerCase()
  return tabBySlug[slug] || 'Collection'
}
const currentTab = ref(tabFromUrl())
function navigate(name) {
  currentTab.value = name
  const url = BASE + (slugByTab[name] || '')
  if (window.location.pathname.replace(/\/+$/, '') !== url.replace(/\/+$/, '')) {
    window.history.pushState({}, '', url)
  }
  // collapsed (phone) menu: close it after a tab is picked, via Bootstrap's own toggler
  if (document.getElementById('navbarContent')?.classList.contains('show')) {
    document.querySelector('.navbar-toggler')?.click()
  }
}
function onPopState() { currentTab.value = tabFromUrl() }
// zoom switches and Reset zoom act on gallery photos: hidden where there are none
const hasPhotoTools = computed(() => !['AI Identifier', 'Update DB'].includes(currentTab.value))

// "Skip to filters": first Tab stop, moves focus past the navbar and the view options
const mainTask = ref(null)
const skipLabel = computed(() => (['Collection', 'Insectary', 'CRISPR'].includes(currentTab.value) ? 'Skip to filters' : 'Skip to main content'))
function skipToMain() {
  const el = mainTask.value
  if (!el) return
  el.focus({ preventScroll: true })
  const nav = document.querySelector('nav.sticky-top')
  const top = el.getBoundingClientRect().top + window.scrollY - (nav ? nav.getBoundingClientRect().height : 0) - 8
  window.scrollTo({ top: Math.max(0, top) })
}
// the compare drawer belongs to the gallery tab it was opened from
const { closeDrawer } = useTaxonDrawer()
watch(currentTab, () => closeDrawer())
// Tab in the browser title (Collection, the home tab, keeps the plain name); the build writes the same
// title into each tab page (vite.config.js) so shared links preview the right tab.
watch(currentTab, (name) => {
  document.title = name === 'Collection' ? 'Ikiam Wings Gallery' : `${name} · Ikiam Wings Gallery`
}, { immediate: true })

// Zoom Logic
const { attachGlobalListeners, resetAll } = usePanzoomRegistry()
attachGlobalListeners()

// Startup probe: test which image tiers are reachable
const { ensureLoaded } = useDataset('collection', './data/collection.json')

onMounted(async () => {
  if (publication.value) return
  window.addEventListener('popstate', onPopState)   // back/forward updates the tab
  try {
    const data = await ensureLoaded()
    const sample = data.find(item => item.URLd || item.URLv)
    if (sample) {
      const url = sample.URLd || sample.URLv
      const fileId = extractGoogleDriveFileId(url)
      if (fileId) checkAllTiers(fileId)
    }
  } catch { /* dataset load handled elsewhere */ }

  // Warm wing boxes (needed immediately with Zoom to wings default ON) and the
  // region checklist (used when All predictions opens) without blocking initial paint.
  preloadBoxes()
  const warmIdle = () => { getChecklist().catch(() => {}) }
  if (typeof requestIdleCallback === 'function') requestIdleCallback(warmIdle, { timeout: 3000 })
  else setTimeout(warmIdle, 1500)
})
</script>

<template>
  <PublicationView v-if="publication" />
  <div v-else>
    <a class="visually-hidden-focusable skip-link" href="#main-task" @click.prevent="skipToMain">{{ skipLabel }}</a>
    <!-- Navbar -->
    <!-- Collapses below xl: from md the tabs and switches wrapped into a ~170 px sticky bar -->
    <nav class="navbar navbar-expand-xl navbar-dark wg-navbar sticky-top">
      <div class="container-fluid">
        <a class="navbar-brand" href="#">Ikiam Wings Gallery</a>

        <!-- Light/dark button and settings (image cache): always visible, beside the phone menu button
             below xl, at the far right from xl -->
        <div class="d-flex align-items-center gap-2 ms-auto ms-xl-2 order-xl-last nav-end">
          <!-- the gear comes and goes with the tab; the theme button stays put at the end -->
          <SettingsMenu :show-image-cache="hasPhotoTools" />
          <ThemeToggle />
        </div>

        <!-- Mobile Toggler -->
        <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navbarContent"
          aria-controls="navbarContent" aria-expanded="false" aria-label="Menu">
          <span class="navbar-toggler-icon"></span>
        </button>

        <!-- Collapsible Content -->
        <div class="collapse navbar-collapse" id="navbarContent">
          
          <!-- Tabs List -->
          <ul class="navbar-nav mb-2 mb-xl-0">
            <li class="nav-item" v-for="(component, name) in tabs" :key="name">
              <a 
                class="nav-link px-2 small-text text-nowrap" 
                :class="{ active: currentTab === name }"
                :href="BASE + (slugByTab[name] || '')"
                @click.prevent="navigate(name)"
              >
                {{ name }}
              </a>
            </li>
          </ul>
          
          <!-- Pinned curation toggles + Reset (stay reachable while scrolling); only on the photo tabs -->
          <div v-if="hasPhotoTools" class="d-flex flex-wrap flex-xl-nowrap align-items-center gap-2 ms-xl-auto mt-2 mt-xl-0 nav-tools">
            <div class="form-check form-switch mb-0">
              <input class="form-check-input" type="checkbox" role="switch" id="navZoomWings" v-model="zoomWings">
              <label class="form-check-label small text-light text-nowrap" for="navZoomWings">Zoom to wings</label>
            </div>
            <div
              class="form-check form-switch mb-0 nav-cal-switch"
              :class="{ 'is-loading': calibrateColors && lutStatus === 'loading', 'is-unavailable': calibrateUnavailable }"
              :title="calibrateTitle"
            >
              <input
                class="form-check-input"
                type="checkbox"
                role="switch"
                id="navCalibrateColors"
                v-model="calibrateColors"
                :disabled="lutStatus === 'empty'"
                :aria-busy="calibrateColors && lutStatus === 'loading' ? 'true' : undefined"
                :aria-label="calibrateUnavailable ? `Calibrate colors (${lutStatus === 'error' ? 'unavailable, toggle to retry' : 'not available'})` : 'Calibrate colors'"
                aria-describedby="navCalibrateColorsHelp"
              >
              <label class="form-check-label small text-light text-nowrap" for="navCalibrateColors">Calibrate colors</label>
            </div>
            <span id="navCalibrateColorsHelp" class="visually-hidden">
              {{ calibrateTitle }}
            </span>
            <div class="form-check form-switch mb-0">
              <input class="form-check-input" type="checkbox" role="switch" id="navShowPred" v-model="expandPredictions">
              <label class="form-check-label small text-light text-nowrap" for="navShowPred">All predictions</label>
            </div>
            <button type="button" class="btn btn-sm btn-outline-light nav-icon-btn" aria-label="Reset zoom" title="Reset zoom" @click="resetAll">
              <!-- arrow-counterclockwise (Bootstrap Icons, MIT) -->
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true">
                <path fill-rule="evenodd" d="M8 3a5 5 0 1 1-4.546 2.914.5.5 0 0 0-.908-.417A6 6 0 1 0 8 2z"/>
                <path d="M8 4.466V.534a.25.25 0 0 0-.41-.192L5.23 2.308a.25.25 0 0 0 0 .384l2.36 1.966A.25.25 0 0 0 8 4.466"/>
              </svg>
            </button>
          </div>
          
        </div>
      </div>
    </nav>

    <!-- Main Content -->
    <div class="container-fluid mt-3">
      <GalleryOptionsBar v-if="currentTab !== 'AI Identifier'" :current-tab="currentTab" />

      <div id="main-task" ref="mainTask" tabindex="-1" class="main-task">
        <keep-alive>
          <component :is="tabs[currentTab]" />
        </keep-alive>
      </div>
      <TaxonDrawer />
      <PhotoLightbox />
      <ColorCalibrationDefs />
    </div>

    <footer class="container-fluid small text-body-secondary py-3 mt-4 d-flex flex-wrap justify-content-center align-items-start column-gap-4 row-gap-2">
      <span>GitHub: <a href="https://github.com/rapidspeciation/Shiny_Ikiam_Wings_Gallery/" target="_blank" rel="noopener noreferrer">rapidspeciation/Shiny_Ikiam_Wings_Gallery</a></span>
    </footer>
  </div>
</template>

<style>
/* Global Styles */
.gallery-card {
  height: 100%;
  text-align: center;
  border: 1px solid var(--wg-card-border);
  padding: 10px;
  border-radius: 8px;
  background: var(--wg-card);
  color: var(--bs-body-color);
}
/* alive cards: lift on hover, press on click */
.gallery-card {
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
@media (hover: hover) {
  .gallery-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 16px var(--wg-shadow);
  }
}
.gallery-card:active {
  transform: translateY(0) scale(0.995);
  box-shadow: 0 2px 6px var(--wg-shadow);
}
@media (prefers-reduced-motion: reduce) {
  .gallery-card { transition: none; }
  .gallery-card:hover, .gallery-card:active { transform: none; }
}
/* a shade apart from the page in both themes */
.wg-navbar {
  background: var(--wg-nav);
  box-shadow: inset 0 -1px 0 var(--wg-nav-border);   /* no extra height */
}
.nav-link {
  cursor: pointer;
}
/* Fixed-width visual cue for Calibrate colors loading/unavailable (zero navbar width shift) */
.nav-cal-switch.is-loading .form-check-label,
.nav-cal-switch.is-loading .form-check-input {
  opacity: 0.72;
}
.nav-cal-switch.is-unavailable .form-check-label {
  opacity: 0.65;
  text-decoration: underline dotted rgba(255, 255, 255, 0.55);
  text-underline-offset: 2px;
}
.nav-cal-switch.is-unavailable .form-check-input {
  opacity: 0.6;
}
/* 1200 to 1499 px: tabs, switches and end buttons fit strictly inside viewport on one row */
@media (min-width: 1400px) and (max-width: 1499.98px) {
  .navbar-nav .nav-link.px-2 { padding-left: 0.35rem !important; padding-right: 0.35rem !important; }
  .nav-tools { column-gap: 0.65rem !important; }
  .navbar-brand { margin-right: 0.5rem; }
}
@media (min-width: 1200px) and (max-width: 1399.98px) {
  .navbar-nav .nav-link.px-2 { padding-left: 0.28rem !important; padding-right: 0.28rem !important; }
  .navbar-nav .small-text { font-size: 0.85rem; }
  .nav-tools { column-gap: 0.6rem !important; }
  .nav-tools .form-switch { padding-left: 2.5em; }
  .nav-tools .form-check-label { font-size: 0.8125rem; }
  .navbar-brand { margin-right: 0.4rem; font-size: 1.08rem; }
  .nav-end { gap: 0.35rem !important; }
}
@media (min-width: 1200px) and (max-width: 1279.98px) {
  .navbar-brand { font-size: 0.98rem; margin-right: 0.25rem; }
  .navbar-nav .nav-link.px-2 { padding-left: 0.2rem !important; padding-right: 0.2rem !important; }
  .navbar-nav .small-text { font-size: 0.8rem; }
  .nav-tools { column-gap: 0.45rem !important; }
  .nav-tools .form-check-label { font-size: 0.76rem; }
  .nav-end { gap: 0.25rem !important; }
  .nav-square { width: 2.2rem; height: 2.2rem; }
}
/* narrow phones: brand, theme, settings and menu buttons on one row */
@media (max-width: 399.98px) {
  .navbar-brand { font-size: 1.1rem; margin-right: 0.5rem; }
  .nav-end { gap: 0.35rem !important; }
  .navbar-toggler { padding: 0.25rem 0.5rem; }
}
.skip-link {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 1100;
  padding: 0.5rem 0.9rem;
  border-radius: 0.375rem;
  background: var(--bs-body-bg);
  color: var(--bs-link-color);
  box-shadow: 0 2px 10px var(--wg-shadow);
}
.main-task:focus { outline: none; }
/* below xl the theme and settings buttons sit just left of the menu button */
@media (max-width: 1199.98px) {
  .nav-end { margin-right: 0.5rem; }
}
.nav-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.25rem 0.45rem;
}
/* theme and settings buttons: one square size, hairline edge (as on the Caligo site) */
.nav-square {
  width: 2.4rem;
  height: 2.4rem;
  padding: 0;
  --bs-btn-border-color: rgba(255, 255, 255, 0.45);
}
@media (pointer: coarse) {
  .nav-square { width: 2.75rem; height: 2.75rem; }
}
/* Slightly smaller text for tabs to fit more on screen */
.small-text {
  font-size: 0.95rem;
}
</style>
