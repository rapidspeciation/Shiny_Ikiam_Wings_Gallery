// Pure geometry, in-memory wing_outlines.json split-metadata derivation, eligibility
// gating, and 2-wing mirroring math for the Dorsal + Ventral split-composite view.

import { driveFileId, unionBox } from './wingBoxes.js'

export const DEFAULT_SEAM_X = 0.486
export const HEIGHT_SCALE_MIN = 0.85
export const HEIGHT_SCALE_MAX = 1.18
export const MIN_HALF_SPAN = 0.05
export const MAX_AUTO_WING_SCALE = 3.5
export const SINGLE_SIDE_SEAM_OFFSET = 0.014
export const VALID_LAYOUTS = Object.freeze(['lr', 'l', 'r', 'u'])

const VALID_LAYOUT_SET = new Set(VALID_LAYOUTS)

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

function roundBox(box) {
  return box.map(round3)
}

function isFiniteInUnit(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1
}

export function normalizeBox(raw) {
  if (!raw) return null
  if (Array.isArray(raw) && raw.length === 4) {
    const [x1, y1, x2, y2] = raw
    if (raw.every(isFiniteInUnit) && x1 < x2 && y1 < y2) {
      return { x1, y1, x2, y2 }
    }
    return null
  }
  if (typeof raw === 'object') {
    const { x1, y1, x2, y2 } = raw
    if ([x1, y1, x2, y2].every(isFiniteInUnit) && x1 < x2 && y1 < y2) {
      return { x1, y1, x2, y2 }
    }
  }
  return null
}

/**
 * Parse an SVG wing outline path in 0..1000 normalized units into `[x1, y1, x2, y2]` in `[0, 1]`.
 * Supports both v2 relative paths (`m X Y l dx dy ... z`) and v1 absolute paths (`M X Y ... Z`).
 */
