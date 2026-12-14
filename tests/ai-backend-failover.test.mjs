// Primary + automatic failover backend behavior in src/utils/aiPredict.js,
// workflow env wiring, and warm-up status handling in AIIdTab.vue.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { parse, compileScript } from '@vue/compiler-sfc'

const PRIMARY = 'https://primary.example/api/public/ai-id'
const FALLBACK = 'https://fallback.example'
const CAL = {
  species_slot1_frozen: { a: 0.88064, b: 0.979115, c: 0.944051 },
  genus_slot1_frozen: { a: 1.167092, b: 1.144634, c: 2.180142 },
}
const LEAVES = [['Mechanitis messenoides messenoides', 1]]

const photo = (id = 'p1', name = 'wing.jpg') => ({
  id, name, blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
})
const okPred = (filename = 'wing.jpg') => new Response(JSON.stringify({
  mock: false,
  results: [{ filename, leaves: LEAVES, beta_calibration: CAL, wing_box: null, boxes: [] }],
}), { status: 200, headers: { 'content-type': 'application/json' } })

const TAXON_MAP = readFileSync('public/data/taxon_name_map.json', 'utf8')
const isMapUrl = (u) => u.endsWith('/data/taxon_name_map.json')

async function loadAiPredict({ primary = PRIMARY, fallback = FALLBACK } = {}) {
  if (!primary) delete process.env.VITE_AIID_API
  else process.env.VITE_AIID_API = primary
  if (!fallback) delete process.env.VITE_AIID_FALLBACK_API
  else process.env.VITE_AIID_FALLBACK_API = fallback

  const server = await createServer({
    configFile: 'vite.config.js',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  const mod = await server.ssrLoadModule('/src/utils/aiPredict.js')
  return {
    mod,
    async close() {
      delete process.env.VITE_AIID_API
      delete process.env.VITE_AIID_FALLBACK_API
      await server.close()
    },
  }
}

test('primary succeeds without touching fallback', async () => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict()
  const calls = []
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
    calls.push({ url: u, hasSignal: opts?.signal instanceof AbortSignal })
    if (u === `${PRIMARY}/predict_raw`) return okPred('primary.jpg')
    throw new Error(`unexpected fetch: ${u}`)
  }
  try {
    assert.equal(mod.HAS_BACKEND, true)
    const raw = await mod.predictOne(photo('p1', 'wing.jpg'))
    assert.equal(raw.filename, 'primary.jpg')
    assert.equal(raw.mock, false)
    assert.deepEqual(calls.map((c) => c.url), [`${PRIMARY}/predict_raw`])
    assert.equal(calls[0].hasSignal, true, 'primary predict uses a timeout AbortSignal')
  } finally {
    globalThis.fetch = realFetch
    await close()
  }
})

test('primary 503/502/504/500/429 and network errors fail over immediately without a 3 s sleep', async () => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict()
  const cases = [
    ['503 BUSY', () => new Response(JSON.stringify({ error: 'Server busy' }), { status: 503, headers: { 'retry-after': '5' } })],
    ['502 Bad Gateway', () => new Response('', { status: 502 })],
    ['504 Gateway Timeout', () => new Response('', { status: 504 })],
    ['500 Internal Error', () => new Response('', { status: 500 })],
    ['429 Rate Limit', () => new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429 })],
    ['network error', () => { throw new TypeError('Failed to fetch') }],
  ]
  try {
    for (const [label, primaryHandler] of cases) {
      mod.resetBackendState()
      const calls = []
      globalThis.fetch = async (url) => {
        const u = String(url)
        if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
        calls.push(u)
        if (u === `${PRIMARY}/predict_raw`) return primaryHandler()
        if (u === `${FALLBACK}/predict_raw`) return okPred('fallback.jpg')
        return new Response('', { status: 404 })
      }
      const t0 = Date.now()
      const raw = await mod.predictOne(photo())
      const elapsed = Date.now() - t0
      assert.equal(raw.filename, 'fallback.jpg', label)
      assert.deepEqual(calls, [`${PRIMARY}/predict_raw`, `${FALLBACK}/predict_raw`], label)
      assert.ok(elapsed < 1000, `${label}: failover must not sleep 3 s (took ${elapsed} ms)`)
    }
  } finally {
    globalThis.fetch = realFetch
    await close()
  }
})

const flushMicrotasks = async (n = 25) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

