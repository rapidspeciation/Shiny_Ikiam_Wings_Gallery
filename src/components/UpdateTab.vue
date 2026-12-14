<script setup>
import { ref } from 'vue'
import { DEFAULT_WORKER_URL, submitDatabaseUpdate } from '../utils/updateDatabase.js'

const password = ref('')
const status = ref('')
const statusKind = ref('info')
const loading = ref(false)

const workerUrl = DEFAULT_WORKER_URL

const triggerUpdate = async () => {
  if (loading.value) return
  if (!password.value.trim()) {
    status.value = 'Please enter the update password.'
    statusKind.value = 'error'
    return
  }

  loading.value = true
  status.value = 'Contacting server...'
  statusKind.value = 'info'

  try {
    const result = await submitDatabaseUpdate(password.value, { workerUrl })
    status.value = result.message
    statusKind.value = result.kind
    if (result.ok || result.unauthorized) {
      password.value = ''
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="container mt-5" style="max-width: 600px;">
    <div class="card shadow">
      <div class="card-header bg-dark text-white fw-bold">Update Database</div>
      <div class="card-body text-center">
        <div class="alert alert-info small text-start">
          <strong>Database Update:</strong>
          <ul class="mb-0 ps-3 mt-1">
            <li>This will fetch new data from Google Sheets.</li>
            <li>The process takes about 2 minutes.</li>
            <li>The website will refresh automatically when done.</li>
          </ul>
        </div>

        <form @submit.prevent="triggerUpdate">
          <input
            type="password"
            v-model="password"
            class="form-control mb-3"
            placeholder="Enter update password"
            autocomplete="current-password"
            :disabled="loading"
          >
          <button
            type="submit"
            class="btn btn-success btn-lg w-100"
            :disabled="loading || !password.trim()"
          >
            <span v-if="loading" class="spinner-border spinner-border-sm me-2"></span>
            {{ loading ? 'Starting Update...' : 'Start Update' }}
          </button>
        </form>

        <p
          v-if="status"
          class="mt-3 fw-bold"
          :class="{
            'text-success': statusKind === 'success',
            'text-danger': statusKind === 'error',
            'text-muted': statusKind === 'info'
          }"
          role="status"
          aria-live="polite"
        >
          {{ status }}
        </p>
      </div>
    </div>
  </div>
</template>
