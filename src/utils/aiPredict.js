// AI ID prediction pipeline (client side).
//
// The backend (HF Space) returns RAW per-leaf probabilities (no geographic prior).
// Inference runs ONCE per photo; the geographic prior is a *pure* client-side
// re-rank (rankLeaves) so the user can change country/side after the fact
// without re-running the model. rankLeaves marginalises the weighted
// leaves into the genus/species/subspecies shape PredictionPanel.vue renders.
//
// Set VITE_AIID_API to the HF Space origin to use the real model; otherwise a
// deterministic mock (real Ithomiini taxa) runs so the whole flow is demoable.
import { entryFor, geoWeight, isOffRegion, DEFAULT_EPS } from './geoPrior.js'
import { loadTaxonNames, canonicalLeaves } from './taxonNames.js'
import { normalizeLifeStage } from './lifeStage.js'

const API_BASE = (import.meta.env.VITE_AIID_API || '').replace(/\/$/, '')

// --- mock raw leaves (pre-prior visual probabilities) ---------------------
// Real taxa present in region_checklist so the prior visibly re-ranks.
const MOCK_LEAVES = [
  ['Mechanitis messenoides messenoides', 0.27],
  ['Melinaea menophilus zaneka', 0.17],
  ['Ithomia salapia aquinia', 0.13],      // Peru-only -> Ecuador prior demotes it
  ['Oleria onega janarilla', 0.11],
  ['Heliconius erato favorinus', 0.09],   // Peru-only -> Ecuador prior demotes it
  ['Hypothyris euclea', 0.08],
  ['Napeogenes inachia', 0.06],
  ['Melinaea marsaeus mothone', 0.05],
  ['Mechanitis polymnia', 0.04],
]

function hash(s) {
  let h = 2166136261
  for (let i = 0; i < (s || '').length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0) / 4294967295
}

function mockRawLeaves(filename) {
  const seed = hash(filename || 'demo')
  const off = Math.floor(seed * MOCK_LEAVES.length)
  // rotate order by filename so different photos give different (stable) results
  const rotated = MOCK_LEAVES.map((_, i) => MOCK_LEAVES[(i + off) % MOCK_LEAVES.length])
  const raw = rotated.map(([name], i) => [name, Math.exp(-(i + seed) * 0.55)])
  const s = raw.reduce((a, b) => a + b[1], 0)
  return raw.map(([name, p]) => [name, p / s])
}

// Whether a real backend is configured (vs. the offline demo mock).
export const HAS_BACKEND = !!API_BASE
export const PREDICTION_CACHE_VERSION = 'full-leaves-v6-alias-merges48-20261123'

// The new Space supplies all leaves for exact marginalisation. Older or mock
// responses still have only the preview, which remains usable while it warms.
// The leaf count follows the served head (15,347 butterfly and moth leaves since 29 September 2026),
// so any distribution well beyond the 64-leaf preview is accepted.
const MIN_FULL_LEAVES = 1000
export function predictionLeaves(result) {
  const full = result?.full_leaves
  if (result?.leaf_distribution_complete === true && !result?.mock &&
      Array.isArray(full) && full.length >= MIN_FULL_LEAVES) {
    let total = 0
    const names = new Set()
    for (const entry of full) {
      if (!Array.isArray(entry) || entry.length !== 2 ||
          typeof entry[0] !== 'string' || !entry[0] || names.has(entry[0]) ||
          typeof entry[1] !== 'number' || !Number.isFinite(entry[1]) || entry[1] < 0) {
        return result.leaves || []
      }
      names.add(entry[0])
      total += entry[1]
    }
    if (Math.abs(total - 1) <= 1e-3) return full
  }
  return result?.leaves || []
}

// ---- smooth Beta display calibration ----------------------------------------
// The served head can ship a smooth Beta calibration of its displayed confidence
// (a strictly increasing map for a, b >= 0.05). It turns the top species' and its
// genus' probability, after the location prior, into a calibrated confidence for
// the "Top match" card. The raw shares, their order and the table never change.
export const BETA_DISPLAY_METHOD = 'v3_11_beta_slot1'

export function evalBetaDisplay(p, params) {
  const pc = Math.min(Math.max(p, 1e-6), 1 - 1e-6)
  const z = Math.min(Math.max(params.a * Math.log(pc) - params.b * Math.log(1 - pc) + params.c, -40), 40)
  return 1 / (1 + Math.exp(-z))
}

function parseBetaPair(raw) {
  if (!raw || typeof raw !== 'object') return null
  const a = Number(raw.a), b = Number(raw.b), c = Number(raw.c)
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a < 0.05 || b < 0.05) return null
  return { a, b, c }
}