test('hung primary times out at PRIMARY_TIMEOUT_MS and fails over immediately; fallback keeps wake-retry loop', async (t) => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict()
  const calls = []
  let fallbackAttempts = 0
  let onPrimaryStart, onFallbackFirst
  const primaryStarted = new Promise((r) => { onPrimaryStart = r })
  const fallbackFirst = new Promise((r) => { onFallbackFirst = r })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
    calls.push(u)
    if (u === `${PRIMARY}/predict_raw`) {
      onPrimaryStart()
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
      })
    }
    if (u === `${FALLBACK}/predict_raw`) {
      fallbackAttempts++
      if (fallbackAttempts === 1) {
        onFallbackFirst()
        return new Response('', { status: 503 })
      }
      return okPred('woke-fallback.jpg')
    }
    return new Response('', { status: 404 })
  }
  try {
    const promise = mod.predictOne(photo())
    await primaryStarted
    assert.deepEqual(calls, [`${PRIMARY}/predict_raw`])
    // Advance past primary timeout -> aborts primary and calls fallback attempt 0 immediately
    t.mock.timers.tick(mod.PRIMARY_TIMEOUT_MS)
    await fallbackFirst
    await flushMicrotasks()
    assert.deepEqual(calls, [`${PRIMARY}/predict_raw`, `${FALLBACK}/predict_raw`])
    // Fallback returned 503 (waking) -> advance 3000 ms wake retry delay
    t.mock.timers.tick(3000)
    const raw = await promise
    assert.equal(raw.filename, 'woke-fallback.jpg')
    assert.equal(fallbackAttempts, 2)
  } finally {
    t.mock.timers.reset()
    globalThis.fetch = realFetch
    await close()
  }
})

test('client errors (400/413/415/422) never fail over, never retry, and surface nested or flat messages', async () => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict()
  try {
    for (const [status, body, expected] of [
      [400, JSON.stringify({ error: { code: 'INVALID_IMAGE', message: 'Could not decode image file' } }), 'Could not decode image file'],
      [400, JSON.stringify({ error: { code: 'INVALID_IMAGE', message: 'Image load failed' } }), 'Image load failed'],
      [413, JSON.stringify({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Image too large' } }), 'Image too large'],
      [415, JSON.stringify({ detail: 'Unsupported image format' }), 'Unsupported image format'],
      [422, JSON.stringify({ error: 'Unprocessable image' }), 'Unprocessable image'],
      [400, '', 'Backend 400'],
    ]) {
      mod.resetBackendState()
      const calls = []
      globalThis.fetch = async (url) => {
        const u = String(url)
        if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
        calls.push(u)
        if (u === `${PRIMARY}/predict_raw`) return new Response(body, { status })
        if (u === `${FALLBACK}/predict_raw`) return okPred('should-not-hit.jpg')
        return new Response('', { status: 404 })
      }
      await assert.rejects(() => mod.predictOne(photo()), (err) => {
        assert.equal(err.message, expected)
        return true
      }, `status ${status}`)
      assert.deepEqual(calls, [`${PRIMARY}/predict_raw`], `status ${status}: fallback must not be called`)
    }
    // Verify 400 did NOT put primary into cooldown
    const calls2 = []
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
      calls2.push(u)
      if (u === `${PRIMARY}/predict_raw`) return okPred('still-primary.jpg')
      return new Response('', { status: 404 })
    }
    const ok = await mod.predictOne(photo())
    assert.equal(ok.filename, 'still-primary.jpg')
    assert.deepEqual(calls2, [`${PRIMARY}/predict_raw`])
  } finally {
    globalThis.fetch = realFetch
    await close()
  }
})

test('primary cooldown skips down primary during a batch and recovers after cooldown expires', async () => {
  const realFetch = globalThis.fetch
  const realNow = Date.now
  const { mod, close } = await loadAiPredict()
  let now = 1_000_000
  Date.now = () => now
  let primaryHealthy = false
  const calls = []
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
    calls.push(u)
    if (u === `${PRIMARY}/predict_raw`) {
      return primaryHealthy ? okPred('primary-recovered.jpg') : new Response('', { status: 503 })
    }
    if (u === `${FALLBACK}/predict_raw`) return okPred('fallback.jpg')
    return new Response('', { status: 404 })
  }
  try {
    // Photo 1: hits primary (503) -> fails over to fallback -> enters cooldown
    const r1 = await mod.predictOne(photo('p1'))
    assert.equal(r1.filename, 'fallback.jpg')
    assert.deepEqual(calls, [`${PRIMARY}/predict_raw`, `${FALLBACK}/predict_raw`])

    // Photos 2 & 3 during cooldown (5 s later): skip primary completely
    now += 5_000
    calls.length = 0
    const results = []
    await mod.predictStream([photo('p2'), photo('p3')], {
      concurrency: 2,
      onResult: (r) => results.push(r.filename),
    })
    assert.deepEqual(results, ['fallback.jpg', 'fallback.jpg'])
    assert.deepEqual(calls, [`${FALLBACK}/predict_raw`, `${FALLBACK}/predict_raw`])

    // Cooldown expires (advance past PRIMARY_COOLDOWN_MS) and primary is healthy again
    primaryHealthy = true
    now += mod.PRIMARY_COOLDOWN_MS
    calls.length = 0
    const r4 = await mod.predictOne(photo('p4'))
    assert.equal(r4.filename, 'primary-recovered.jpg')
    assert.deepEqual(calls, [`${PRIMARY}/predict_raw`])
  } finally {
    Date.now = realNow
    globalThis.fetch = realFetch
    await close()
  }
})

