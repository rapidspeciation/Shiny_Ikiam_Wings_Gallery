import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import {
  isHeicFile,
  validateImageFile,
  computeDownscaleSize,
  dragHasFiles,
  extractClipboardImageFiles,
  downscaleImageFile,
  useImageUpload,
  HEIC_ERROR_MESSAGE,
  NON_IMAGE_ERROR_MESSAGE,
  DECODE_ERROR_MESSAGE
} from '../src/composables/useImageUpload.js'

test('validateImageFile rejects HEIC/HEIF and non-image files with exact messages', () => {
  assert.equal(isHeicFile({ name: 'IMG_001.HEIC' }), true)
  assert.equal(isHeicFile({ name: 'photo.heif' }), true)
  assert.equal(isHeicFile({ name: 'photo.jpg' }), false)

  assert.deepEqual(validateImageFile({ name: 'wing.jpg', type: 'image/jpeg' }), { valid: true, error: null })
  assert.deepEqual(validateImageFile({ name: 'IMG_1.HEIC', type: 'image/heic' }), { valid: false, error: HEIC_ERROR_MESSAGE })
  assert.deepEqual(validateImageFile({ name: 'notes.pdf', type: 'application/pdf' }), { valid: false, error: NON_IMAGE_ERROR_MESSAGE })
})

test('computeDownscaleSize preserves aspect ratio without upscaling small photos', () => {
  assert.deepEqual(computeDownscaleSize(3200, 1600, 1600), { width: 1600, height: 800 })
  assert.deepEqual(computeDownscaleSize(1200, 2400, 1600), { width: 800, height: 1600 })
  assert.deepEqual(computeDownscaleSize(800, 600, 1600), { width: 800, height: 600 })
  assert.deepEqual(computeDownscaleSize(0, 0, 1600), { width: 0, height: 0 })
})

test('dragHasFiles and extractClipboardImageFiles filter drag/paste payloads cleanly', () => {
  assert.equal(dragHasFiles({ dataTransfer: { types: ['Files'] } }), true)
  assert.equal(dragHasFiles({ dataTransfer: { types: ['text/plain'] } }), false)

  const imgFile = { name: 'clip.png', type: 'image/png' }
  const clipboard = {
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'application/pdf', getAsFile: () => ({ name: 'doc.pdf' }) },
      { kind: 'file', type: 'image/png', getAsFile: () => imgFile }
    ]
  }
  assert.deepEqual(extractClipboardImageFiles(clipboard), [imgFile])
})

test('downscaleImageFile revokes its temporary decoder blob URL in finally even when decode fails', async () => {
  const created = []
  const revoked = []
  await assert.rejects(
    downscaleImageFile({ name: 'corrupt.jpg' }, 1600, 0.85, {
      createObjectURL: (f) => { const u = `blob:decode-${f.name}`; created.push(u); return u },
      revokeObjectURL: (u) => revoked.push(u),
      loadImageFn: async () => { throw new Error('decode') }
    }),
    /decode/
  )
  assert.deepEqual(created, ['blob:decode-corrupt.jpg'])
  assert.deepEqual(revoked, ['blob:decode-corrupt.jpg'])
})

test('useImageUpload validates, downscales, tracks GPS, handles decode failures, and revokes preview URLs', async () => {
  const revoked = []
  const removedIds = []
  let cleared = 0
  let urlSeq = 0

  const upload = useImageUpload({
    onRemove: (id) => removedIds.push(id),
    onClear: () => { cleared++ },
    downscaleFn: async (file) => {
      if (file.corrupt) throw new Error('decode')
      return { size: 123, from: file.name }
    },
    readGpsFn: async (file) => file.gps || null,
    createObjectURL: (file) => `blob:mock-${++urlSeq}-${file.name}`,
    revokeObjectURL: (url) => revoked.push(url)
  })

  await upload.addFiles([
    { name: 'ok.jpg', type: 'image/jpeg', gps: { lat: -1.0, lon: -77.8 } },
    { name: 'bad.HEIC', type: 'image/heic' },
    { name: 'broken.png', type: 'image/png', corrupt: true }
  ])

  assert.equal(upload.preparing.value, false)
  assert.equal(upload.items.value.length, 3)
  assert.equal(upload.validItems.value.length, 1)
  assert.equal(upload.validItems.value[0].name, 'ok.jpg')
  assert.deepEqual(upload.validItems.value[0].gps, { lat: -1.0, lon: -77.8 })
  assert.equal(upload.items.value[1].status, 'invalid')
  assert.equal(upload.items.value[1].error, HEIC_ERROR_MESSAGE)
  assert.equal(upload.items.value[2].status, 'invalid')
  assert.equal(upload.items.value[2].error, DECODE_ERROR_MESSAGE)

  const okId = upload.items.value[0].id
  upload.removeItem(okId)
  assert.deepEqual(removedIds, [okId])
  assert.deepEqual(revoked, ['blob:mock-1-ok.jpg'])
  assert.equal(upload.validItems.value.length, 0)

  upload.clearAll()
  assert.equal(cleared, 1)
  assert.equal(upload.items.value.length, 0)
  assert.deepEqual(revoked, ['blob:mock-1-ok.jpg', 'blob:mock-2-broken.png'])
})