// { species: {a,b,c}, genus: {a,b,c}, method } or null when absent or invalid.
export function parseBetaDisplayCal(raw) {
  if (!raw || typeof raw !== 'object') return null
  const species = parseBetaPair(raw.species_slot1_frozen ?? raw.species)
  const genus = parseBetaPair(raw.genus_slot1_frozen ?? raw.genus)
  if (!species || !genus) return null
  return { species, genus, method: typeof raw.method === 'string' && raw.method ? raw.method : BETA_DISPLAY_METHOD }
}

const round4 = (x) => Math.round(x * 1e4) / 1e4

// Calibrated confidence of the top species and of its genus, from the probabilities
// after the location prior (before rounding). topSpecies: { name, p } or [name, p];
// geMap: Map genus -> probability. null without a calibration (older Space, demo).
export function computeDisplayConfidence(betaCal, topSpecies, geMap) {
  const cal = parseBetaDisplayCal(betaCal)
  if (!cal || !topSpecies) return null
  const name = Array.isArray(topSpecies) ? topSpecies[0] : topSpecies.name
  const p = Array.isArray(topSpecies) ? topSpecies[1] : topSpecies.p
  if (typeof name !== 'string' || !name || typeof p !== 'number' || !Number.isFinite(p)) return null
  const genusName = name.split(/\s+/)[0]
  const geP = geMap?.get?.(genusName) ?? p
  const genera = {}
  for (const [g, gp] of [...(geMap || new Map()).entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)) {
    genera[g] = round4(evalBetaDisplay(gp, cal.genus))
  }
  return {
    species: round4(evalBetaDisplay(p, cal.species)),
    genus: round4(evalBetaDisplay(geP, cal.genus)),
    genusName,
    genera,
    method: cal.method,
  }
}

// Backend /metadata, fetched once per session (null without a backend). A failed,
// non-OK or slow (5 s) fetch is kept as null for the session, so it never delays
// later photos or crops; resetMetadataCache() clears it.
let metadataMemo = null
export function getMetadata() {
  if (!API_BASE) return Promise.resolve(null)
  if (!metadataMemo) {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined
    metadataMemo = fetch(`${API_BASE}/metadata`, { signal })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
  }
  return metadataMemo
}
export function resetMetadataCache() { metadataMemo = null }

// Short random id so the backend can report THIS request's progress at /status?job=.
export function makeJobId(seed = 'job') {
  return `${seed}-${Math.random().toString(36).slice(2, 8)}`
}