test('single-backend config preserves exact existing retry behavior without failover', async (t) => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict({ primary: PRIMARY, fallback: '' })
  const calls = []
  let attempts = 0
  let onFirstAttempt
  const firstAttempt = new Promise((r) => { onFirstAttempt = r })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
    calls.push({ url: u, hasSignal: !!opts?.signal })
    attempts++
    if (attempts === 1) {
      onFirstAttempt()
      return new Response('', { status: 503 })
    }
    return okPred('single-ok.jpg')
  }
  try {
    const p = mod.predictOne(photo())
    await firstAttempt
    await flushMicrotasks()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].hasSignal, false, 'single backend does not apply primary 15 s cutoff')
    t.mock.timers.tick(3000)
    const raw = await p
    assert.equal(raw.filename, 'single-ok.jpg')
    assert.deepEqual(calls.map((c) => c.url), [`${PRIMARY}/predict_raw`, `${PRIMARY}/predict_raw`])
  } finally {
    t.mock.timers.reset()
    globalThis.fetch = realFetch
    await close()
  }
})

test('getStatus, wakeBackend and getMetadata fail over cleanly and track in-flight jobs', async () => {
  const realFetch = globalThis.fetch
  const realNow = Date.now
  const { mod, close } = await loadAiPredict()
  let now = 2_000_000
  Date.now = () => now
  let primaryUp = true
  let releaseFallbackPredict
  const calls = []
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (isMapUrl(u)) return new Response(TAXON_MAP, { status: 200 })
    calls.push(u)
    if (u.startsWith(`${PRIMARY}/status`)) {
      return primaryUp
        ? new Response(JSON.stringify({ mode: 'real', stage: 'ready', ready: true, source: 'primary' }), { status: 200 })
        : new Response('', { status: 503 })
    }
    if (u.startsWith(`${FALLBACK}/status`)) {
      return new Response(JSON.stringify({ mode: 'real', stage: 'ready', ready: true, source: 'fallback' }), { status: 200 })
    }
    if (u === `${PRIMARY}/metadata`) {
      return primaryUp
        ? new Response(JSON.stringify({ beta_calibration: CAL, source: 'primary' }), { status: 200 })
        : new Response('', { status: 503 })
    }
    if (u === `${FALLBACK}/metadata`) {
      return new Response(JSON.stringify({ beta_calibration: CAL, source: 'fallback' }), { status: 200 })
    }
    if (u === `${PRIMARY}/predict_raw`) return new Response('', { status: 503 })
    if (u === `${FALLBACK}/predict_raw`) {
      await new Promise((r) => { releaseFallbackPredict = r })
      return okPred('from-fallback.jpg')
    }
    return new Response('', { status: 404 })
  }
  try {
    // 1. Healthy primary: wakeBackend() + getStatus() dedupe to 1 primary call, fallback untouched
    mod.wakeBackend()
    const s1 = await mod.getStatus()
    assert.equal(s1.source, 'primary')
    assert.deepEqual(calls, [`${PRIMARY}/status`])

    // 2. getMetadata hits primary only when healthy
    calls.length = 0
    const m1 = await mod.getMetadata()
    assert.equal(m1.source, 'primary')
    assert.deepEqual(calls, [`${PRIMARY}/metadata`])

    // 3. Primary fails -> getStatus fails over immediately to fallback and enters cooldown
    primaryUp = false
    calls.length = 0
    const s2 = await mod.getStatus()
    assert.equal(s2.source, 'fallback')
    assert.deepEqual(calls, [`${PRIMARY}/status`, `${FALLBACK}/status`])

    // 4. Subsequent poll during cooldown goes straight to fallback
    calls.length = 0
    const s3 = await mod.getStatus()
    assert.equal(s3.source, 'fallback')
    assert.deepEqual(calls, [`${FALLBACK}/status`])

    // 5. getMetadata during primary cooldown goes straight to fallback
    mod.resetMetadataCache()
    calls.length = 0
    const m2 = await mod.getMetadata()
    assert.equal(m2.source, 'fallback')
    assert.deepEqual(calls, [`${FALLBACK}/metadata`])

    // 6. getMetadata when primary is NOT in cooldown tries primary -> fallback
    mod.resetBackendState()
    calls.length = 0
    const m3 = await mod.getMetadata()
    assert.equal(m3.source, 'fallback')
    assert.deepEqual(calls, [`${PRIMARY}/metadata`, `${FALLBACK}/metadata`])

    // 7. In-flight job pinned to fallback continues polling fallback even after cooldown expires
    mod.resetBackendState()
    calls.length = 0
    const predPromise = mod.predictOne(photo('p1'), 0, { jobId: 'job-42' })
    for (let i = 0; i < 6; i++) await Promise.resolve()
    primaryUp = true
    now += mod.PRIMARY_COOLDOWN_MS + 1000
    calls.length = 0
    const jobStatus = await mod.getStatus('job-42')
    assert.equal(jobStatus.source, 'fallback')
    assert.deepEqual(calls, [`${FALLBACK}/status?job=job-42`])
    releaseFallbackPredict()
    await predPromise

    // 8. wakeBackend() keeps cooldown on tab return; wakeBackend(true) clears cooldown on manual retry
    mod.resetBackendState()
    primaryUp = false
    await mod.getStatus() // puts primary into cooldown
    primaryUp = true
    calls.length = 0
    mod.wakeBackend()
    const stillFallback = await mod.getStatus()
    assert.equal(stillFallback.source, 'fallback')
    assert.deepEqual(calls, [`${FALLBACK}/status`])

    calls.length = 0
    mod.wakeBackend(true)
    const recovered = await mod.getStatus()
    assert.equal(recovered.source, 'primary')
    assert.deepEqual(calls, [`${PRIMARY}/status`])
  } finally {
    Date.now = realNow
    globalThis.fetch = realFetch
    await close()
  }
})

