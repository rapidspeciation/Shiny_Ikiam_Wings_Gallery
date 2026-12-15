// Theme choice: follows the device until the visitor picks Light or Dark with the navbar's
// sun/moon button (ThemeToggle.vue) or the Settings menu (SettingsMenu.vue); the pick is
// remembered per browser. index.html applies the choice before the first paint and reads
// data-wg-theme-mode on <html>, so that attribute is the one source of truth.
import { ref } from 'vue'

const STORAGE_KEY = 'wgTheme'
export const THEME_MODES = ['system', 'light', 'dark']

const root = typeof document !== 'undefined' ? document.documentElement : null
const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

function readSystemTheme() {
  return mq && mq.matches ? 'dark' : 'light'
}

const systemTheme = ref(readSystemTheme())
const initial = root?.getAttribute('data-wg-theme-mode')
const mode = ref(THEME_MODES.includes(initial) ? initial : 'system')
// the theme on screen (light or dark), whatever the mode
const readTheme = () => (root?.getAttribute('data-bs-theme') === 'dark' ? 'dark' : 'light')
const theme = ref(root ? readTheme() : systemTheme.value)

function applyDomTheme(nextMode) {
  const effective = nextMode === 'system' ? readSystemTheme() : nextMode
  systemTheme.value = readSystemTheme()
  theme.value = effective
  if (!root) return
  root.setAttribute('data-wg-theme-mode', nextMode)
  root.setAttribute('data-bs-theme', effective)
  root.style.colorScheme = effective
}

if (root && typeof MutationObserver === 'function') {
  new MutationObserver(() => { theme.value = readTheme() })
    .observe(root, { attributes: true, attributeFilter: ['data-bs-theme'] })
}

const onSystemChange = () => {
  systemTheme.value = readSystemTheme()
  if (mode.value === 'system') applyDomTheme('system')
}
if (mq) {
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onSystemChange)
  else if (typeof mq.addListener === 'function') mq.addListener(onSystemChange)
}

export function setTheme(next) {
  if (!THEME_MODES.includes(next)) return
  mode.value = next
  try {
    if (next === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, next)
  } catch { /* storage blocked: the choice holds until the page is closed */ }
  applyDomTheme(next)
}

// the sun/moon button: switch to the other theme and remember it
export function toggleTheme() {
  setTheme(theme.value === 'dark' ? 'light' : 'dark')
}

export function useTheme() {
  return { themeMode: mode, theme, systemTheme, setTheme, toggleTheme }
}
