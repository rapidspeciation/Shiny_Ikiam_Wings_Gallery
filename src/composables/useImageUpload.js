import { ref, computed, getCurrentScope, onScopeDispose } from 'vue'
import { readGpsFromFile } from '../utils/exifGps.js'

export const HEIC_ERROR_MESSAGE =
  'HEIC isn\'t supported in browsers; set your camera to "Most Compatible" (JPEG).'
export const NON_IMAGE_ERROR_MESSAGE = 'Not an image file.'
export const DECODE_ERROR_MESSAGE = 'Could not read this image.'

export function isHeicFile(file) {
  return /\.hei[cf]$/i.test(file?.name || '')
}

/**
 * Validate whether a dropped/picked File is an accepted browser-decodable image.
 * Returns `{ valid: true }` or `{ valid: false, error: string }`.
 */
export function validateImageFile(file) {
  const isHeic = isHeicFile(file)
  if (!file?.type?.startsWith('image/') || isHeic) {
    return {
      valid: false,
      error: isHeic ? HEIC_ERROR_MESSAGE : NON_IMAGE_ERROR_MESSAGE
    }
  }
  return { valid: true, error: null }
}

/**
 * Compute downscaled dimensions preserving aspect ratio without upscaling.
 */
export function computeDownscaleSize(width, height, maxEdge = 1600) {
  const longest = Math.max(width, height)
  if (!longest || longest <= 0) return { width: 0, height: 0 }
  const scale = Math.min(1, maxEdge / longest)
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale)
  }
}

export function dragHasFiles(event) {
  return Array.from(event?.dataTransfer?.types || []).includes('Files')
}

export function extractClipboardImageFiles(clipboardData) {
  return Array.from(clipboardData?.items || [])
    .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter(Boolean)
}

function loadImageFromUrl(objectUrl) {
  return new Promise((res, rej) => {
    const img = new Image()
    img.onload = () => res(img)
    img.onerror = () => rej(new Error('decode'))
    img.src = objectUrl
  })
}

// Downscale on-device so the free-tier backend isn't fed 8–20 MB phone photos.
// Always revokes its temporary decoder blob URL in `finally`, even if decode fails.
export async function downscaleImageFile(
  file,
  maxEdge = 1600,
  q = 0.85,
  {
    createObjectURL = (f) => URL.createObjectURL(f),
    revokeObjectURL = (u) => URL.revokeObjectURL(u),
    loadImageFn = loadImageFromUrl
  } = {}
) {
  const objectUrl = createObjectURL(file)
  try {
    const img = await loadImageFn(objectUrl)
    const { width: w, height: h } = computeDownscaleSize(img.width, img.height, maxEdge)
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    c.getContext('2d').drawImage(img, 0, 0, w, h)
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', q))
  } finally {
    revokeObjectURL(objectUrl)
  }
}

/**
 * Manages uploaded photo intake (validation, downscaling, local EXIF GPS read,
 * preview object URLs) plus global drag-drop and clipboard paste listeners.
 */
