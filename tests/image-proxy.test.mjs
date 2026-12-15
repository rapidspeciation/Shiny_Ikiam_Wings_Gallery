import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  getProxiedUrl,
  setProxyMode,
  getProxyState,
  effectiveProxyMode,
  isHeicName,
  driveViewUrl,
  retryUrl,
  isR2Enabled,
  setR2ConfigForTest,
  resetProxyStateForTest,
  extractGoogleDriveFileId,
  nextFallbackUrl,
  notifyTierLoaded,
  checkAllTiers
} from '../src/utils/imageProxy.js'

const DRIVE = 'https://drive.google.com/uc?id=1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0'
const DRIVE_B = 'https://drive.google.com/uc?id=2g1TcvXPHCHZsAQWd7IYl5t5BqcwfzW-1'
const R2_BASE = 'https://wings-media.example.org'

test('HEIC photos always go through wsrv.nl, the only tier that converts them, whatever the mode', () => {
  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
  assert.ok(isHeicName('CAM076567v2.HEIC') && isHeicName('x.heif') && !isHeicName('CAM077741d.JPG') && !isHeicName(''))
  for (const mode of ['auto', 'wsrv', 'lh3', 'thumbnail']) {
    setProxyMode(mode)
    const url = getProxiedUrl(DRIVE, { name: 'CAM076567v2.HEIC' })
    assert.match(url, /^https:\/\/wsrv\.nl\/\?url=https%3A%2F%2Fdrive\.google\.com%2Fuc%3Fid%3D1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0&w=2000/, mode)
  }
  // a JPEG keeps following the chosen mode
  setProxyMode('lh3')
  assert.equal(getProxiedUrl(DRIVE, { name: 'CAM077741d.JPG' }), 'https://lh3.googleusercontent.com/d/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0=w2000')
  setProxyMode('auto')
})

test('Open original for a HEIC the browser cannot show links to the file on Drive', () => {
  assert.equal(driveViewUrl(DRIVE), 'https://drive.google.com/file/d/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0/view')
})

test('a failed HEIC conversion is retried once with a cache-busting parameter', () => {
  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
  const first = getProxiedUrl(DRIVE, { name: 'CAM076567v2.HEIC' })
  const again = retryUrl(first)
  assert.ok(again.startsWith(first + '&retry='))
  assert.match(retryUrl('https://example.org/a.heic'), /^https:\/\/example\.org\/a\.heic\?retry=\d+$/)
})