test('hung primary /status times out at 5 s and fails over to fallback', async (t) => {
  const realFetch = globalThis.fetch
  const { mod, close } = await loadAiPredict()
  let onPrimaryStart
  const primaryStarted = new Promise((r) => { onPrimaryStart = r })
  const calls = []
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  globalThis.fetch = async (url, opts) => {
    const u = String(url)
    calls.push(u)
    if (u === `${PRIMARY}/status`) {
      onPrimaryStart()
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
      })
    }
    if (u === `${FALLBACK}/status`) {
      return new Response(JSON.stringify({ mode: 'real', stage: 'ready', ready: true, source: 'fallback' }), { status: 200 })
    }
    return new Response('', { status: 404 })
  }
  try {
    const p = mod.getStatus()
    await primaryStarted
    assert.deepEqual(calls, [`${PRIMARY}/status`])
    t.mock.timers.tick(5000)
    const s = await p
    assert.equal(s.source, 'fallback')
    assert.deepEqual(calls, [`${PRIMARY}/status`, `${FALLBACK}/status`])
  } finally {
    t.mock.timers.reset()
    globalThis.fetch = realFetch
    await close()
  }
})

test('deploy workflow wires primary + fallback and space_health keeps HF Space warm', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8')
  assert.match(deploy, /VITE_AIID_API:\s*https:\/\/ithomiini-ikiam\.com\/api\/public\/ai-id\b/)
  assert.match(deploy, /VITE_AIID_FALLBACK_API:\s*https:\/\/fr4nzzch-butterfly-id\.hf\.space\b/)
  const health = readFileSync('.github/workflows/space_health.yml', 'utf8')
  assert.match(health, /SPACE_URL:\s*https:\/\/fr4nzzch-butterfly-id\.hf\.space\b/)
})

test('AIIdTab compiles cleanly, handles busy status, and avoids false waking flash', () => {
  const src = readFileSync('src/components/AIIdTab.vue', 'utf8')
  const { descriptor, errors } = parse(src)
  assert.equal(errors.length, 0)
  compileScript(descriptor, { id: 'ai-identifier-failover' })
  assert.match(src, /useSpaceWarmup/)
  const warmup = readFileSync('src/composables/useSpaceWarmup.js', 'utf8')
  assert.match(warmup, /const statusChecked = ref\(false\)/)
  assert.match(warmup, /if \(!statusChecked\) return null/)
  assert.match(warmup, /if \(!s\.ready && s\.stage !== 'busy'\)/)
  assert.match(warmup, /wakeBackendFn\(true\)/)
  assert.doesNotMatch(src + warmup, /The free server sleeps when idle/)
  assert.doesNotMatch(src + warmup, /claudeclaw/i)
})
