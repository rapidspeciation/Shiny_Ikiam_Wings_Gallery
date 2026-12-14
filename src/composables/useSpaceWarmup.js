import { ref, computed, watch, getCurrentScope, onScopeDispose } from 'vue'
import { getStatus, wakeBackend, HAS_BACKEND } from '../utils/aiPredict.js'

// How long to wait before declaring the server DOWN instead of "still waking". A cold
// fallback wake + model load runs ~1-2 min; past these the frontend stops spinning
// forever and shows an honest, retryable error instead.
export const WAKE_GRACE_MS = 90000      // status unreachable (getStatus === null)
export const LOAD_GRACE_MS = 210000     // reachable but never becomes ready (loading/degraded)
export const POLL_INTERVAL_MS = 1200
export const READY_HIDE_MS = 2600

export const SUBSTAGE = {
  yolo: 'detecting the wings',
  features: 'extracting wing features'
}

/**
 * Shared "is the server actually down?" check for both the warm and running notices.
 * Returns a terminal 'down' notice (red, retryable) once we're past the grace window,
 * or null while it's still plausibly just waking/loading.
 *
 * @param {object|null} s
 * @param {number} elapsed
 */
export function buildDownNotice(s, elapsed) {
  if (s === null && elapsed > WAKE_GRACE_MS) {
    return {
      kind: 'down',
      title: 'Identifier is unavailable',
      retryable: true,
      progress: null,
      detail: 'The server is not responding. It may be down or restarting. Please try again shortly.'
    }
  }
  if (s && s.stage === 'degraded' && elapsed > LOAD_GRACE_MS) {
    return {
      kind: 'down',
      title: 'The model failed to load',
      retryable: true,
      progress: null,
      detail: 'The server is up but the model is not loading. It keeps retrying; please try again in a minute.'
    }
  }
  if (s && !s.ready && s.stage !== 'degraded' && s.stage !== 'busy' && elapsed > LOAD_GRACE_MS) {
    return {
      kind: 'down',
      title: 'Identifier is unavailable',
      retryable: true,
      progress: null,
      detail: 'The model did not become ready in time. Please try again shortly.'
    }
  }
  return null
}

/**
 * Progress notice shown while a batch is actively running.
 */
export function buildRunningNotice({ hasBackend, status: s, statusChecked, elapsed, batchDone, batchTotal }) {
  const total = Math.max(1, batchTotal || 0)
  const done = batchDone || 0
  const counter = total > 1 ? ` (photo ${Math.min(done + 1, total)} of ${total})` : ''
  const frac = done / total
  if (!hasBackend) {
    return { kind: 'analyzing', title: 'Analyzing' + counter, detail: 'Running the offline demo model.', progress: frac }
  }
  const down = buildDownNotice(s, elapsed)
  if (down) return down
  if (s === null) {
    if (!statusChecked) {
      return { kind: 'analyzing', title: 'Analyzing' + counter, detail: 'On the server.', progress: frac }
    }
    return {
      kind: 'waking',
      title: 'Waking up the server',
      detail: 'Waiting for the server to wake up; this can take up to a minute.',
      progress: null
    }
  }
  if (!s.ready && s.stage !== 'busy') {
    return {
      kind: 'loading',
      title: 'Loading the model',
      detail: 'Getting the classifier ready on the server (first run only).',
      progress: null
    }
  }
  const waiting = s.queue?.waiting || 0
  if (waiting > 0) {
    return {
      kind: 'queued',
      title: 'Waiting in queue',
      detail: `${waiting} request${waiting > 1 ? 's' : ''} ahead of you`,
      progress: null
    }
  }
  const sub = SUBSTAGE[s.job] ? `, ${SUBSTAGE[s.job]}` : ''
  return { kind: 'analyzing', title: 'Analyzing' + counter, detail: `On the server${sub}.`, progress: frac }
}

/**
 * Pre-identify warm-up notice shown when the AI Identifier tab opens.
 * Waits for the first /status response before showing a waking banner so a warm
 * primary server goes straight to "Server ready" without flashing "Warming up".
 */
export function buildWarmNotice({ status: s, statusChecked, elapsed }) {
  const down = buildDownNotice(s, elapsed)
  if (down) return down
  if (s === null) {
    if (!statusChecked) return null
    return {
      kind: 'waking',
      title: 'Warming up the server',
      detail: 'Waiting for the server to wake up so identifying is quick.',
      progress: null
    }
  }
  if (s.stage === 'degraded') {
    return {
      kind: 'loading',
      title: 'Warming up the model',
      detail: 'The model is taking longer than usual to load; the server is retrying.',
      progress: null
    }
  }
  if (!s.ready) {
    return {
      kind: 'loading',
      title: 'Warming up the model',
      detail: 'Getting the classifier ready on the server (first run only).',
      progress: null
    }
  }
  return { kind: 'ready', title: 'Server ready', detail: 'Upload a photo and hit Identify.', progress: 1 }
}