test('R2 disabled preserves exact legacy behavior and never probes R2', () => {
  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
  assert.equal(isR2Enabled(), false)
  assert.match(getProxiedUrl(DRIVE), /^https:\/\/wsrv\.nl\//)

  const prevImage = globalThis.Image
  const probed = []
  globalThis.Image = class FakeImage {
    set src(v) { probed.push(v) }
  }
  try {
    checkAllTiers('abc123')
    assert.equal(probed.some(u => u.includes('/v1/health.webp')), false)
    assert.equal(probed.length, 3)
  } finally {
    globalThis.Image = prevImage
  }
})

test('R2 Tier-0 URL building, trailing-slash stripping, and extractGoogleDriveFileId recognition', () => {
  setR2ConfigForTest({ base: `${R2_BASE}///`, hasThumbs: false })
  resetProxyStateForTest()
  assert.equal(isR2Enabled(), true)

  const roi = getProxiedUrl(DRIVE, { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(roi, `${R2_BASE}/v1/roi/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp`)
  assert.equal(extractGoogleDriveFileId(roi), '1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0')
  assert.equal(driveViewUrl(roi), 'https://drive.google.com/file/d/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0/view')

  // Optional thumb variant when hasThumbs is enabled and width <= 400
  setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })
  const thumb = getProxiedUrl(DRIVE, { width: 400, name: 'SPEC001d.JPG' })
  assert.equal(thumb, `${R2_BASE}/v1/thumb/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp`)
  assert.equal(extractGoogleDriveFileId(`${thumb}?v=1`), '1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0')

  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
})

test('per-photo R2 404 isolation falls back only that photo without blocking sibling cards', () => {
  setR2ConfigForTest({ base: R2_BASE })
  resetProxyStateForTest()
  const { tierStatus } = getProxyState()

  const r2UrlA = getProxiedUrl(DRIVE, { name: 'SPEC001d.JPG' })
  assert.equal(r2UrlA, `${R2_BASE}/v1/roi/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp`)

  // Photo A 404s on R2 -> falls back to wsrv for Photo A ONLY
  const fbA = nextFallbackUrl(DRIVE, r2UrlA, { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(fbA.isFinal, false)
  assert.match(fbA.url, /^https:\/\/wsrv\.nl\//)
  assert.notEqual(tierStatus.value.r2, 'blocked')

  // Subsequent lookup for Photo A skips R2, while sibling Photo B STILL uses R2!
  assert.match(getProxiedUrl(DRIVE, { name: 'SPEC001d.JPG' }), /^https:\/\/wsrv\.nl\//)
  assert.equal(getProxiedUrl(DRIVE_B, { name: 'SPEC002d.JPG' }), `${R2_BASE}/v1/roi/2g1TcvXPHCHZsAQWd7IYl5t5BqcwfzW-1.webp`)

  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
})

test('R2-first HEIC cascade: R2 -> wsrv -> 1x wsrv retry -> final placeholder (never blocks wsrv)', () => {
  setR2ConfigForTest({ base: R2_BASE })
  resetProxyStateForTest()
  const { tierStatus } = getProxyState()

  // Initial HEIC URL uses R2 when enabled
  const step0 = getProxiedUrl(DRIVE, { width: 2000, name: 'SPEC003v.HEIC' })
  assert.equal(step0, `${R2_BASE}/v1/roi/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp`)

  // R2 404 -> wsrv (NO ?retry= yet)
  const step1 = nextFallbackUrl(DRIVE, step0, { width: 2000, name: 'SPEC003v.HEIC' })
  assert.equal(step1.isFinal, false)
  assert.match(step1.url, /^https:\/\/wsrv\.nl\//)
  assert.doesNotMatch(step1.url, /[?&]retry=/)

  // 1st wsrv failure -> 1x cache-busted wsrv retry
  const step2 = nextFallbackUrl(DRIVE, step1.url, { width: 2000, name: 'SPEC003v.HEIC' })
  assert.equal(step2.isFinal, false)
  assert.match(step2.url, /^https:\/\/wsrv\.nl\/.*[?&]retry=\d+$/)
  assert.notEqual(tierStatus.value.wsrv, 'blocked')

  // 2nd wsrv failure -> final (caller shows HeicPlaceholder)
  const step3 = nextFallbackUrl(DRIVE, step2.url, { width: 2000, name: 'SPEC003v.HEIC' })
  assert.deepEqual(step3, { url: null, isFinal: true })
  assert.notEqual(tierStatus.value.wsrv, 'blocked')

  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
})

test('R2 /v1/health.webp startup probe and mid-session 8-failure circuit breaker', () => {
  setR2ConfigForTest({ base: R2_BASE })
  resetProxyStateForTest()
  const { tierStatus } = getProxyState()

  const prevImage = globalThis.Image
  let healthShouldSucceed = true
  let healthProbes = 0

  globalThis.Image = class MockImage {
    set src(url) {
      if (url.includes('/v1/health.webp')) {
        healthProbes += 1
        if (healthShouldSucceed) this.onload?.()
        else this.onerror?.()
      }
    }
  }

  try {
    // 1. Startup probe marks R2 ok when sentinel succeeds
    checkAllTiers('sample_id')
    assert.equal(healthProbes, 1)
    assert.equal(tierStatus.value.r2, 'ok')

    // 2. notifyTierLoaded resets failures
    for (let i = 0; i < 5; i++) {
      nextFallbackUrl(`https://drive.google.com/uc?id=failA_${i}`, `${R2_BASE}/v1/roi/failA_${i}.webp`)
    }
    notifyTierLoaded(`${R2_BASE}/v1/roi/good_one.webp`)
    assert.equal(healthProbes, 1)

    // 3. 7 failures stay below threshold (no re-probe); 8th failure triggers re-probe
    // Reset debounce window by resetting state cleanly and triggering 8 failures
    resetProxyStateForTest()
    tierStatus.value.r2 = 'ok'
    healthProbes = 0
    healthShouldSucceed = true
    for (let i = 0; i < 7; i++) {
      nextFallbackUrl(`https://drive.google.com/uc?id=unsynced_${i}`, `${R2_BASE}/v1/roi/unsynced_${i}.webp`)
    }
    assert.equal(healthProbes, 0)
    assert.equal(tierStatus.value.r2, 'ok')

    // 8th failure triggers health probe -> sentinel 200 OK -> stays ok (unsynced batch)
    nextFallbackUrl('https://drive.google.com/uc?id=unsynced_7', `${R2_BASE}/v1/roi/unsynced_7.webp`)
    assert.equal(healthProbes, 1)
    assert.equal(tierStatus.value.r2, 'ok')

    // 4. Genuine outage: sentinel fails on 8th consecutive error -> tierStatus.r2 flips to 'blocked'
    resetProxyStateForTest()
    healthProbes = 0
    healthShouldSucceed = false
    for (let i = 0; i < 8; i++) {
      nextFallbackUrl(`https://drive.google.com/uc?id=outage_${i}`, `${R2_BASE}/v1/roi/outage_${i}.webp`)
    }
    assert.equal(healthProbes, 1)
    assert.equal(tierStatus.value.r2, 'blocked')
    // Once blocked, new photos skip R2 immediately
    assert.match(getProxiedUrl(DRIVE_B), /^https:\/\/wsrv\.nl\//)
  } finally {
    globalThis.Image = prevImage
    setR2ConfigForTest({ base: '' })
    resetProxyStateForTest()
  }
})

test('ImageCacheSettings shows Cloudflare R2 option only when isR2Enabled() and normalizes stale r2 mode', () => {
  const src = readFileSync('src/components/ImageCacheSettings.vue', 'utf8')
  assert.match(src, /isR2Enabled\(\)/)
  assert.match(src, /effectiveProxyMode\(\)/)
  assert.match(src, /Cloudflare R2/)
})

test('saved proxyMode=r2 with R2 disabled falls back cleanly to auto across getProxiedUrl and nextFallbackUrl', () => {
  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
  setProxyMode('r2')

  assert.equal(isR2Enabled(), false)
  assert.equal(effectiveProxyMode(), 'auto')

  const first = getProxiedUrl(DRIVE, { width: 2000, name: 'SPEC001d.JPG' })
  assert.match(first, /^https:\/\/wsrv\.nl\//)

  const fb1 = nextFallbackUrl(DRIVE, first, { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(fb1.isFinal, false)
  assert.match(fb1.url, /^https:\/\/lh3\.googleusercontent\.com\//)

  const fb2 = nextFallbackUrl(DRIVE, fb1.url, { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(fb2.isFinal, false)
  assert.match(fb2.url, /^https:\/\/drive\.google\.com\/thumbnail/)

  const fb3 = nextFallbackUrl(DRIVE, fb2.url, { width: 2000, name: 'SPEC001d.JPG' })
  assert.deepEqual(fb3, { url: null, isFinal: true })

  resetProxyStateForTest()
})

test('mixed-case R2 base origin normalizes lowercase and detects browser-lowercased R2 URLs on fallback', () => {
  setR2ConfigForTest({ base: 'https://Wings-Media.Example.COM///' })
  resetProxyStateForTest()

  const built = getProxiedUrl(DRIVE, { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(built, 'https://wings-media.example.com/v1/roi/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp')

  // Simulate browser-lowercased currentSrc failing -> must detect r2 and fall back to wsrv
  const fb = nextFallbackUrl(DRIVE, 'https://wings-media.example.com/v1/roi/1f0SbuWOGBGYrZPVc6HXk4s4ApbveyV-0.webp', { width: 2000, name: 'SPEC001d.JPG' })
  assert.equal(fb.isFinal, false)
  assert.match(fb.url, /^https:\/\/wsrv\.nl\//)

  setR2ConfigForTest({ base: '' })
  resetProxyStateForTest()
})

test('PhotoLightbox wires R2/proxy error fallback and Drive Open original link', () => {
  const src = readFileSync('src/components/PhotoLightbox.vue', 'utf8')
  assert.match(src, /nextFallbackUrl\(p\.originalUrl, failedSrc, \{ name: p\.name \|\| '' \}\)/)
  assert.match(src, /notifyTierLoaded\(e\?\.target\?\.currentSrc \|\| e\?\.target\?\.src\)/)
  assert.match(src, /driveViewUrl\(current\.value\.originalUrl\)/)
  assert.match(src, /<HeicPlaceholder :url="current\.originalUrl" \/>/)
})
