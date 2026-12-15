<script setup>
// Settings button in the top navbar (gear): explicit Theme choice (Follow system /
// Light / Dark, synced with the navbar sun/moon button), plus image cache and photo
// shortcuts on the photo tabs. Reachable from the sticky navbar at any scroll depth.
import { computed } from 'vue'
import { useTheme } from '../composables/useTheme.js'
import ImageCacheSettings from './ImageCacheSettings.vue'

defineProps({ showImageCache: { type: Boolean, default: false } })

const { themeMode, systemTheme, setTheme } = useTheme()
const systemThemeLabel = computed(() => (systemTheme.value === 'dark' ? 'Dark' : 'Light'))
const themeOptions = [
  { value: 'system', label: 'Follow system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]
</script>

<template>
  <div class="dropdown">
    <button type="button" class="btn btn-outline-light nav-icon-btn nav-square" data-bs-toggle="dropdown" data-bs-auto-close="outside"
      aria-expanded="false" aria-label="Settings" title="Settings">
      <!-- gear-fill (Bootstrap Icons, MIT) -->
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 0 1-2.105-.872zM8 10.93a2.929 2.929 0 1 1 0-5.86 2.929 2.929 0 0 1 0 5.858z"/>
      </svg>
    </button>
    <div class="dropdown-menu dropdown-menu-end p-3 settings-menu">
      <fieldset class="theme-setting mb-0">
        <legend class="fs-6 fw-bold mb-1">Theme</legend>
        <div v-for="opt in themeOptions" :key="opt.value" class="form-check mb-0">
          <input
            class="form-check-input"
            type="radio"
            name="themeMode"
            :id="'theme-' + opt.value"
            :value="opt.value"
            :checked="themeMode === opt.value"
            @change="setTheme(opt.value)"
          >
          <label class="form-check-label" :for="'theme-' + opt.value">
            {{ opt.label }}<span v-if="opt.value === 'system'" class="text-body-secondary small"> ({{ systemThemeLabel }})</span>
          </label>
        </div>
      </fieldset>
      <template v-if="showImageCache">
        <hr class="my-3">
        <ImageCacheSettings />
        <!-- mouse and keyboard shortcuts (not on phones) -->
        <div class="d-none d-md-block small">
          <hr class="my-3">
          <div class="fw-bold mb-1">Photo shortcuts</div>
          <ul class="list-unstyled mb-0">
            <li>Click a photo: open it large</li>
            <li>Shift + scroll: zoom all photos</li>
            <li>Ctrl + scroll: zoom one photo</li>
            <li>Drag: move a zoomed photo</li>
          </ul>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.settings-menu { min-width: 15.5rem; }
@media (pointer: coarse) { .theme-setting .form-check { display: flex; } }
</style>
