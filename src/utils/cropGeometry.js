// Pure geometry for CropImg: which part of a photo to show in a frame so a box (normalised
// [x1, y1, x2, y2], e.g. the detected wings) fits with a clear margin, and where the photo
// then sits in the frame (to draw the numbered wing outlines on top of it).
// Two ways to render the same view: object-view-box where the browser has it (Chromium),
// else an enlarged <img> placed inside the clipped frame ("boxed", Firefox and Safari).

// the box fills at most 78% of the frame, so about 14% of margin on each side
export const CROP_MARGIN = 0.78
// zoom only when it shows the wings at least 1.4 times larger than the whole photo does;
// a close-up (the wings already fill the photo) stays whole
export const MIN_GAIN = 1.4

export function fitScale(fit, W, H, CW, CH) {
  return fit === 'cover' ? Math.max(CW / W, CH / H) : Math.min(CW / W, CH / H)
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// The part of the photo to show (natural px, frame-shaped) or null: show the photo whole.
export function cropView(box, nat, frame, fit = 'contain') {
  const W = nat?.w, H = nat?.h, CW = frame?.w, CH = frame?.h
  if (!Array.isArray(box) || box.length !== 4 || !W || !H || !CW || !CH) return null
  const bw = Math.max(1, (box[2] - box[0]) * W), bh = Math.max(1, (box[3] - box[1]) * H)
  const k = Math.max(bw / CW, bh / CH) / CROP_MARGIN        // photo px per frame px
  if (k >= Math.min(W / CW, H / CH)) return null             // the padded box does not fit inside the photo
  if (1 / k < MIN_GAIN * fitScale(fit, W, H, CW, CH)) return null   // close-up: cropping barely enlarges it
  const vw = CW * k, vh = CH * k
  return {
    x: clamp(((box[0] + box[2]) / 2) * W - vw / 2, 0, W - vw),
    y: clamp(((box[1] + box[3]) / 2) * H - vh / 2, 0, H - vh),
    vw, vh, k,
  }
}

const pct = (v, of) => `${((v / of) * 100).toFixed(3)}%`
const px = (v) => `${Number(v.toFixed(2))}px`

// Everything CropImg needs: the <img> class and style, whether zooming to the box does
// anything (`zoomable`), and the rendered photo rectangle in frame px (`rect`), the same
// in both rendering modes.
export function cropLayout({ box = null, nat, frame, fit = 'contain', zoomed = true, hasViewBox = false }) {
  const W = nat?.w || 0, H = nat?.h || 0, CW = frame?.w || 0, CH = frame?.h || 0
  const view = cropView(box, nat, frame, fit)
  const v = zoomed ? view : null
  if (v) {
    const rect = { left: -v.x / v.k, top: -v.y / v.k, width: W / v.k, height: H / v.k }
    if (hasViewBox) {
      return { view: v, zoomable: true, rect, imgClass: 'fit-cover',
        imgStyle: { objectViewBox: `inset(${pct(v.y, H)} ${pct(W - v.x - v.vw, W)} ${pct(H - v.y - v.vh, H)} ${pct(v.x, W)})` } }
    }
    return { view: v, zoomable: true, rect, imgClass: 'boxed',
      imgStyle: { width: px(rect.width), height: px(rect.height), left: px(rect.left), top: px(rect.top), maxWidth: 'none' } }
  }
  let rect = null
  if (W && H && CW && CH) {
    const s = fitScale(fit, W, H, CW, CH)
    rect = { left: (CW - W * s) / 2, top: (CH - H * s) / 2, width: W * s, height: H * s }
  }
  return { view: null, zoomable: !!view, rect, imgClass: `fit-${fit === 'cover' ? 'cover' : 'contain'}`, imgStyle: null }
}

// A box drawn on the photo, in frame px (may run past the frame; the frame clips it).
export function boxInFrame(box, rect) {
  if (!rect || !Array.isArray(box)) return null
  return { left: rect.left + box[0] * rect.width, top: rect.top + box[1] * rect.height,
    width: (box[2] - box[0]) * rect.width, height: (box[3] - box[1]) * rect.height }
}
