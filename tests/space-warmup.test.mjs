import test from 'node:test'
import assert from 'node:assert/strict'
import { ref, nextTick } from 'vue'
import { createServer } from 'vite'

async function loadWarmup() {
  const vite = await createServer({
    configFile: 'vite.config.js',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  return { vite, mod: await vite.ssrLoadModule('/src/composables/useSpaceWarmup.js') }
}

test('buildDownNotice enforces wake and load grace cutoffs and skips busy status', async () => {
  const { vite, mod } = await loadWarmup()
  try {
    const { buildDownNotice, WAKE_GRACE_MS, LOAD_GRACE_MS } = mod
    assert.equal(buildDownNotice(null, WAKE_GRACE_MS), null)
    const wakeDown = buildDownNotice(null, WAKE_GRACE_MS + 1)
    assert.equal(wakeDown.kind, 'down')
    assert.equal(wakeDown.retryable, true)
    assert.equal(wakeDown.title, 'Identifier is unavailable')

    assert.equal(buildDownNotice({ ready: false, stage: 'degraded' }, LOAD_GRACE_MS), null)
    const degDown = buildDownNotice({ ready: false, stage: 'degraded' }, LOAD_GRACE_MS + 1)
    assert.equal(degDown.kind, 'down')
    assert.equal(degDown.title, 'The model failed to load')

    // busy primary/fallback is working, not down
    assert.equal(buildDownNotice({ ready: false, stage: 'busy' }, LOAD_GRACE_MS + 60000), null)

    const loadDown = buildDownNotice({ ready: false, stage: 'loading' }, LOAD_GRACE_MS + 1)
    assert.equal(loadDown.kind, 'down')
    assert.equal(loadDown.title, 'Identifier is unavailable')
  } finally {
    await vite.close()
  }
})

test('buildWarmNotice suppresses false waking flash before first status check and handles all stages', async () => {
  const { vite, mod } = await loadWarmup()
  try {
    const { buildWarmNotice } = mod
    // Before first /status answer arrives, show nothing (prevents flashing "Warming up" on warm primary)
    assert.equal(buildWarmNotice({ status: null, statusChecked: false, elapsed: 0 }), null)

    const waking = buildWarmNotice({ status: null, statusChecked: true, elapsed: 5000 })
    assert.equal(waking.kind, 'waking')
    assert.equal(waking.title, 'Warming up the server')

    const degraded = buildWarmNotice({ status: { ready: false, stage: 'degraded' }, statusChecked: true, elapsed: 5000 })
    assert.equal(degraded.kind, 'loading')
    assert.match(degraded.detail, /retrying/)

    const loading = buildWarmNotice({ status: { ready: false, stage: 'loading' }, statusChecked: true, elapsed: 5000 })
    assert.equal(loading.kind, 'loading')
    assert.equal(loading.title, 'Warming up the model')

    const ready = buildWarmNotice({ status: { ready: true, stage: 'ready' }, statusChecked: true, elapsed: 200 })
    assert.equal(ready.kind, 'ready')
    assert.equal(ready.title, 'Server ready')
    assert.equal(ready.progress, 1)
  } finally {
    await vite.close()
  }
})

test('buildRunningNotice formats demo mode, waking, loading, busy, queue depth, and substage copy', async () => {
  const { vite, mod } = await loadWarmup()
  try {
    const { buildRunningNotice } = mod
    const demo = buildRunningNotice({ hasBackend: false, status: null, statusChecked: false, elapsed: 0, batchDone: 1, batchTotal: 3 })
    assert.equal(demo.kind, 'analyzing')
    assert.equal(demo.title, 'Analyzing (photo 2 of 3)')
    assert.equal(demo.detail, 'Running the offline demo model.')

    const preCheck = buildRunningNotice({ hasBackend: true, status: null, statusChecked: false, elapsed: 0, batchDone: 0, batchTotal: 1 })
    assert.equal(preCheck.kind, 'analyzing')
    assert.equal(preCheck.title, 'Analyzing')

    const waking = buildRunningNotice({ hasBackend: true, status: null, statusChecked: true, elapsed: 2000, batchDone: 0, batchTotal: 1 })
    assert.equal(waking.kind, 'waking')

    const loading = buildRunningNotice({ hasBackend: true, status: { ready: false, stage: 'loading' }, statusChecked: true, elapsed: 2000, batchDone: 0, batchTotal: 1 })
    assert.equal(loading.kind, 'loading')

    // busy stage is treated as analyzing (not loading)
    const busy = buildRunningNotice({ hasBackend: true, status: { ready: false, stage: 'busy', job: 'yolo' }, statusChecked: true, elapsed: 2000, batchDone: 0, batchTotal: 1 })
    assert.equal(busy.kind, 'analyzing')
    assert.equal(busy.detail, 'On the server, detecting the wings.')

    const queued = buildRunningNotice({ hasBackend: true, status: { ready: true, queue: { waiting: 2 } }, statusChecked: true, elapsed: 2000, batchDone: 0, batchTotal: 1 })
    assert.equal(queued.kind, 'queued')
    assert.equal(queued.detail, '2 requests ahead of you')

    const features = buildRunningNotice({ hasBackend: true, status: { ready: true, job: 'features' }, statusChecked: true, elapsed: 2000, batchDone: 0, batchTotal: 2 })
    assert.equal(features.kind, 'analyzing')
    assert.equal(features.detail, 'On the server, extracting wing features.')
  } finally {
    await vite.close()
  }
})

test('useSpaceWarmup polls status, auto-hides ready confirmation, and resets grace window on retryWarm', async () => {
  const { vite, mod } = await loadWarmup()
  try {
    const running = ref(false)
    const batchTotal = ref(0)
    const batchDone = ref(0)
    let clock = 1000
    let statusResponse = null
    const wakeCalls = []

    const warmup = mod.useSpaceWarmup({
      running,
      batchTotal,
      batchDone,
      hasBackend: true,
      getStatusFn: async () => statusResponse,
      wakeBackendFn: (force = false) => wakeCalls.push(force),
      pollIntervalMs: 100000,
      readyHideMs: 20,
      now: () => clock
    })

    warmup.wakeAndWarm()
    assert.deepEqual(wakeCalls, [false])
    // Before first poll resolves: no waking flash
    assert.equal(warmup.progress.value, null)

    // Let initial poll resolve with null -> waking banner appears
    await Promise.resolve()
    await nextTick()
    assert.equal(warmup.progress.value?.kind, 'waking')

    // Advance past WAKE_GRACE_MS -> down notice appears
    clock += mod.WAKE_GRACE_MS + 500
    await warmup.pollStatus()
    assert.equal(warmup.progress.value?.kind, 'down')

    // retryWarm resets clock window and forces backend wake
    statusResponse = { ready: true, stage: 'ready' }
    warmup.retryWarm()
    assert.deepEqual(wakeCalls, [false, true])
    await Promise.resolve()
    await nextTick()
    assert.equal(warmup.progress.value?.kind, 'ready')

    // Auto-dismisses after readyHideMs
    await new Promise(r => setTimeout(r, 40))
    assert.equal(warmup.warmActive.value, false)
    assert.equal(warmup.progress.value, null)

    warmup.cleanup()
  } finally {
    await vite.close()
  }
})
