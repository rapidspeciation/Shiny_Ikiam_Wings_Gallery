import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, parse } from '@vue/compiler-sfc'
import { DEFAULT_WORKER_URL, submitDatabaseUpdate } from '../src/utils/updateDatabase.js'

test('UpdateTab compiles cleanly and contains no hardcoded password check', () => {
  const src = readFileSync('src/components/UpdateTab.vue', 'utf8')
  const { descriptor, errors } = parse(src)
  assert.equal(errors.length, 0)
  compileScript(descriptor, { id: 'update-tab' })
  assert.doesNotMatch(src, /password\.value\s*===/)
  assert.doesNotMatch(src, /password\s*:\s*['"]/)
  assert.match(src, /submitDatabaseUpdate\(password\.value/)
})

test('submitDatabaseUpdate rejects blank password without calling fetch', async () => {
  let called = false
  const result = await submitDatabaseUpdate('   ', {
    fetchImpl: async () => {
      called = true
      throw new Error('fetch should not be called')
    }
  })
  assert.equal(called, false)
  assert.equal(result.ok, false)
  assert.equal(result.unauthorized, false)
  assert.equal(result.kind, 'error')
})

test('submitDatabaseUpdate sends user-entered password to worker and reports success', async () => {
  let capturedUrl = null
  let capturedInit = null
  const result = await submitDatabaseUpdate('example-secret', {
    fetchImpl: async (url, init) => {
      capturedUrl = url
      capturedInit = init
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
  })
  assert.equal(capturedUrl, DEFAULT_WORKER_URL)
  assert.equal(capturedInit.method, 'POST')
  assert.deepEqual(JSON.parse(capturedInit.body), { password: 'example-secret' })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'success')
})

test('submitDatabaseUpdate handles 401 and 403 as Incorrect password', async () => {
  for (const status of [401, 403]) {
    const result = await submitDatabaseUpdate('wrong-secret', {
      fetchImpl: async () => new Response(JSON.stringify({ message: 'Denied' }), { status })
    })
    assert.equal(result.ok, false)
    assert.equal(result.unauthorized, true)
    assert.equal(result.kind, 'error')
    assert.equal(result.message, 'Incorrect password')
  }
})

test('submitDatabaseUpdate surfaces server JSON errors and handles non-JSON/network errors', async () => {
  const jsonErr = await submitDatabaseUpdate('some-secret', {
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Worker busy' }), { status: 500 })
  })
  assert.equal(jsonErr.ok, false)
  assert.equal(jsonErr.unauthorized, false)
  assert.match(jsonErr.message, /Worker busy/)

  const textErr = await submitDatabaseUpdate('some-secret', {
    fetchImpl: async () => new Response('Bad Gateway', { status: 502 })
  })
  assert.equal(textErr.ok, false)
  assert.match(textErr.message, /502/)

  const netErr = await submitDatabaseUpdate('some-secret', {
    fetchImpl: async () => { throw new TypeError('Failed to fetch') }
  })
  assert.equal(netErr.ok, false)
  assert.match(netErr.message, /Network error/i)
})
