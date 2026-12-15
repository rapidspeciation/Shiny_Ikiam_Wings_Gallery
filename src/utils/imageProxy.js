import { ref } from 'vue'

// --- Persisted state (module-level, no store dependency) ---
const STORAGE_KEY = 'imageProxyMode'

function normalizeR2Base(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  try {
    const u = new URL(trimmed)
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

let r2Base = normalizeR2Base(import.meta.env?.VITE_R2_MEDIA_BASE)
let r2HasThumbs = String(import.meta.env?.VITE_R2_HAS_THUMBS || '').trim() === '1'

const proxyMode = ref((typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY)) || 'auto')
const tierStatus = ref({
  r2: 'unknown',
  wsrv: 'unknown',
  lh3: 'unknown',
  thumbnail: 'unknown'
})

// Per-photo failed-tier set (non-reactive): an unsynced 404 on R2 falls back for
// THIS fileId alone without blocking R2 for sibling cards on the page.
const failedTiersByFileId = new Map()

// Mid-session R2 circuit breaker: distinguishes unsynced 404 batches from a real R2 outage.
const R2_CIRCUIT_THRESHOLD = 8
const R2_PROBE_DEBOUNCE_MS = 30_000
let r2ConsecutiveFailures = 0
let r2LastProbeAt = 0
let r2ProbeInFlight = false

export function isR2Enabled() {
  return Boolean(r2Base)
}

export function setR2ConfigForTest({ base = '', hasThumbs = false } = {}) {
  r2Base = normalizeR2Base(base)
  r2HasThumbs = Boolean(hasThumbs)
}

export function resetProxyStateForTest() {
  proxyMode.value = 'auto'
  tierStatus.value = { r2: 'unknown', wsrv: 'unknown', lh3: 'unknown', thumbnail: 'unknown' }
  failedTiersByFileId.clear()
  r2ConsecutiveFailures = 0
  r2LastProbeAt = 0
  r2ProbeInFlight = false
}

// --- Helpers ---

/**
 * Extract Google Drive file ID from various URL formats.
 * Handles: R2 /v1/(roi|thumb)/<id>.webp, drive.google.com/uc?id=X, drive.google.com/file/d/X,
 * drive.usercontent.google.com, lh3.googleusercontent.com/d/X, drive.google.com/thumbnail,
 * and unwraps wsrv.nl proxy URLs.
 */
export function extractGoogleDriveFileId(url) {
  if (!url) return null

  let target = url

  // Unwrap wsrv.nl proxy: parse the `url` query param
  if (target.includes('wsrv.nl')) {
    try {
      const parsed = new URL(target)
      const inner = parsed.searchParams.get('url')
      if (inner) target = inner
    } catch { /* not a valid URL, continue */ }
  }

  // R2 display/thumb WebP: /v1/roi/FILE_ID.webp or /v1/thumb/FILE_ID.webp
  const r2Match = target.match(/\/v1\/(?:roi|thumb)\/([a-zA-Z0-9_-]+)\.webp(?:$|\?)/)
  if (r2Match) return r2Match[1]

  // drive.google.com/uc?id=FILE_ID
  const ucMatch = target.match(/drive\.google\.com\/uc\?.*id=([a-zA-Z0-9_-]+)/)
  if (ucMatch) return ucMatch[1]

  // drive.google.com/file/d/FILE_ID
  const fileMatch = target.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/)
  if (fileMatch) return fileMatch[1]

  // drive.usercontent.google.com/download?id=FILE_ID
  const ucContentMatch = target.match(/drive\.usercontent\.google\.com\/.*id=([a-zA-Z0-9_-]+)/)
  if (ucContentMatch) return ucContentMatch[1]

  // lh3.googleusercontent.com/d/FILE_ID
  const lh3Match = target.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/)
  if (lh3Match) return lh3Match[1]

  // drive.google.com/thumbnail?id=FILE_ID
  const thumbMatch = target.match(/drive\.google\.com\/thumbnail\?.*id=([a-zA-Z0-9_-]+)/)
  if (thumbMatch) return thumbMatch[1]

  return null
}

