import { defineConfig, loadEnv } from 'vite'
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

export const CF_BEACON_URL = 'https://static.cloudflareinsights.com/beacon.min.js'
const CF_TOKEN_RE = /^[a-f0-9]{16,64}$/i

/**
 * Build the cookie-free Cloudflare Web Analytics <script> tag descriptor for Vite's
 * transformIndexHtml hook. Returns null whenever the token is absent or malformed.
 */
export function buildCloudflareBeaconTag(rawToken, rawSpa = '') {
  const token = String(rawToken || '').trim()
  if (!token || !CF_TOKEN_RE.test(token)) return null

  const cfg = { token }
  if (String(rawSpa || '').trim().toLowerCase() === 'false') {
    cfg.spa = false
  }

  return {
    tag: 'script',
    attrs: {
      defer: true,
      src: CF_BEACON_URL,
      'data-cf-beacon': JSON.stringify(cfg),
    },
    injectTo: 'body',
  }
}

export function cloudflareWebAnalytics({ command, token, spa }) {
  return {
    name: 'cloudflare-web-analytics',
    transformIndexHtml() {
      // Never inject during `vite` dev server
      if (command !== 'build') return []
      const tag = buildCloudflareBeaconTag(token, spa)
      return tag ? [tag] : []
    },
  }
}

// Emit 404.html = index.html so GitHub Pages serves the SPA for any deep link, and
// <slug>.html = index.html with the tab in its title, so the tab links themselves
// (e.g. /Shiny_Ikiam_Wings_Gallery/ai_identifier) answer 200 instead of 404 for link previews and crawlers.
// Pages serves /x from x.html without a redirect. Assets and data load from the base path
// (useDataset.js), so the app boots from any path and routes from window.location.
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
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [
      vue(),
      cloudflareWebAnalytics({
        command,
        token: env.VITE_CF_BEACON_TOKEN,
        spa: env.VITE_CF_BEACON_SPA,
      }),
      spaFallback(),
    ],
    // -----------------------------------------------------------------------
    // FORK CONFIGURATION (Use this for testing)
    // -----------------------------------------------------------------------
    base: '/Shiny_Ikiam_Wings_Gallery/',

    build: {
      outDir: 'dist',
      emptyOutDir: true
    }
  }
})