export function parseOutlinePathBox(path) {
  if (typeof path !== 'string') return null
  const trimmed = path.trim()
  if (!trimmed) return null
  const isRelative = trimmed[0] === 'm'
  const isAbsolute = trimmed[0] === 'M'
  if (!isRelative && !isAbsolute) return null

  const matches = trimmed.match(/-?\d+(?:\.\d+)?/g)
  if (!matches || matches.length < 2) return null
  let x = Number(matches[0])
  let y = Number(matches[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let minX = x
  let maxX = x
  let minY = y
  let maxY = y

  for (let i = 2; i + 1 < matches.length; i += 2) {
    const nx = Number(matches[i])
    const ny = Number(matches[i + 1])
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null
    if (isRelative) {
      x += nx
      y += ny
    } else {
      x = nx
      y = ny
    }
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const x1 = clamp(minX / 1000, 0, 1)
  const y1 = clamp(minY / 1000, 0, 1)
  const x2 = clamp(maxX / 1000, 0, 1)
  const y2 = clamp(maxY / 1000, 0, 1)
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null
}

function unionBoxArrays(boxes) {
  if (!boxes.length) return null
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const box of boxes) {
    if (box[0] < x1) x1 = box[0]
    if (box[1] < y1) y1 = box[1]
    if (box[2] > x2) x2 = box[2]
    if (box[3] > y2) y2 = box[3]
  }
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null
}

/**
 * Derive `{ layout, seam_x?, l_box?, r_box? }` directly in-memory from one `wing_outlines.json` photo entry.
 * Strict seam-containment invariant: never returns a seam_x that cuts inside a selected wing box
 * (neither from negative inter-wing gaps nor from boundary clamps); falls back to `{ layout: 'u' }`.
 */
export function computePhotoSplitMeta(entry) {
  const wings = Array.isArray(entry?.w) ? entry.w : []
  if (!wings.length) return { layout: 'u' }

  const parsed = []
  for (const wing of wings) {
    if (!Array.isArray(wing) || wing.length < 3) continue
    if (wing[0] !== 'fw' && wing[0] !== 'hw') continue
    const box = parseOutlinePathBox(wing[2])
    if (!box) continue
    parsed.push({ kind: wing[0], side: wing[1], box })
  }
  if (!parsed.length) return { layout: 'u' }

  const leftAnat = parsed.filter(w => w.side === 'l').map(w => w.box)
  const rightAnat = parsed.filter(w => w.side === 'r').map(w => w.box)
  const hasUnknown = parsed.some(w => w.side !== 'l' && w.side !== 'r')

  if (leftAnat.length && rightAnat.length) {
    let leftGroup = leftAnat
    let rightGroup = rightAnat
    let leftBox = unionBoxArrays(leftGroup)
    let rightBox = unionBoxArrays(rightGroup)
    if (!leftBox || !rightBox) return { layout: 'u' }
    // Order spatially so l_box is always on the left even for upside-down trays.
    if ((leftBox[0] + leftBox[2]) / 2 > (rightBox[0] + rightBox[2]) / 2) {
      ;[leftBox, rightBox] = [rightBox, leftBox]
      ;[leftGroup, rightGroup] = [rightGroup, leftGroup]
    }
    const gap = rightBox[0] - leftBox[2]
    if (gap < 0) return { layout: 'u' }

    // If one side missed a forewing or hindwing (e.g. 3-wing segmentation), inherit the
    // full specimen's vertical span so cy and height alignment never drift vertically.
    const lh = leftBox[3] - leftBox[1]
    const rh = rightBox[3] - rightBox[1]
    const minY = Math.min(leftBox[1], rightBox[1])
    const maxY = Math.max(leftBox[3], rightBox[3])
    if (leftGroup.length < rightGroup.length && lh < rh * 0.75) {
      leftBox = [leftBox[0], minY, leftBox[2], maxY]
    } else if (rightGroup.length < leftGroup.length && rh < lh * 0.75) {
      rightBox = [rightBox[0], minY, rightBox[2], maxY]
    }

    const roundedL = roundBox(leftBox)
    const roundedR = roundBox(rightBox)
    if (roundedL[2] > roundedR[0]) return { layout: 'u' }

    const seamX = round4(clamp((roundedL[2] + roundedR[0]) / 2, 0.25, 0.75))
    // Strict containment: never allow the clamped seam to cross inside either raw or rounded wing box.
    if (seamX < leftBox[2] || seamX > rightBox[0] || seamX < roundedL[2] || seamX > roundedR[0]) {
      return { layout: 'u' }
    }
    return {
      seam_x: seamX,
      layout: 'lr',
      l_box: roundedL,
      r_box: roundedR,
    }
  }

  if (!hasUnknown && (leftAnat.length || rightAnat.length)) {
    const u = unionBoxArrays(parsed.map(w => w.box))
    if (!u) return { layout: 'u' }
    const width = u[2] - u[0]

    // Close-up single-wing or spanning unsplit photos fall back to side-by-side.
    if (width >= 0.35 || (parsed.length === 1 && width > 0.28)) {
      return { layout: 'u' }
    }

    const roundedU = roundBox(u)
    // Anatomical chirality ('l' = wingtip left / base right; 'r' = base left / wingtip right)
    // aligns thorax-to-seam symmetrically for both left-facing and turned-over 2-wing photos.
    if (leftAnat.length && !rightAnat.length) {
      const seamX = round4(clamp(u[2] + SINGLE_SIDE_SEAM_OFFSET, 0.22, 0.78))
      if (seamX < u[2] || seamX < roundedU[2]) return { layout: 'u' }
      return {
        seam_x: seamX,
        layout: 'l',
        l_box: roundedU,
      }
    }
    if (rightAnat.length && !leftAnat.length) {
      const seamX = round4(clamp(u[0] - SINGLE_SIDE_SEAM_OFFSET, 0.22, 0.78))
      if (seamX > u[0] || seamX > roundedU[0]) return { layout: 'u' }
      return {
        seam_x: seamX,
        layout: 'r',
        r_box: roundedU,
      }
    }
  }

  return { layout: 'u' }
}

const outlineMetaCache = new WeakMap()

function lookupOutlineEntry(photos, key) {
  if (!photos || !key) return undefined
  return photos[key] || photos[key.toUpperCase()] || photos[key.toLowerCase()]
}

function sameOutlineFile(entry, fileId) {
  return !fileId || !entry?.file || entry.file === fileId
}

/**
 * Derive and memoize split metadata directly from the already-loaded `wing_outlines.json` `photos` map.
 * Returns `{ layout, seam_x?, l_box?, r_box? }` or `null` when absent or stale for `fileId`.
 */
export function splitMetaFromOutlines(photos, key, fileId = null) {
  if (!photos || typeof photos !== 'object' || !key) return null
  const entry = lookupOutlineEntry(photos, key)
  if (!entry || !Array.isArray(entry.w) || !sameOutlineFile(entry, fileId)) return null

  let mapCache = outlineMetaCache.get(photos)
  if (!mapCache) {
    mapCache = new Map()
    outlineMetaCache.set(photos, mapCache)
  }
  const cacheKey = `${key}|${fileId || ''}`
  if (mapCache.has(cacheKey)) return mapCache.get(cacheKey)

  const meta = Object.freeze(computePhotoSplitMeta(entry))
  mapCache.set(cacheKey, meta)
  return meta
}

const PRIMARY_DORSAL_RE = /(?:^|[^a-z])d\.[a-z0-9]+$/i
const ANY_DORSAL_RE = /(?:^|[^a-z])d\d*\.[a-z0-9]+$/i
const PRIMARY_VENTRAL_RE = /(?:^|[^a-z])v\.[a-z0-9]+$/i
const ANY_VENTRAL_RE = /(?:^|[^a-z])v\d*\.[a-z0-9]+$/i

/**
 * Pick the primary Dorsal and Ventral photo pair plus any extra photos (`d2`, `v2`, etc.)
 * from a specimen's photo list. Returns `{ dorsal, ventral, extras }` when both sides exist,
 * or `null` when only one side (or neither) exists.
 */
export function selectSplitPair(photos) {
  if (!Array.isArray(photos) || photos.length < 2) return null
  const nameOf = (p) => String(p?.Name || '')
  const dorsal = photos.find(p => PRIMARY_DORSAL_RE.test(nameOf(p)))
    || photos.find(p => ANY_DORSAL_RE.test(nameOf(p)))
    || null
  const ventral = photos.find(p => PRIMARY_VENTRAL_RE.test(nameOf(p)))
    || photos.find(p => ANY_VENTRAL_RE.test(nameOf(p)))
    || null
  if (!dorsal || !ventral || dorsal === ventral) return null
  const extras = photos.filter(p => p !== dorsal && p !== ventral)
  return { dorsal, ventral, extras }
}

function extractExplicitMeta(splitMeta, boxes) {
  if (splitMeta && typeof splitMeta === 'object' && VALID_LAYOUT_SET.has(splitMeta.layout)) {
    return splitMeta
  }
  if (Array.isArray(boxes)) {
    for (const row of boxes) {
      if (row && typeof row === 'object' && VALID_LAYOUT_SET.has(row.layout)) {
        return row
      }
    }
  }
  return null
}

/**
 * Resolve normalized split metadata `{ layout, seam_x, l_box, r_box, explicit }` for one photo side.
 * Pure computation (zero DOM/canvas allocations).
 * Enforces strict seam containment against selected wing boxes; falls back to `layout: 'u'` on violations.
 */
export function resolveSideSplitMeta({ boxes = [], splitMeta = null } = {}) {
  const explicit = extractExplicitMeta(splitMeta, boxes)
  const u = unionBox(boxes, { padding: 0, aspect: null })

  if (explicit) {
    const layout = explicit.layout
    if (layout === 'u') {
      return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
    }
    const lBox = normalizeBox(explicit.l_box)
    const rBox = normalizeBox(explicit.r_box)
    const validSeam = Number.isFinite(explicit.seam_x) && explicit.seam_x >= 0.2 && explicit.seam_x <= 0.8
      ? explicit.seam_x
      : null

    if (layout === 'lr') {
      const seam = validSeam
        ?? (lBox && rBox ? clamp((lBox.x2 + rBox.x1) / 2, 0.25, 0.75) : (u ? (u.x1 + u.x2) / 2 : DEFAULT_SEAM_X))
      if ((lBox && seam < lBox.x2) || (rBox && seam > rBox.x1)) {
        return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
      }
      return {
        layout: 'lr',
        seam_x: seam,
        l_box: lBox || (u && u.x1 < seam ? { x1: u.x1, y1: u.y1, x2: Math.min(u.x2, seam), y2: u.y2 } : null),
        r_box: rBox || (u && u.x2 > seam ? { x1: Math.max(u.x1, seam), y1: u.y1, x2: u.x2, y2: u.y2 } : null),
        explicit: true,
      }
    }

    if (layout === 'l') {
      const box = lBox || u
      const seam = validSeam ?? (box ? clamp(box.x2 + SINGLE_SIDE_SEAM_OFFSET, 0.22, 0.78) : DEFAULT_SEAM_X)
      if (box && seam < box.x2) {
        return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
      }
      return { layout: 'l', seam_x: seam, l_box: box, r_box: null, explicit: true }
    }

    if (layout === 'r') {
      const box = rBox || u
      const seam = validSeam ?? (box ? clamp(box.x1 - SINGLE_SIDE_SEAM_OFFSET, 0.22, 0.78) : DEFAULT_SEAM_X)
      if (box && seam > box.x1) {
        return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
      }
      return { layout: 'r', seam_x: seam, l_box: null, r_box: box, explicit: true }
    }
  }

  // Box-only fallback when explicit outline metadata is absent for a photo.
  if (u) {
    const w = u.x2 - u.x1
    if (u.x2 <= 0.51 && w < 0.22) {
      const seam = u.x2 < 0.44
        ? clamp(u.x2 + SINGLE_SIDE_SEAM_OFFSET, 0.34, 0.62)
        : clamp(Math.max(DEFAULT_SEAM_X, u.x2 + 0.012), 0.34, 0.62)
      if (seam < u.x2) return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: false }
      return { layout: 'l', seam_x: seam, l_box: u, r_box: null, explicit: false }
    }
    if (u.x1 >= 0.49 && w < 0.22) {
      const seam = clamp(Math.min(DEFAULT_SEAM_X, u.x1 - 0.012), 0.34, 0.62)
      if (seam > u.x1) return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: false }
      return { layout: 'r', seam_x: seam, l_box: null, r_box: u, explicit: false }
    }
    if (w >= 0.22) {
      const seam = clamp((u.x1 + u.x2) / 2, 0.25, 0.75)
      if (seam <= u.x1 || seam >= u.x2) return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: false }
      return {
        layout: 'lr',
        seam_x: seam,
        l_box: { x1: u.x1, y1: u.y1, x2: Math.max(u.x1 + 0.02, Math.min(seam, seam - 0.01)), y2: u.y2 },
        r_box: { x1: Math.min(u.x2 - 0.02, Math.max(seam, seam + 0.01)), y1: u.y1, x2: u.x2, y2: u.y2 },
        explicit: false,
      }
    }
    return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: false }
  }

  return {
    layout: 'lr',
    seam_x: DEFAULT_SEAM_X,
    l_box: null,
    r_box: null,
    explicit: false,
  }
}