// --- Tier URL builders ---

function r2Url(fileId, width) {
  const variant = r2HasThumbs && width <= 400 ? 'thumb' : 'roi'
  return `${r2Base}/v1/${variant}/${fileId}.webp`
}

function r2HealthUrl() {
  return `${r2Base}/v1/health.webp`
}

function wsrvUrl(fileId, width) {
  return `https://wsrv.nl/?url=${encodeURIComponent('https://drive.google.com/uc?id=' + fileId)}&w=${width}&q=85&output=webp`
}

function lh3Url(fileId, width) {
  return `https://lh3.googleusercontent.com/d/${fileId}=w${width}`
}

function thumbnailUrl(fileId, width) {
  return `https://drive.google.com/thumbnail?id=${fileId}&sz=w${width}`
}

function detectTier(url) {
  if (!url) return null
  if ((r2Base && url.toLowerCase().startsWith(`${r2Base.toLowerCase()}/v1/`)) || /\/v1\/(?:(?:roi|thumb)\/[a-zA-Z0-9_-]+|health)\.webp(?:$|\?)/.test(url)) return 'r2'
  if (url.includes('wsrv.nl')) return 'wsrv'
  if (url.includes('lh3.google')) return 'lh3'
  if (url.includes('drive.google.com/thumbnail')) return 'thumbnail'
  return null
}

function markPhotoTierFailed(fileId, tier) {
  if (!fileId || !tier) return
  let set = failedTiersByFileId.get(fileId)
  if (!set) {
    set = new Set()
    failedTiersByFileId.set(fileId, set)
  }
  set.add(tier)
}

function hasPhotoFailed(fileId, tier) {
  return Boolean(fileId && failedTiersByFileId.get(fileId)?.has(tier))
}

// --- Core logic ---

const TIER_BUILDERS = { r2: r2Url, wsrv: wsrvUrl, lh3: lh3Url, thumbnail: thumbnailUrl }

function activeTierOrder() {
  return isR2Enabled() ? ['r2', 'wsrv', 'lh3', 'thumbnail'] : ['wsrv', 'lh3', 'thumbnail']
}

export function effectiveProxyMode() {
  return proxyMode.value === 'r2' && !isR2Enabled() ? 'auto' : proxyMode.value
}

function resolveUrl(originalUrl, width) {
  const fileId = extractGoogleDriveFileId(originalUrl)
  if (!fileId) return originalUrl // not a Drive URL

  const mode = effectiveProxyMode()

  if (mode !== 'auto' && TIER_BUILDERS[mode]) {
    if (mode === 'r2' && hasPhotoFailed(fileId, 'r2')) {
      return wsrvUrl(fileId, width)
    }
    return TIER_BUILDERS[mode](fileId, width)
  }

  // Auto mode: cascade through tiers, skipping globally blocked and per-photo failed tiers
  for (const tier of activeTierOrder()) {
    if (tierStatus.value[tier] !== 'blocked' && !hasPhotoFailed(fileId, tier)) {
      return TIER_BUILDERS[tier](fileId, width)
    }
  }

  // All blocked — fall back to thumbnail as last resort
  return thumbnailUrl(fileId, width)
}

function probeR2Health(bustCache = false) {
  if (!isR2Enabled() || typeof Image === 'undefined') return
  r2ProbeInFlight = true
  r2LastProbeAt = Date.now()
  const img = new Image()
  img.referrerPolicy = 'no-referrer'
  img.onload = () => {
    r2ProbeInFlight = false
    r2ConsecutiveFailures = 0
    tierStatus.value.r2 = 'ok'
  }
  img.onerror = () => {
    r2ProbeInFlight = false
    tierStatus.value.r2 = 'blocked'
  }
  const base = r2HealthUrl()
  img.src = bustCache ? `${base}?t=${Date.now()}` : base
}

