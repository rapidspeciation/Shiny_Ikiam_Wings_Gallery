// The build writes one <slug>.html per tab (vite.config.js) so GitHub Pages answers 200 on tab links.
// The list there must match the tab slugs the app routes (slugByTab in src/App.vue).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('vite TAB_SLUGS match the slugs App.vue routes', () => {
  const app = read('src/App.vue')
  const block = app.match(/const slugByTab = \{([\s\S]*?)\n\}/)
  assert.ok(block, 'slugByTab block found in App.vue')
  const appSlugs = [...block[1].matchAll(/:\s*'([a-z_]+)'/g)].map((m) => m[1]).sort()
  const cfg = read('vite.config.js')
  const list = cfg.match(/export const TAB_SLUGS = \[([^\]]*)\]/)
  assert.ok(list, 'TAB_SLUGS found in vite.config.js')
  const cfgSlugs = [...list[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()
  assert.deepEqual(cfgSlugs, appSlugs)
})