/**
 * Decide whether a Dorsal + Ventral pair should use the split-composite stage or fall back to side-by-side.
 * Field photos (no Drive file ID and no explicit split metadata) and unsplit/1-wing ('u') photos fall back.
 */
export function canUseSplitComposite(dorsalMeta, ventralMeta, { hasDriveFileD = true, hasDriveFileV = true } = {}) {
  const explicitSplit = Boolean(
    dorsalMeta?.explicit && dorsalMeta.layout !== 'u' && ventralMeta?.explicit && ventralMeta.layout !== 'u'
  )
  if (!hasDriveFileD && !hasDriveFileV && !explicitSplit) return false
  if (dorsalMeta?.layout === 'u' || ventralMeta?.layout === 'u') return false
  return true
}

function keyFromPhotoName(name) {
  if (!name || typeof name !== 'string') return null
  const dot = name.lastIndexOf('.')
  const stem = dot === -1 ? name : name.slice(0, dot)
  return stem.replace(/\s+\((\d+)\)$/, '_$1')
}

/**
 * Unified eligibility check shared by PhotoCard and PhotoLightbox.
 * - Runs the Drive/field-photo guard before ever assuming eligibility.
 * - Defers (`status: 'pending'`) until `outlineStatus` settles ('ready' | 'empty' | 'error').
 * - Falls back (`status: 'ineligible'`) if outlines fail/are empty, either side resolves to `'u'`,
 *   or full-tray mode (`zoomWings: false`) would expose backwards mirrored tray handwriting.
 */