/**
 * Probe all active tiers in parallel using a real file ID (and /v1/health.webp for R2).
 * Uses Image objects with no-referrer to test reachability.
 */
export function checkAllTiers(fileId) {
  if (isR2Enabled()) {
    probeR2Health(false)
  }
  if (!fileId || typeof Image === 'undefined') return

  const probes = [
    { tier: 'wsrv', url: wsrvUrl(fileId, 1) },
    { tier: 'lh3', url: lh3Url(fileId, 1) },
    { tier: 'thumbnail', url: thumbnailUrl(fileId, 1) }
  ]

  probes.forEach(({ tier, url }) => {
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    img.onload = () => { tierStatus.value[tier] = 'ok' }
    img.onerror = () => { tierStatus.value[tier] = 'blocked' }
    img.src = url
  })
}

/**
 * Record a successful image load: resets the R2 consecutive-failure circuit breaker.
 */
export function notifyTierLoaded(url) {
  const tier = detectTier(url)
  if (!tier) return
  if (tier === 'r2') {
    r2ConsecutiveFailures = 0
    tierStatus.value.r2 = 'ok'
  } else if (tierStatus.value[tier] === 'unknown') {
    tierStatus.value[tier] = 'ok'
  }
}

/**
 * Detect which tier a URL belongs to and record the failure.
 * For R2: marks failed for THIS fileId only (never immediately blocks R2 globally)
 * and re-probes /v1/health.webp after >= 8 consecutive R2 failures (+30s debounce).
 */
export function notifyTierFailed(url) {
  const tier = detectTier(url)
  if (!tier) return

  const fileId = extractGoogleDriveFileId(url)
  if (tier === 'r2') {
    markPhotoTierFailed(fileId, 'r2')
    r2ConsecutiveFailures += 1
    if (
      isR2Enabled()
      && r2ConsecutiveFailures >= R2_CIRCUIT_THRESHOLD
      && !r2ProbeInFlight
      && (Date.now() - r2LastProbeAt >= R2_PROBE_DEBOUNCE_MS)
    ) {
      probeR2Health(true)
    }
    return
  }

  tierStatus.value[tier] = 'blocked'
}

// --- Public API ---

export function getProxyState() {
  return { mode: proxyMode, tierStatus }
}

export function setProxyMode(mode) {
  proxyMode.value = mode
  try { localStorage.setItem(STORAGE_KEY, mode) } catch { /* storage blocked */ }
}

// HEIC/HEIF files (phone photos, some Insectary and CRISPR uploads): browsers cannot decode them and
// Drive's thumbnail and lh3 tiers return 404 for many of them. When R2 is enabled, pre-encoded WebP
// copies are served first; otherwise they go through wsrv.nl, which converts them to WebP.
export const isHeicName = (name) => /\.hei[cf]$/i.test(String(name || '').trim())

export function getProxiedUrl(url, { width = 2000, name = '' } = {}) {
  if (isHeicName(name)) {
    const fileId = extractGoogleDriveFileId(url)
    if (!fileId) return url
    if (
      isR2Enabled()
      && ['auto', 'r2'].includes(effectiveProxyMode())
      && tierStatus.value.r2 !== 'blocked'
      && !hasPhotoFailed(fileId, 'r2')
    ) {
      return r2Url(fileId, width)
    }
    return wsrvUrl(fileId, width)
  }
  return resolveUrl(url, width)
}

/**
 * Unified error cascade for gallery images (PhotoCard, TaxonDrawer, AIReferencePanel).
 * Returns `{ url, isFinal }`:
 *   - HEIC: R2 -> wsrv -> 1x wsrv retry -> { url: null, isFinal: true } (HeicPlaceholder).
 *   - Non-HEIC: R2 (per-photo 404 isolated) -> wsrv -> lh3 -> thumbnail -> { url: null, isFinal: true }.
 */
