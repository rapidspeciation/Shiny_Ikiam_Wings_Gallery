export const DEFAULT_WORKER_URL = 'https://ikiam-db-updater.franz-chandi.workers.dev/'

export async function submitDatabaseUpdate(
  rawPassword,
  { fetchImpl = globalThis.fetch, workerUrl = DEFAULT_WORKER_URL } = {}
) {
  const trimmed = typeof rawPassword === 'string' ? rawPassword.trim() : ''
  if (!trimmed) {
    return {
      ok: false,
      unauthorized: false,
      kind: 'error',
      message: 'Please enter the update password.'
    }
  }

  try {
    const response = await fetchImpl(workerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: rawPassword })
    })

    if (response.ok) {
      return {
        ok: true,
        unauthorized: false,
        kind: 'success',
        message: 'Success! The database is updating in the background. Check back in 3 minutes.'
      }
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        unauthorized: true,
        kind: 'error',
        message: 'Incorrect password'
      }
    }

    let detail = ''
    try {
      const data = await response.json()
      detail = data?.message || data?.error || ''
    } catch {
      // Ignore non-JSON error bodies from the worker or edge proxy.
    }

    return {
      ok: false,
      unauthorized: false,
      kind: 'error',
      message: `Error: ${detail || `Server returned HTTP ${response.status}`}`
    }
  } catch {
    return {
      ok: false,
      unauthorized: false,
      kind: 'error',
      message: 'Network error. Could not reach the update server.'
    }
  }
}
