import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isHeicFile,
  validateImageFile,
  computeDownscaleSize,
  dragHasFiles,
  extractClipboardImageFiles,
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
