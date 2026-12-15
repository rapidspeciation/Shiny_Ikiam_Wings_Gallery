// Reference images for a predicted taxon.
//   1. Sanger collection wing photos (the group's own museum specimens, highest
//      quality) — built from collection.json (URLd/URLv Google-Drive photos).
//   2. GBIF fallback, MUSEUM-first (PRESERVED_SPECIMEN), then any record.
// Subspecies -> species fallback at each level. We never ship scraped images.
// Collection records keep the recorded (old) names, so every level also tries
// the canonical name and its aliases (taxonNames.js): specimens recorded under
// any name of a merged taxon are shown together, the requested name first.
import { webImageUrl, getProxiedUrl } from './imageProxy.js'
import { loadTaxonNames, lookupOrder } from './taxonNames.js'

const BASE = import.meta.env?.BASE_URL ?? '/'

const clean = (v) => {
  if (v == null) return ''
  const s = String(v).trim()
  return (!s || s === 'NA' || s === 'None') ? '' : s
}
const binomialOf = (t) => String(t || '').trim().split(/\s+/).slice(0, 2).join(' ')
const isTrinomial = (t) => String(t || '').trim().split(/\s+/).length >= 3

function validPreferredSubspecies(taxon, preferredSubspecies) {
  const t = String(taxon || '').trim()
  const pref = String(preferredSubspecies || '').trim()
  if (!t || !pref || isTrinomial(t) || !isTrinomial(pref)) return ''
  return binomialOf(pref).toLowerCase() === t.toLowerCase() ? pref : ''
}

// --- Sanger index (taxon -> photos), built once from collection.json ---
let _sangerPromise = null
function buildSangerIndex() {
  if (_sangerPromise) return _sangerPromise
  _sangerPromise = fetch(`${BASE}data/collection.json`)
    .then((r) => r.json())
    .then((rows) => {
      const byBinomial = new Map(), byTrinomial = new Map()
      for (const r of rows) {
        const sp = clean(r.Species)
        if (!sp) continue
        // Ventral first: that's the wing surface visible when the wings are closed,
        // i.e. what a field photo of a perched/collected butterfly usually shows.
        const photos = []
        if (clean(r.URLv)) photos.push({ url: r.URLv, view: 'ventral' })
        if (clean(r.URLd)) photos.push({ url: r.URLd, view: 'dorsal' })
        if (!photos.length) continue
        const entry = { camid: clean(r.CAM_ID), photos }
        const push = (map, key) => { if (!map.has(key)) map.set(key, []); map.get(key).push(entry) }
        push(byBinomial, sp)
        const ssp = clean(r.Subspecies_Form)
        if (ssp) {
          const tri = ssp.toLowerCase().startsWith(sp.toLowerCase()) ? ssp : `${sp} ${ssp.split(/\s+/).pop()}`
          push(byTrinomial, tri)
        }
      }
      return { byBinomial, byTrinomial }
    })
    .catch(() => ({ byBinomial: new Map(), byTrinomial: new Map() }))
  return _sangerPromise
}

async function sangerPhotos(taxon, max = 6, preferredSubspecies = '') {
  const { byBinomial, byTrinomial } = await buildSangerIndex()
  const collect = (map, name) => {
    const groups = []
    for (const n of lookupOrder(name)) {
      const hit = map.get(n)
      if (hit?.length) groups.push({ name: n, specimens: hit })
    }
    return groups
  }
  const pref = validPreferredSubspecies(taxon, preferredSubspecies)
  const isSub = isTrinomial(taxon)
  const spName = binomialOf(taxon)
  const subGroups = pref ? collect(byTrinomial, pref) : isSub ? collect(byTrinomial, taxon) : []
  const spGroups = (pref || !subGroups.length) ? collect(byBinomial, spName) : []

  const photos = []
  const seen = new Set()
  const usedNames = new Set()
  const addGroups = (groups, level, photoTaxon) => {
    for (const g of groups) {
      for (const sp of g.specimens) {
        for (const ph of sp.photos) {
          const boxKey = sp.camid ? `${sp.camid}${ph.view === 'dorsal' ? 'd' : 'v'}` : null
          const key = boxKey || ph.url
          if (seen.has(key)) continue
          seen.add(key)
          usedNames.add(g.name)
          photos.push({
            url: getProxiedUrl(ph.url, { width: 800 }),
            thumb: getProxiedUrl(ph.url, { width: 400 }),
            originalUrl: ph.url,
            caption: `${sp.camid} · ${ph.view}`,
            credit: 'Sanger / Ikiam collection',
            source: 'sanger',
            level,
            taxon: photoTaxon,
            // wing_boxes.json key (CAMID + d/v) so the gallery can "zoom to wings" on
            // these reference photos too — GBIF photos have no boxes (boxKey stays null).
            boxKey,
          })
          if (photos.length >= max) return
        }
      }
    }
  }
  if (subGroups.length) addGroups(subGroups, 'subspecies', pref || taxon)
  if (photos.length < max && spGroups.length) addGroups(spGroups, 'species', spName)

  const level = subGroups.length ? 'subspecies' : 'species'
  const ignore = new Set([taxon, spName, pref].filter(Boolean))
  const recordedAs = [...usedNames].filter((n) => !ignore.has(n))
  return { photos, level, recordedAs }
}

// --- GBIF fallback, museum-first ---
const INFRA_RANKS = new Set(['SUBSPECIES', 'VARIETY', 'FORM'])
async function gbifKey(name) {
  try {
    const r = await fetch(`https://api.gbif.org/v1/species/match?name=${encodeURIComponent(name)}`)
    const d = await r.json()
    if (!d.usageKey) return null
    // Reject higher-rank fallbacks when querying a subspecies so generic species records are not mislabelled as the subspecies.
    if (isTrinomial(name) && (d.matchType === 'HIGHERRANK' || (d.rank && !INFRA_RANKS.has(String(d.rank).toUpperCase())))) {
      return null
    }
    return d.usageKey
  } catch { return null }
}

