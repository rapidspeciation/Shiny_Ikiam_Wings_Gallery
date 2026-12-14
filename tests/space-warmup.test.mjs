import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { ref, nextTick, effectScope } from 'vue'
import { createServer } from 'vite'

let vite
let mod

before(async () => {
  vite = await createServer({
    configFile: 'vite.config.js',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  mod = await vite.ssrLoadModule('/src/composables/useSpaceWarmup.js')
})

after(async () => {
  if (vite) await vite.close()
})

test('buildDownNotice enforces wake and load grace cutoffs and skips busy status', () => {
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
})

test('buildWarmNotice suppresses false waking flash before first status check and handles all stages', () => {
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
})

test('buildRunningNotice formats demo mode, waking, loading, busy, queue depth, and substage copy', () => {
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
})

test('useSpaceWarmup polls status, deterministically auto-hides ready confirmation, and resets grace window on retryWarm', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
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
    pollIntervalMs: 1200,
    readyHideMs: 2600,
    now: () => clock
  })

  try {
    warmup.wakeAndWarm()
    assert.deepEqual(wakeCalls, [false])
    // Before first poll resolves: no waking flash
    assert.equal(warmup.progress.value, null)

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

    // Deterministically advance past readyHideMs -> auto-dismisses
    t.mock.timers.tick(2600)
    await nextTick()
    assert.equal(warmup.warmActive.value, false)
    assert.equal(warmup.progress.value, null)
  } finally {
    warmup.cleanup()
  }
})

test('useSpaceWarmup beginRun cancels ready timer, endWarm preserves active run polling, and pollSeq discards stale responses', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const running = ref(false)
  const batchTotal = ref(2)
  const batchDone = ref(0)
  let pollCalls = 0
  let resolveSlowPoll
  let mode = 'ready'

  const warmup = mod.useSpaceWarmup({
    running,
    batchTotal,
    batchDone,
    hasBackend: true,
    getStatusFn: () => {
      pollCalls++
      if (mode === 'slow') {
        return new Promise((resolve) => { resolveSlowPoll = resolve })
      }
      return Promise.resolve({ ready: true, stage: 'ready', job: 'yolo' })
    },
    wakeBackendFn: () => {},
    pollIntervalMs: 1200,
    readyHideMs: 2600
  })

  try {
    // 1. Start warm-up -> reaches ready -> schedules readyTimer
    warmup.wakeAndWarm()
    await Promise.resolve()
    await nextTick()
    assert.equal(warmup.progress.value?.kind, 'ready')

    // 2. beginRun() takes over and cancels readyTimer; ticking past readyHideMs must keep running notice alive
    running.value = true
    warmup.beginRun()
    assert.equal(warmup.warmActive.value, false)
    t.mock.timers.tick(3000)
    await Promise.resolve()
    await nextTick()
    assert.equal(warmup.progress.value?.kind, 'analyzing')

    // 3. endWarm() while running === true must NOT stop polling
    const pollsBeforeEndWarm = pollCalls
    warmup.endWarm()
    t.mock.timers.tick(1200)
    await Promise.resolve()
    assert.ok(pollCalls > pollsBeforeEndWarm, 'polling continues when endWarm() is called during an active run')

    // 4. pollSeq guard: a slow in-flight poll that resolves AFTER stopPolling() is discarded
    mode = 'slow'
    const pendingPoll = warmup.pollStatus()
    warmup.stopPolling()
    running.value = false
    const tickAfterStop = warmup.pollTick.value
    resolveSlowPoll({ ready: true, stage: 'ready' })
    await pendingPoll
    assert.equal(warmup.statusInfo.value, null)
    assert.equal(warmup.statusChecked.value, false)
    assert.equal(warmup.pollTick.value, tickAfterStop)
  } finally {
    warmup.cleanup()
  }
})

test('useSpaceWarmup auto-cleans timers when enclosing Vue effectScope is disposed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const running = ref(false)
  const batchTotal = ref(0)
  const batchDone = ref(0)
  let polls = 0

  const scope = effectScope()
  const warmup = scope.run(() => mod.useSpaceWarmup({
    running,
    batchTotal,
    batchDone,
    hasBackend: true,
    getStatusFn: async () => { polls++; return { ready: true, stage: 'ready' } },
    wakeBackendFn: () => {},
    pollIntervalMs: 500,
    readyHideMs: 2000
  }))

  warmup.wakeAndWarm()
  await Promise.resolve()
  const countBeforeDispose = polls
  scope.stop()

  t.mock.timers.tick(5000)
  await Promise.resolve()
  assert.equal(polls, countBeforeDispose, 'interval stopped on scope dispose')
})