export function evaluateSplitEligibility({
  dorsal = null,
  ventral = null,
  outlinePhotos = null,
  outlineStatus = 'idle',
  dorsalBoxes = [],
  ventralBoxes = [],
  zoomWings = true,
  allowMirroredFullTray = false
} = {}) {
  if (!dorsal || !ventral) {
    return { status: 'ineligible', reason: 'missing_pair', dorsalMeta: null, ventralMeta: null, needsMirror: false }
  }

  const dFileId = driveFileId(dorsal.URL_to_view)
  const vFileId = driveFileId(ventral.URL_to_view)
  const hasDriveFileD = Boolean(dFileId)
  const hasDriveFileV = Boolean(vFileId)

  const dOutline = outlinePhotos ? splitMetaFromOutlines(outlinePhotos, keyFromPhotoName(dorsal.Name), dFileId) : null
  const vOutline = outlinePhotos ? splitMetaFromOutlines(outlinePhotos, keyFromPhotoName(ventral.Name), vFileId) : null

  if (outlineStatus === 'idle' || outlineStatus === 'loading') {
    if (!hasDriveFileD && !hasDriveFileV) {
      return { status: 'ineligible', reason: 'no_drive_file', dorsalMeta: null, ventralMeta: null, needsMirror: false }
    }
    return { status: 'pending', reason: 'outlines_loading', dorsalMeta: null, ventralMeta: null, needsMirror: false }
  }

  if (outlineStatus === 'error' || outlineStatus === 'empty') {
    return { status: 'ineligible', reason: 'outlines_unavailable', dorsalMeta: null, ventralMeta: null, needsMirror: false }
  }

  const dorsalMeta = resolveSideSplitMeta({ boxes: dorsalBoxes, splitMeta: dOutline })
  const ventralMeta = resolveSideSplitMeta({ boxes: ventralBoxes, splitMeta: vOutline })

  if (!canUseSplitComposite(dorsalMeta, ventralMeta, { hasDriveFileD, hasDriveFileV })) {
    return { status: 'ineligible', reason: 'unsplit_or_field', dorsalMeta, ventralMeta, needsMirror: false }
  }

  const needsMirror = dorsalMeta.layout === 'r' || ventralMeta.layout === 'l'
  if (!zoomWings && needsMirror && !allowMirroredFullTray) {
    return { status: 'ineligible', reason: 'mirrored_full_tray', dorsalMeta, ventralMeta, needsMirror: true }
  }

  return { status: 'eligible', reason: null, dorsalMeta, ventralMeta, needsMirror }
}