export function useImageUpload({
  onRemove,
  onClear,
  downscaleFn = downscaleImageFile,
  readGpsFn = readGpsFromFile,
  createObjectURL = (file) => URL.createObjectURL(file),
  revokeObjectURL = (url) => URL.revokeObjectURL(url)
} = {}) {
  const items = ref([])              // { id, name, previewUrl, blob, gps?, status, error }
  const preparing = ref(false)
  const isOver = ref(false)
  const dragActive = ref(false)      // full-page drag overlay
  let nextId = 0
  let dragDepth = 0
  let generation = 0                 // bumped by clearAll()/dispose() to discard stale async additions
  let activePreparations = 0
  let attachedTarget = null

  async function addFiles(fileList) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const batchGen = generation
    activePreparations++
    preparing.value = true
    try {
      for (const file of files) {
        if (batchGen !== generation) break
        const id = `img_${++nextId}`
        const check = validateImageFile(file)
        if (!check.valid) {
          items.value.push({
            id,
            name: file?.name || 'image',
            previewUrl: null,
            blob: null,
            status: 'invalid',
            error: check.error
          })
          continue
        }
        const previewUrl = createObjectURL(file)
        try {
          // GPS stays in the browser
          const [blob, gps] = await Promise.all([downscaleFn(file), readGpsFn(file)])
          if (batchGen !== generation) {
            revokeObjectURL(previewUrl)
            break
          }
          items.value.push({
            id,
            name: file.name || `pasted-${nextId}.jpg`,
            previewUrl,
            blob,
            gps,
            status: 'ready',
            error: null
          })
        } catch {
          if (batchGen !== generation) {
            revokeObjectURL(previewUrl)
            break
          }
          items.value.push({
            id,
            name: file.name || 'image',
            previewUrl,
            blob: null,
            status: 'invalid',
            error: DECODE_ERROR_MESSAGE
          })
        }
      }
    } finally {
      activePreparations = Math.max(0, activePreparations - 1)
      preparing.value = activePreparations > 0
    }
  }

  function onPick(e) {
    if (e.target.files?.length) addFiles(e.target.files)
    e.target.value = ''
  }

  function removeItem(id) {
    const i = items.value.findIndex((x) => x.id === id)
    if (i >= 0) {
      if (items.value[i].previewUrl) revokeObjectURL(items.value[i].previewUrl)
      items.value.splice(i, 1)
    }
    onRemove?.(id)
  }

  function revokeAll() {
    items.value.forEach((it) => it.previewUrl && revokeObjectURL(it.previewUrl))
  }

  function clearAll() {
    generation++
    revokeAll()
    items.value = []
    onClear?.()
  }

  const validItems = computed(() => items.value.filter((i) => i.status === 'ready' && i.blob))

  // ---- drop anywhere on the page + paste from clipboard ----
  function onWinDragEnter(e) {
    if (dragHasFiles(e)) {
      dragDepth++
      dragActive.value = true
    }
  }
  function onWinDragOver(e) {
    if (dragHasFiles(e)) e.preventDefault()
  }
  function onWinDragLeave(e) {
    if (dragHasFiles(e)) {
      dragDepth = Math.max(0, dragDepth - 1)
      if (!dragDepth) dragActive.value = false
    }
  }
  function onWinDrop(e) {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault()
      addFiles(e.dataTransfer.files)
    }
    dragDepth = 0
    dragActive.value = false
  }
  function onPaste(e) {
    const files = extractClipboardImageFiles(e.clipboardData)
    if (files.length) {
      e.preventDefault()
      addFiles(files)
    }
  }

  function resetDragState() {
    dragDepth = 0
    dragActive.value = false
    isOver.value = false
  }

  function attachListeners(target = window) {
    if (!target || attachedTarget === target) return
    if (attachedTarget) detachListeners(attachedTarget)
    attachedTarget = target
    target.addEventListener('dragenter', onWinDragEnter)
    target.addEventListener('dragover', onWinDragOver)
    target.addEventListener('dragleave', onWinDragLeave)
    target.addEventListener('drop', onWinDrop)
    target.addEventListener('paste', onPaste)
  }

  function detachListeners(target = attachedTarget) {
    if (!target) {
      resetDragState()
      return
    }
    target.removeEventListener('dragenter', onWinDragEnter)
    target.removeEventListener('dragover', onWinDragOver)
    target.removeEventListener('dragleave', onWinDragLeave)
    target.removeEventListener('drop', onWinDrop)
    target.removeEventListener('paste', onPaste)
    if (attachedTarget === target) attachedTarget = null
    resetDragState()
  }

  function dispose() {
    generation++
    detachListeners()
    revokeAll()
  }

  if (getCurrentScope()) {
    onScopeDispose(dispose)
  }

  return {
    items,
    preparing,
    isOver,
    dragActive,
    validItems,
    addFiles,
    onPick,
    removeItem,
    clearAll,
    revokeAll,
    attachListeners,
    detachListeners,
    dispose
  }
}