test('clearAll during deferred addFiles revokes the stale preview URL and never resurrects cleared items', async () => {
  const revoked = []
  let resolveSlow
  const upload = useImageUpload({
    downscaleFn: () => new Promise((r) => { resolveSlow = r }),
    readGpsFn: async () => null,
    createObjectURL: (f) => `blob:pending-${f.name}`,
    revokeObjectURL: (u) => revoked.push(u)
  })

  const pending = upload.addFiles([
    { name: 'bad.HEIC', type: 'image/heic' },
    { name: 'slow.jpg', type: 'image/jpeg' }
  ])
  assert.equal(upload.preparing.value, true)
  assert.equal(upload.items.value.length, 1)

  upload.clearAll()
  assert.equal(upload.items.value.length, 0)

  resolveSlow({ size: 50 })
  await pending

  assert.equal(upload.items.value.length, 0, 'cleared batch must not resurrect pending item')
  assert.equal(upload.preparing.value, false)
  assert.deepEqual(revoked, ['blob:pending-slow.jpg'])
})

test('overlapping addFiles keeps preparing true until all batches finish', async () => {
  const resolvers = []
  const upload = useImageUpload({
    downscaleFn: () => new Promise((r) => resolvers.push(r)),
    readGpsFn: async () => null,
    createObjectURL: (f) => `blob:${f.name}`,
    revokeObjectURL: () => {}
  })

  const p1 = upload.addFiles([{ name: 'a.jpg', type: 'image/jpeg' }])
  const p2 = upload.addFiles([{ name: 'b.jpg', type: 'image/jpeg' }])
  assert.equal(upload.preparing.value, true)

  resolvers[0]({ size: 1 })
  await p1
  assert.equal(upload.preparing.value, true, 'still preparing while second batch is in flight')

  resolvers[1]({ size: 2 })
  await p2
  assert.equal(upload.preparing.value, false)
  assert.equal(upload.validItems.value.length, 2)
})

test('attachListeners avoids double-attach, detachListeners resets drag state, and effectScope disposes cleanly', () => {
  const events = new Map()
  const mockWin = {
    addCount: 0,
    removeCount: 0,
    addEventListener(type, fn) {
      this.addCount++
      if (!events.has(type)) events.set(type, new Set())
      events.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      this.removeCount++
      events.get(type)?.delete(fn)
    }
  }
  const revoked = []
  const scope = effectScope()
  const upload = scope.run(() => useImageUpload({
    downscaleFn: async () => ({ size: 1 }),
    readGpsFn: async () => null,
    createObjectURL: (f) => `blob:${f.name}`,
    revokeObjectURL: (u) => revoked.push(u)
  }))

  upload.attachListeners(mockWin)
  upload.attachListeners(mockWin) // idempotent: should not double-attach
  assert.equal(mockWin.addCount, 5)

  // Simulate active drag, then detach (e.g. tab deactivated) -> resets drag state and removes listeners
  const dragEnter = [...events.get('dragenter')][0]
  dragEnter({ dataTransfer: { types: ['Files'] } })
  upload.isOver.value = true
  assert.equal(upload.dragActive.value, true)

  upload.detachListeners(mockWin)
  assert.equal(upload.dragActive.value, false)
  assert.equal(upload.isOver.value, false)
  assert.equal(events.get('paste').size, 0)

  // Re-attach and stop enclosing scope -> onScopeDispose detaches listeners automatically
  upload.attachListeners(mockWin)
  assert.equal(events.get('paste').size, 1)
  scope.stop()
  assert.equal(events.get('paste').size, 0)
})