function resolveHalfConfig(meta, targetHalf) {
  const layout = VALID_LAYOUT_SET.has(meta?.layout) ? meta.layout : 'lr'
  const seamX = Number.isFinite(meta?.seam_x) ? clamp(meta.seam_x, 0.2, 0.8) : DEFAULT_SEAM_X
  const lBox = normalizeBox(meta?.l_box)
  const rBox = normalizeBox(meta?.r_box)

  if (targetHalf === 'left') {
    const mirror = layout === 'r'
    const box = mirror ? (rBox || lBox) : (lBox || rBox)
    const span = box
      ? Math.max(MIN_HALF_SPAN, mirror ? (box.x2 - seamX) : (seamX - box.x1))
      : null
    const traySpan = Math.max(0.15, mirror ? (1 - seamX) : seamX)
    return { layout, seamX, mirror, box, span, traySpan }
  }

  // Right half (Ventral): mirror when wings only sit with left-facing chirality (layout === 'l')
  const mirror = layout === 'l'
  const box = mirror ? (lBox || rBox) : (rBox || lBox)
  const span = box
    ? Math.max(MIN_HALF_SPAN, mirror ? (seamX - box.x1) : (box.x2 - seamX))
    : null
  const traySpan = Math.max(0.15, mirror ? seamX : (1 - seamX))
  return { layout, seamX, mirror, box, span, traySpan }
}

