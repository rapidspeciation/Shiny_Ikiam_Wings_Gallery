import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { copyFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

// Tab pages (the slugs of slugByTab in src/App.vue; tests/spa-routes.test.mjs keeps them in step).
export const TAB_SLUGS = ['collection', 'insectary', 'crispr', 'search', 'update', 'ai_identifier']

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
      for (const name of ['404', ...TAB_SLUGS]) copyFileSync(idx, resolve(dir, `${name}.html`))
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