/**
 * Manages backend wake-up pings, `/status` polling, grace-window down detection,
 * and the live progress notice for both idle warm-up and active inference batches.
 */
export function useSpaceWarmup({
  running,
  batchTotal,
  batchDone,
  hasBackend = HAS_BACKEND,
  getStatusFn = getStatus,
  wakeBackendFn = wakeBackend,
  pollIntervalMs = POLL_INTERVAL_MS,
  readyHideMs = READY_HIDE_MS,
  now = () => Date.now()
}) {
  const statusInfo = ref(null)
  const statusChecked = ref(false) // true once the active poll window has received its first answer
  const pollTick = ref(0)          // bumps each poll so the time-based "down" cutoff re-evaluates
  const activeJobId = ref('')      // most recent in-flight job, for the substage line
  const warmActive = ref(false)

  let pollTimer = null
  let readyTimer = null
  let pollStartAt = 0              // ms epoch when the current wake/poll window began
  let pollSeq = 0                  // invalidates stale in-flight polls after stopPolling()

  function clearReadyTimer() {
    if (readyTimer) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
  }

  async function pollStatus() {
    const seq = pollSeq
    const info = await getStatusFn(activeJobId.value)
    if (seq !== pollSeq) return
    statusInfo.value = info
    statusChecked.value = true
    pollTick.value++
  }

  function startPolling() {
    if (!hasBackend || pollTimer) return
    pollSeq++
    statusInfo.value = null
    statusChecked.value = false
    pollStartAt = now()
    pollStatus()
    pollTimer = setInterval(pollStatus, pollIntervalMs)
  }

  function stopPolling() {
    pollSeq++
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    statusInfo.value = null
    statusChecked.value = false
    activeJobId.value = ''
    pollStartAt = 0
  }

  // User hit "Try again" on the down notice: restart the wake window and re-ping.
  function retryWarm() {
    pollStartAt = now()
    pollTick.value++
    wakeBackendFn(true)
    pollStatus()
  }

  function startWarm() {
    if (!hasBackend || running.value || warmActive.value) return
    warmActive.value = true
    startPolling()
    // already known-ready (e.g. returning to the tab): show the brief confirmation
    if (statusInfo.value?.ready && !readyTimer) {
      readyTimer = setTimeout(endWarm, readyHideMs)
    }
  }

  function endWarm() {
    warmActive.value = false
    clearReadyTimer()
    if (!running.value) stopPolling()
  }

  function wakeAndWarm() {
    wakeBackendFn()
    startWarm()
  }

  // Called when an inference batch starts: run notice takes over from warm notice.
  function beginRun() {
    warmActive.value = false
    clearReadyTimer()
    startPolling()
  }

  function cleanup() {
    clearReadyTimer()
    stopPolling()
  }

  if (getCurrentScope()) {
    onScopeDispose(cleanup)
  }

  // When the Space reports ready during warm-up, flash the green confirmation then hide.
  watch(() => !!(statusInfo.value && statusInfo.value.ready), (ready) => {
    if (ready && warmActive.value && !running.value && !readyTimer) {
      readyTimer = setTimeout(endWarm, readyHideMs)
    }
  })

  const progress = computed(() => {
    void pollTick.value   // re-evaluate each poll so the elapsed-time "down" cutoff fires
    const elapsed = pollStartAt ? now() - pollStartAt : 0
    if (running.value) {
      return buildRunningNotice({
        hasBackend,
        status: statusInfo.value,
        statusChecked: statusChecked.value,
        elapsed,
        batchDone: batchDone.value,
        batchTotal: batchTotal.value
      })
    }
    if (warmActive.value) {
      return buildWarmNotice({
        status: statusInfo.value,
        statusChecked: statusChecked.value,
        elapsed
      })
    }
    return null
  })

  return {
    statusInfo,
    statusChecked,
    pollTick,
    activeJobId,
    warmActive,
    progress,
    pollStatus,
    startPolling,
    stopPolling,
    startWarm,
    endWarm,
    wakeAndWarm,
    retryWarm,
    beginRun,
    cleanup
  }
}