function buildHalfTransform(width, height, tx, ty, mirror) {
  const rWidth = Math.round(width * 100) / 100
  const rHeight = Math.round(height * 100) / 100
  const rTx = Math.round(tx * 100) / 100
  const rTy = Math.round(ty * 100) / 100
  const transform = mirror
    ? `translate(${rTx}px, ${rTy}px) scaleX(-1)`
    : `translate(${rTx}px, ${rTy}px)`
  return {
    width: rWidth,
    height: rHeight,
    tx: rTx,
    ty: rTy,
    mirror,
    style: {
      width: `${rWidth}px`,
      height: `${rHeight}px`,
      transform,
    },
  }
}

/**
 * Compute exact pixel geometry and CSS transforms for the left (Dorsal) and right (Ventral) halves
 * of a seamless vertical split-composite stage.
 * Returns `null` if either side is unsplit (`layout === 'u'`) or dimensions are not ready.
 */
export function computeSplitCompositeLayout({
  containerWidth,
  containerHeight,
  dorsal = {},
  ventral = {},
  zoomWings = true,
  fitX = 0.90,
  fitY = 0.88,
  maxScale = MAX_AUTO_WING_SCALE,
} = {}) {
  if (!Number.isFinite(containerWidth) || !Number.isFinite(containerHeight) || containerWidth <= 0 || containerHeight <= 0) {
    return null
  }
  if (dorsal.meta?.layout === 'u' || ventral.meta?.layout === 'u') {
    return null
  }

  const hw = containerWidth / 2
  const ch = containerHeight

  const wnD = dorsal.naturalWidth > 0 ? dorsal.naturalWidth : (ventral.naturalWidth > 0 ? ventral.naturalWidth : 0)
  const hnD = dorsal.naturalHeight > 0 ? dorsal.naturalHeight : (ventral.naturalHeight > 0 ? ventral.naturalHeight : 0)
  const wnV = ventral.naturalWidth > 0 ? ventral.naturalWidth : wnD
  const hnV = ventral.naturalHeight > 0 ? ventral.naturalHeight : hnD
  if (wnD <= 0 || hnD <= 0 || wnV <= 0 || hnV <= 0) return null

  const aspectD = hnD / wnD
  const aspectV = hnV / wnV

  const leftCfg = resolveHalfConfig(dorsal.meta, 'left')
  const rightCfg = resolveHalfConfig(ventral.meta, 'right')

  const maxTraySpan = Math.max(leftCfg.traySpan, rightCfg.traySpan)
  const fullScaleP = Math.min(hw / maxTraySpan, ch / aspectD, ch / aspectV)
  if (!Number.isFinite(fullScaleP) || fullScaleP <= 0) return null

  const hasBothBoxes = Boolean(leftCfg.box && rightCfg.box)
  const hasAnyBox = Boolean(leftCfg.box || rightCfg.box)

  if (!zoomWings || !hasAnyBox) {
    const wD = fullScaleP
    const hD = wD * aspectD
    const wV = fullScaleP
    const hV = wV * aspectV

    const txD = leftCfg.mirror ? hw + leftCfg.seamX * wD : hw - leftCfg.seamX * wD
    const tyD = ch / 2 - 0.5 * hD
    const txV = rightCfg.mirror ? rightCfg.seamX * wV : -rightCfg.seamX * wV
    const tyV = ch / 2 - 0.5 * hV

    return {
      left: { ...buildHalfTransform(wD, hD, txD, tyD, leftCfg.mirror), seamX: leftCfg.seamX, box: leftCfg.box },
      right: { ...buildHalfTransform(wV, hV, txV, tyV, rightCfg.mirror), seamX: rightCfg.seamX, box: rightCfg.box },
      scale: wD,
      heightScaleRatio: 1,
      zoomed: false,
    }
  }

  // Use available box on one side as geometry proxy if the partner lacks a box.
  const bD = leftCfg.box
  const bV = rightCfg.box
  const bhD = bD ? Math.max(MIN_HALF_SPAN, bD.y2 - bD.y1) : Math.max(MIN_HALF_SPAN, bV.y2 - bV.y1)
  const bhV = bV ? Math.max(MIN_HALF_SPAN, bV.y2 - bV.y1) : bhD
  const bhDPhys = bhD * aspectD
  const bhVPhys = bhV * aspectV

  const rawRatio = hasBothBoxes ? (bhDPhys / bhVPhys) : 1
  const heightScaleRatio = clamp(rawRatio, HEIGHT_SCALE_MIN, HEIGHT_SCALE_MAX)

  const spanD = leftCfg.span ?? rightCfg.span
  const spanV = rightCfg.span ?? leftCfg.span
  const halfSpan = Math.max(spanD, spanV * heightScaleRatio)

  const pBySpan = (hw * fitX) / halfSpan
  const pByHeightD = (ch * fitY) / bhDPhys
  const pByHeightV = (ch * fitY) / (bhVPhys * heightScaleRatio)

  const capScale = Number.isFinite(maxScale) && maxScale > 1
    ? Math.min(maxScale, MAX_AUTO_WING_SCALE)
    : MAX_AUTO_WING_SCALE
  const pCap = fullScaleP * capScale

  const P = Math.min(pBySpan, pByHeightD, pByHeightV, pCap)
  if (!Number.isFinite(P) || P <= 0) return null

  const wD = P
  const hD = wD * aspectD
  const wV = P * heightScaleRatio
  const hV = wV * aspectV

  const cyD = bD ? (bD.y1 + bD.y2) / 2 : 0.5
  const cyV = bV ? (bV.y1 + bV.y2) / 2 : cyD

  const txD = leftCfg.mirror ? hw + leftCfg.seamX * wD : hw - leftCfg.seamX * wD
  const tyD = ch / 2 - cyD * hD
  const txV = rightCfg.mirror ? rightCfg.seamX * wV : -rightCfg.seamX * wV
  const tyV = ch / 2 - cyV * hV

  return {
    left: { ...buildHalfTransform(wD, hD, txD, tyD, leftCfg.mirror), seamX: leftCfg.seamX, box: bD },
    right: { ...buildHalfTransform(wV, hV, txV, tyV, rightCfg.mirror), seamX: rightCfg.seamX, box: bV },
    scale: P,
    heightScaleRatio,
    zoomed: true,
  }
}