export function nextFallbackUrl(originalUrl, failedUrl, { width = 2000, name = '' } = {}) {
  const fileId = extractGoogleDriveFileId(originalUrl) || extractGoogleDriveFileId(failedUrl)
  const failedTier = detectTier(failedUrl)

  if (isHeicName(name)) {
    if (failedTier === 'r2') {
      notifyTierFailed(failedUrl)
      if (fileId) return { url: wsrvUrl(fileId, width), isFinal: false }
      return { url: null, isFinal: true }
    }
    if (failedTier === 'wsrv') {
      // Only wsrv decodes raw HEIC on the fly: a failure is not a sign wsrv is blocked globally.
      if (failedUrl && !/[?&]retry=/.test(failedUrl)) {
        return { url: retryUrl(failedUrl), isFinal: false }
      }
      return { url: null, isFinal: true }
    }
    return { url: null, isFinal: true }
  }

  if (!fileId) return { url: null, isFinal: true }

  if (failedTier === 'r2') {
    notifyTierFailed(failedUrl)
    for (const tier of ['wsrv', 'lh3', 'thumbnail']) {
      if (tierStatus.value[tier] !== 'blocked' && !hasPhotoFailed(fileId, tier)) {
        return { url: TIER_BUILDERS[tier](fileId, width), isFinal: false }
      }
    }
    return { url: null, isFinal: true }
  }

  if (failedTier && ['wsrv', 'lh3', 'thumbnail'].includes(failedTier)) {
    markPhotoTierFailed(fileId, failedTier)
    notifyTierFailed(failedUrl)
    if (effectiveProxyMode() === 'auto') {
      const remaining = failedTier === 'wsrv'
        ? ['lh3', 'thumbnail']
        : failedTier === 'lh3'
          ? ['thumbnail']
          : []
      for (const tier of remaining) {
        if (tierStatus.value[tier] !== 'blocked' && !hasPhotoFailed(fileId, tier)) {
          return { url: TIER_BUILDERS[tier](fileId, width), isFinal: false }
        }
      }
    }
    return { url: null, isFinal: true }
  }

  return { url: null, isFinal: true }
}

// The same image URL with a cache-busting parameter (one retry of a slow first HEIC conversion)
export function retryUrl(url) {
  if (!url) return url
  return `${url}${url.includes('?') ? '&' : '?'}retry=${Date.now()}`
}

// Drive's own page for a file (a HEIC the browser cannot show still opens or downloads there)
export function driveViewUrl(url) {
  const fileId = extractGoogleDriveFileId(url)
  return fileId ? `https://drive.google.com/file/d/${fileId}/view` : url
}

export function getThumbnailUrl(url) {
  const fileId = extractGoogleDriveFileId(url)
  if (!fileId) return url
  return thumbnailUrl(fileId, 400)
}

// Any http(s) image (iNaturalist, GBIF, museum hosts) through wsrv.nl: cached,
// resized and WebP-compressed, which also avoids hosts that block cross-site
// embedding. Returns the original URL when the user chose a non-wsrv mode or
// wsrv has been probed as blocked.
export function webImageUrl(url, width) {
  if (!url || !/^https?:\/\//.test(url) || url.includes('wsrv.nl')) return url
  if (!['auto', 'wsrv'].includes(effectiveProxyMode()) || tierStatus.value.wsrv === 'blocked') return url
  return `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=${width}&q=85&output=webp`
}

// The original URL behind a wsrv.nl URL (or the URL itself).
export function unproxiedUrl(url) {
  if (!url || !url.includes('wsrv.nl')) return url
  try { return new URL(url).searchParams.get('url') || url } catch { return url }
}

// <img @error> helper: retry once without the proxy. Returns false when there
// is nothing left to try, so the caller can hide the image.
export function fallbackToDirect(event) {
  const img = event?.target
  if (!img) return false
  const direct = unproxiedUrl(img.getAttribute('src'))
  if (direct && direct !== img.getAttribute('src')) { img.src = direct; return true }
  return false
}