// Poll backend liveness + progress. Returns the parsed /status JSON
//   { mode, stage, ready, queue:{active,waiting,concurrency}, job? }
// or null if the Space is unreachable (asleep / waking) or no backend is set.
export async function getStatus(jobId = '') {
  if (!API_BASE) return null
  try {
    const u = jobId ? `${API_BASE}/status?job=${encodeURIComponent(jobId)}` : `${API_BASE}/status`
    const res = await fetch(u, { cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null   // network error == Space asleep / waking
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A sleeping/booting/rebuilding Space answers with 502/503/504 (or the fetch just
// fails). Those are transient: keep retrying so the request rides through the wake
// instead of erroring out. ~75s of patience covers a normal cold start; past that we
// surface a friendly "try again" rather than spinning indefinitely on a down server.
// The progress notification keeps the user informed meanwhile.
const TRANSIENT = new Set([502, 503, 504, 429])
const WAKE_RETRIES = 25
const WAKE_DELAY_MS = 3000
const isTransientErr = (e) => !!e && (e.transient || /Failed to fetch|NetworkError|Load failed/i.test(String(e.message || e)))

// Fire-and-forget nudge to wake a sleeping Space. Call this when the AI Identifier
// tab opens so the container boots and the model self-warms BEFORE the user uploads,
// hiding most of the cold start. Any request wakes the Space; /status is the cheapest.
export function wakeBackend() {
  if (API_BASE) getStatus().catch(() => {})
}

// Fetch RAW leaves for ONE prepared image item. Returns
//   { id, filename, leaves: [[taxon, prob], ...], wing_box, boxes, life_stage, mock }
// life_stage = { flag, notAdult } or null (see lifeStage.js)
// opts.box   = [x1,y1,x2,y2] normalised -> embed exactly that wing mask (lazy switch)
// opts.yolo  = 'off' -> use the whole image (no wing crop)
// opts.jobId = id sent as a (CORS-simple) form field so /status can track this request
//
// Leaves come back under canonical names (taxonNames.js): an old-name head (G1000)
// and a corrected-name head (V1000) give the same names, and leaves merged by the
// taxonomy vetting are summed. Checklist, museum, guide and iNaturalist lookups
// map canonical names back to the old names the data files use.
export async function predictOne(f, i = 0, opts = {}) {
  const [raw] = await Promise.all([predictOneRaw(f, i, opts), loadTaxonNames()])
  return { ...raw, leaves: canonicalLeaves(raw.leaves) }
}

async function predictOneRaw(f, i = 0, { box = null, yolo = 'auto', jobId = null } = {}) {
  const id = f.id || `img_${i}`
  if (!API_BASE) {
    return { id, filename: f.name, leaves: mockRawLeaves(f.name), wing_box: null, boxes: [], life_stage: null, mock: true }
  }
  const form = new FormData()
  form.append('images', f.blob || f.file || f, f.name)
  if (box) form.append('box', JSON.stringify(box))
  if (yolo && yolo !== 'auto') form.append('yolo', yolo)
  if (jobId) form.append('job', jobId)

  let lastErr
  for (let attempt = 0; attempt <= WAKE_RETRIES; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/predict_raw`, { method: 'POST', body: form })
      if (!res.ok) {
        const err = new Error(`Backend ${res.status}`)
        err.transient = TRANSIENT.has(res.status)
        throw err
      }
      const json = await res.json()
      const r = json.results?.[0] || {}
      let betaCal = json.mock ? null : parseBetaDisplayCal(r.beta_calibration ?? json.beta_calibration)
      if (!betaCal && !json.mock) betaCal = parseBetaDisplayCal((await getMetadata())?.beta_calibration || null)
      return {
        id, filename: r.filename || f.name,
        leaves: predictionLeaves({ ...r, mock: !!json.mock }),
        wing_box: r.wing_box || null, boxes: r.boxes || [], mock: !!json.mock,
        life_stage: json.mock ? null : normalizeLifeStage(r.life_stage),
        beta_calibration: betaCal || null,
      }
    } catch (e) {
      lastErr = e
      if (!isTransientErr(e) || attempt === WAKE_RETRIES) break
      await sleep(WAKE_DELAY_MS)   // server waking / rebuilding: wait and retry
    }
  }
  if (isTransientErr(lastErr)) {
    throw new Error('The server is still starting up. Please wait a moment and try Identify again.')
  }
  throw lastErr
}

// How many photos to infer concurrently. The free HF Space is CPU-bound (2 vCPU,
// torch uses all cores per inference), so >2 in flight just contends for the same
// cores without improving throughput; 2 overlaps each photo's upload + light YOLO
// step with the previous photo's heavy BioCLIP pass. The real win is STREAMING:
// onResult fires per photo as it lands, so the first result shows ~1 photo's
// latency instead of waiting for the whole batch.
export const PREDICT_CONCURRENCY = 2

// Run inference over `files` with a small concurrency pool, invoking
// onResult(raw, index) as each finishes (streaming) and onError(err, index, file)
// on a per-photo failure. Resolves when all are done.
export async function predictStream(files, { concurrency = PREDICT_CONCURRENCY, jobs = [], onStart, onResult, onError } = {}) {
  const list = Array.from(files || [])
  let next = 0
  async function worker() {
    while (next < list.length) {
      const i = next++
      const jobId = jobs[i] || null
      try {
        onStart?.(i, jobId)
        const raw = await predictOne(list[i], i, { jobId })
        onResult?.(raw, i)
      } catch (e) {
        onError?.(e, i, list[i])
      }
    }
  }
  const n = Math.max(1, Math.min(concurrency, list.length))
  await Promise.all(Array.from({ length: n }, worker))
}

const genusOf = (t) => t.split(/\s+/)[0]
const speciesOf = (t) => t.split(/\s+/).slice(0, 2).join(' ')
const isSubsp = (t) => t.split(/\s+/).length >= 3
const round = (x) => Math.round(x * 1e4) / 1e4

// Tag text for taxa with (almost) no GBIF records at the chosen location.
export const OOR_LABEL = { coords: 'not recorded near here', country: 'off-region', region: 'off-region', checklist: 'off-region' }
const OOR_TITLE = {
  coords: 'Few or no GBIF records within about 100 km',
  country: 'Few or no GBIF records in this country',
  region: 'Few or no GBIF records in this region',
  checklist: 'Not recorded in the selected region',
}

// Pure re-rank: apply the geographic prior to raw leaves, renormalise, then
// marginalise into the { genus, species, subspecies, species_all, side } shape
// PredictionPanel uses. No I/O, safe to call on every location change.
// opts.prior: spatial prior from geoSpatial.js (coordinates, country or Ecuador
// region); each leaf gets its species' weight. Without it, opts.country applies
// the checklist rule (fallback when the spatial files cannot load).
// topK caps the genus/species/subspecies lists; the *_all lists keep every taxon
// (the AI Identifier's "+ all species / subspecies" rows browse them).
// Pre-rounding weighting, renormalisation, and species/genus/subspecies marginalisation
// shared by rankLeaves and conservation verification.
export function scoreLeaves(rawLeaves, checklist, { country = '', side = '', eps = DEFAULT_EPS, prior = null } = {}) {
  const weighted = rawLeaves.map(([name, p]) => {
    const w = prior ? prior.weight(speciesOf(name)) : geoWeight(entryFor(checklist, name), country, side, eps)
    return { name, p: p * w, w }
  })
  const sum = weighted.reduce((a, b) => a + b.p, 0) || 1
  weighted.forEach((l) => (l.p = l.p / sum))

  const spMap = new Map(), geMap = new Map(), sspMap = new Map()
  for (const { name, p } of weighted) {
    const sp = speciesOf(name), ge = genusOf(name)
    spMap.set(sp, (spMap.get(sp) || 0) + p)
    geMap.set(ge, (geMap.get(ge) || 0) + p)
    if (isSubsp(name)) sspMap.set(name, (sspMap.get(name) || 0) + p)
  }
  return { weighted, spMap, geMap, sspMap }
}

// opts.betaCal: the served head's Beta display calibration (parseBetaDisplayCal);
// display_confidence is recomputed here, after the prior, so a location change
// updates the calibrated species and genus confidence at once. null without it.
export function rankLeaves(rawLeaves, checklist, { country = '', side = '', eps = DEFAULT_EPS, topK = 8, prior = null, betaCal = null } = {}) {
  const { weighted, spMap, geMap, sspMap } = scoreLeaves(rawLeaves, checklist, { country, side, eps, prior })

  // off-region tags. Spatial: a species (and its subspecies) is tagged when g < LOW_G;
  // a genus when none of its species known to the prior has records there.
  let oorOf
  if (prior) {
    const genusLow = new Map()   // genus -> true (all known species low) / false
    for (const { name } of weighted) {
      const sp = speciesOf(name), ge = genusOf(name)
      if (!prior.known(sp)) continue
      genusLow.set(ge, (genusLow.get(ge) ?? true) && prior.low(sp))
    }
    oorOf = (taxon) => (taxon.includes(' ') ? prior.low(speciesOf(taxon)) : genusLow.get(taxon) === true)
  } else {
    oorOf = (taxon) => isOffRegion(checklist, taxon, country, side, eps)
  }
  const tagMode = prior ? prior.mode : (country ? 'checklist' : '')

  const subs = []
  for (const [name, p] of sspMap) {
    subs.push([name, round(p), oorOf(name) ? 1 : 0])
  }

  const subspBySpecies = new Map()
  for (const s of subs) {
    const sp = speciesOf(s[0])
    if (!subspBySpecies.has(sp)) subspBySpecies.set(sp, [])
    subspBySpecies.get(sp).push(s)
  }
  for (const arr of subspBySpecies.values()) arr.sort((a, b) => b[1] - a[1])

  const species = [...spMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, p]) => [name, round(p), oorOf(name) ? 1 : 0, subspBySpecies.get(name) || []])
  const genus = [...geMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, p]) => [name, round(p), oorOf(name) ? 1 : 0])

  subs.sort((a, b) => b[1] - a[1])
  // the top species before rounding (ties keep the table's order)
  let topSp = null
  for (const [name, p] of spMap) if (!topSp || p > topSp.p) topSp = { name, p }
  if (topSp && species[0] && species[0][0] !== topSp.name) topSp = { name: species[0][0], p: spMap.get(species[0][0]) }
  return {
    genus: genus.slice(0, topK),
    genus_all: genus,
    species: species.slice(0, topK),
    species_all: species.map((s) => [s[0], s[1], s[2]]),
    subspecies: subs.slice(0, topK),
    subspecies_all: subs,
    side: side || '',
    prior_mode: prior ? prior.mode : '',
    oor_label: OOR_LABEL[tagMode] || 'off-region',
    oor_title: OOR_TITLE[tagMode] || OOR_TITLE.checklist,
    n_views: 1,
    display_confidence: betaCal ? computeDisplayConfidence(betaCal, topSp, geMap) : null,
  }
}