/**
 * How far the split view can be zoomed out and moved, from the layout it opens with (scale 1).
 * `width`/`height`: the stage.
 *   { left, right }              the photos' outer edges, in stage pixels at scale 1;
 *   { top, bottom }              the area they cover above and below, at least the stage;
 *   reach                        the longer half, from the seam to its photo's outer edge;
 *   minScale                     the scale at which all of it fits with the seam in the middle (1 when it already fits).
 */
export function splitPanArea(layout, width, height) {
  if (!layout?.left || !layout?.right || !(width > 0) || !(height > 0)) return null
  const { left, right } = layout
  const half = width / 2
  // Each photo's outer edge, measured from the seam (a mirrored photo extends to the left of its tx)
  const reachLeft = half - (left.mirror ? left.tx - left.width : left.tx)
  const reachRight = right.mirror ? right.tx : right.tx + right.width
  const reach = Math.max(half, reachLeft, reachRight)
  const top = Math.min(0, left.ty, right.ty)
  const bottom = Math.max(height, left.ty + left.height, right.ty + right.height)
  return {
    left: half - reachLeft,
    right: half + reachRight,
    top,
    bottom,
    reach,
    minScale: Math.min(1, half / reach, height / (bottom - top)),
  }
}

/**
 * Keep the photos over the stage: the nearest allowed pan for Panzoom's `scale(s) translate(x, y)` about the
 * stage's centre. Zoomed out to where everything fits, the seam is in the middle.
 */
export function clampSplitPan(area, width, height, { scale, x, y }) {
  if (!area) return { x, y }
  // The two pans that put an edge of the area on the edge of the stage
  const edges = (from, to, size) => [(size + size / scale) / 2 - to, (size - size / scale) / 2 - from]
  const across = edges(area.left, area.right, width)
  const down = edges(area.top, area.bottom, height)
  const most = Math.max(0, area.reach - width / scale / 2)
  return {
    x: clamp(x, Math.max(-most, Math.min(0, ...across)), Math.min(most, Math.max(0, ...across))),
    y: down[0] < down[1] ? clamp(y, ...down) : (height - area.top - area.bottom) / 2,
  }
}
