import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Tab pages: slug -> tab name, as slugByTab in src/App.vue (tests/spa-routes.test.mjs keeps them in step).
export const TAB_PAGES = {
  collection: 'Collection', insectary: 'Insectary', crispr: 'CRISPR',
  search: 'Search CAMID', update: 'Update DB', ai_identifier: 'AI Identifier'
}
const SITE_TITLE = 'Ikiam Wings Gallery'
// Same rule as App.vue: Collection is the home tab and keeps the plain site title.
export const tabTitle = (name) => (name === 'Collection' ? SITE_TITLE : `${name} · ${SITE_TITLE}`)

// Emit 404.html = index.html so GitHub Pages serves the SPA for any deep link, and
// <slug>.html = index.html so the tab links themselves (e.g. /Shiny_Ikiam_Wings_Gallery/ai_identifier)
// answer 200 instead of 404 for link previews and crawlers. Pages serves /x from x.html without a
// redirect, so the address keeps no trailing slash and the relative ./data/ fetches still resolve.
// Assets use absolute base paths, so the app boots from any path and routes from window.location.
function spaFallback() {
  return {
    name: 'spa-404-fallback',
    writeBundle(options) {
      const dir = options.dir || 'dist'
      const idx = resolve(dir, 'index.html')
      if (!existsSync(idx)) return
      const html = readFileSync(idx, 'utf8')
      writeFileSync(resolve(dir, '404.html'), html)
      for (const [slug, name] of Object.entries(TAB_PAGES)) {
        writeFileSync(resolve(dir, `${slug}.html`), html.replace(`<title>${SITE_TITLE}</title>`, `<title>${tabTitle(name)}</title>`))
      }
    }
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue(), spaFallback()],
  // -----------------------------------------------------------------------
  // FORK CONFIGURATION (Use this for testing)
  // -----------------------------------------------------------------------
  base: '/Shiny_Ikiam_Wings_Gallery/',

  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
})