async function gbifOccurrenceMedia(key, museumOnly, max, { level = 'species', taxon = '' } = {}) {
  const basis = museumOnly ? '&basis_of_record=PRESERVED_SPECIMEN' : ''
  const url = `https://api.gbif.org/v1/occurrence/search?taxon_key=${key}&media_type=StillImage${basis}&limit=20`
  const r = await fetch(url)
  if (!r.ok) return []
  const d = await r.json()
  const out = []
  for (const occ of d.results || []) {
    for (const m of occ.media || []) {
      if (m.type && m.type !== 'StillImage') continue
      if (!m.identifier) continue
      out.push({
        url: webImageUrl(m.identifier, 900),
        thumb: webImageUrl(m.identifier, 300),
        caption: occ.basisOfRecord === 'PRESERVED_SPECIMEN' ? 'museum specimen' : 'observation',
        credit: m.rightsHolder || occ.recordedBy || 'GBIF',
        link: occ.key ? `https://www.gbif.org/occurrence/${occ.key}` : 'https://www.gbif.org',
        source: 'gbif',
        level,
        taxon,
      })
      if (out.length >= max) return out
    }
  }
  return out
}

async function gbifForNames(names, max, { level, taxon, seen }) {
  for (const name of names) {
    const key = await gbifKey(name)
    if (!key) continue
    // museum first (ask past already-seen URLs so duplicates do not cut off distinct specimens), then top up with any record
    const museum = await gbifOccurrenceMedia(key, true, max + seen.size, { level, taxon })
    const kept = []
    const take = (list) => {
      for (const p of list) {
        if (kept.length >= max) break
        if (seen.has(p.url)) continue
        seen.add(p.url)
        kept.push(p)
      }
    }
    take(museum)
    if (kept.length < max) {
      const more = await gbifOccurrenceMedia(key, false, max - kept.length + seen.size, { level, taxon })
      take(more)
    }
    if (kept.length) return { photos: kept, matchedName: name }
  }
  return { photos: [], matchedName: '' }
}

async function gbifPhotos(taxon, max = 6, preferredSubspecies = '') {
  const pref = validPreferredSubspecies(taxon, preferredSubspecies)
  const spName = binomialOf(taxon)
  if (pref) {
    const seen = new Set()
    const recordedAs = []
    const ssp = await gbifForNames(dedupe(lookupOrder(pref)), max, { level: 'subspecies', taxon: pref, seen })
    if (ssp.matchedName && ssp.matchedName !== pref) recordedAs.push(ssp.matchedName)
    let photos = ssp.photos
    if (photos.length < max) {
      const sp = await gbifForNames(dedupe(lookupOrder(spName)), max - photos.length, { level: 'species', taxon: spName, seen })
      if (sp.matchedName && sp.matchedName !== spName && !recordedAs.includes(sp.matchedName)) recordedAs.push(sp.matchedName)
      photos = photos.concat(sp.photos)
    }
    if (photos.length) {
      return { photos, level: ssp.photos.length ? 'subspecies' : 'species', recordedAs }
    }
    return { photos: [], level: 'none', recordedAs: [] }
  }
  const names = dedupe([...lookupOrder(taxon), ...lookupOrder(spName)])
  for (const name of names) {
    const level = isTrinomial(name) ? 'subspecies' : 'species'
    const photoTaxon = level === 'subspecies' ? taxon : spName
    const hit = await gbifForNames([name], max, { level, taxon: photoTaxon, seen: new Set() })
    if (hit.photos.length) {
      const recordedAs = name !== taxon && name !== spName ? [name] : []
      return { photos: hit.photos, level, recordedAs }
    }
  }
  return { photos: [], level: 'none', recordedAs: [] }
}

const dedupe = (a) => [...new Set(a)]

// Per-taxon cache so re-rendering / re-expanding a group never re-hits GBIF.
// Keyed by `${taxon}|${pref}|${max}` — a bigger request is a superset, so we cache the
// largest fetched and slice down for smaller asks.
const _refCache = new Map()

export function resetReferenceCache() {
  _sangerPromise = null
  _refCache.clear()
}

// Public: Sanger first; GBIF only if Sanger has nothing. `max` caps how many
// photos we fetch per taxon (anti-hammer: collapsed gallery groups request 1,
// expanded groups request the full cap). `preferredSubspecies` prioritises
// specimens of a predicted subspecies first, then appends species-level specimens.
export async function referencesFor(taxon, max = 6, { preferredSubspecies = '' } = {}) {
  if (!taxon) return { photos: [], source: 'none', level: 'none' }
  const pref = validPreferredSubspecies(taxon, preferredSubspecies)
  // Serve from a same-or-larger cached fetch.
  for (const [key, promise] of _refCache) {
    const [t, p, m] = key.split('|')
    if (t === taxon && p === pref && Number(m) >= max) {
      const r = await promise
      return { ...r, photos: r.photos.slice(0, max) }
    }
  }
  const key = `${taxon}|${pref}|${max}`
  const job = (async () => {
    await loadTaxonNames()
    const sanger = await sangerPhotos(taxon, max, pref)
    if (sanger.photos.length) return { ...sanger, source: 'sanger' }
    const gbif = await gbifPhotos(taxon, max, pref)
    return { ...gbif, source: gbif.photos.length ? 'gbif' : 'none' }
  })()
  _refCache.set(key, job)
  return job
}
