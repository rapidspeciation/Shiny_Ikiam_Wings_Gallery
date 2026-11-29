// The build writes one <slug>.html per tab (vite.config.js) so GitHub Pages answers 200 on tab links,
// with the tab in its <title>. The pages there must match the tabs the app routes (slugByTab in src/App.vue).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('vite TAB_PAGES match slugByTab in App.vue', () => {
  const block = read('src/App.vue').match(/const slugByTab = \{([\s\S]*?)\n\}/)
  assert.ok(block, 'slugByTab block found in App.vue')
  const app = Object.fromEntries([...block[1].matchAll(/'([^']+)':\s*'([a-z_]+)'/g)].map((m) => [m[2], m[1]]))
  const cfg = read('vite.config.js').match(/export const TAB_PAGES = \{([\s\S]*?)\n\}/)
  assert.ok(cfg, 'TAB_PAGES found in vite.config.js')
  const pages = Object.fromEntries([...cfg[1].matchAll(/([a-z_]+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]))
  assert.deepEqual(pages, app)
})

test('datasets load from the site root, not relative to a tab address', () => {
  assert.match(read('src/composables/useDataset.js'), /import\.meta\.env\.BASE_URL/)
})
