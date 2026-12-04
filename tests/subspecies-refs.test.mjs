import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { parse } from '@vue/compiler-sfc'
import {
  SSP_MIN, SSP_SHARE, subspeciesEpithet, preferredSubspeciesFor, topMatchSubspecies,
} from '../src/utils/aiCandidates.js'
import { createInatClient, mergeSubspeciesPhotos } from '../src/utils/inatPhotos.js'
import { createFieldPhotoIndex } from '../src/utils/fieldPhotoIndex.js'

const obs = (id, name, rank = name.split(' ').length > 2 ? 'subspecies' : 'species', extra = {}) => ({
  id, uri: `https://www.inaturalist.org/observations/${id}`, place_guess: extra.place_guess || `Place ${id}`,
  user: { login: `user${id}`, name: `Observer ${id}` },
  taxon: { name, rank, iconic_taxon_name: 'Insecta' },
  photos: [{ url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${id}/square.jpg` }],
  ...extra,
})

function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const u = new URL(url)
    for (const [match, body] of routes) {
      if (match(u)) return { ok: true, status: 200, json: async () => body }
    }
    return { ok: true, status: 200, json: async () => ({ total_results: 0, results: [] }) }
  }
  return { fetchImpl, calls }
}
const byTaxon = (name, place) => (u) => u.pathname.endsWith('/observations') && u.searchParams.get('taxon_name') === name &&
  (place === undefined ? true : (u.searchParams.get('place_id') || '') === String(place || ''))

test('preferredSubspeciesFor and topMatchSubspecies follow SSP_MIN / SSP_SHARE and skip species without subspecies', () => {
  assert.equal(SSP_MIN, 0.005)
  assert.equal(SSP_SHARE, 0.2)
  assert.equal(subspeciesEpithet('Heliconius erato lativitta'), 'lativitta')
  assert.equal(subspeciesEpithet('Heliconius erato'), '')

  const pred = {
    species: [
      ['Heliconius erato', 0.71, 0, [['Heliconius erato lativitta', 0.54, 0], ['Heliconius erato cyrbia', 0.08, 0]]],
      ['Heliconius melpomene', 0.20, 0, [['Heliconius melpomene malleti', 0.03, 0]]],   // 15% of species < 20% share
      ['Peridroma saucia', 0.05, 0, []],                                                // no named subspecies
      ['Tiny species', 0.01, 0, [['Tiny species sub', 0.004, 0]]],                      // < SSP_MIN (0.005)
    ],
    species_all: [
      ['Heliconius erato', 0.71, 0],
      ['Mechanitis messenoides', 0.02, 0],
    ],
    subspecies_all: [
      ['Heliconius erato lativitta', 0.54, 0],
      ['Mechanitis messenoides deceptus', 0.015, 0],
    ],
  }

  assert.equal(preferredSubspeciesFor(pred, 'Heliconius erato'), 'Heliconius erato lativitta')
  assert.equal(preferredSubspeciesFor(pred, 'Heliconius melpomene'), '')   // below 20% share
  assert.equal(preferredSubspeciesFor(pred, 'Peridroma saucia'), '')       // no subspecies
  assert.equal(preferredSubspeciesFor(pred, 'Tiny species'), '')           // below SSP_MIN
  assert.equal(preferredSubspeciesFor(pred, 'Mechanitis messenoides'), 'Mechanitis messenoides deceptus')
  // ignores genus or already-trinomial selections
  assert.equal(preferredSubspeciesFor(pred, 'Heliconius'), '')
  assert.equal(preferredSubspeciesFor(pred, 'Heliconius erato lativitta'), '')

  const hint = topMatchSubspecies(pred)
  assert.deepEqual(hint, {
    name: 'Heliconius erato lativitta',
    epithet: 'lativitta',
    prob: 0.54,
  })
  // non-regression when top species has no named subspecies
  assert.equal(topMatchSubspecies({ species: [['Peridroma saucia', 0.94, 0, []]] }), null)
})

test('prebuilt index: preferredSubspecies photos come first, deduplicated against species fallback, respecting country', async () => {
  const files = {
    '/idx/index.json': { genera: { Heliconius: 3, Peridroma: 1 } },
    '/idx/Heliconius.json': {
      t: {
        // Note: obs 202 overlaps between species and subspecies shards (as in real Heliconius.json)
        'Heliconius erato': [
          [101, '', 201, 'Gustavo', 'AR', 'Misiones'],
          [102, '', 202, 'Ana', 'EC', 'Napo'],
          [103, '', 203, 'Luis', 'EC', 'Orellana'],
        ],
        'Heliconius erato lativitta': [
          [104, '', 204, 'Vincent', 'BO', 'El Beni'],
          [102, '', 202, 'Ana', 'EC', 'Napo'],
          [105, '', 205, 'Tom', 'EC', 'Pastaza'],
        ],
        'Heliconius erato colombina': [
          [106, '', 206, 'Maria', 'CO', 'Meta'],
        ],
      },
    },
    '/idx/Peridroma.json': {
      t: { 'Peridroma saucia': [[301, '', 401, 'Sam', 'EC', 'Pichincha']] },
    },
  }
  const index = createFieldPhotoIndex({
    base: '/idx',
    fetchImpl: async (url) => (files[url] ? { ok: true, json: async () => files[url] } : { ok: false, json: async () => null }),
  })
  const { fetchImpl, calls } = mockFetch([])
  const c = createInatClient({ fetchImpl, storage: null, index, namesFor: async (n) => [n] })

  // 1. No country: lativitta first (tagged subspecies), then deduplicated species photos (obs 202 appears only once)
  const any = await c.fieldPhotos('Heliconius erato', { preferredSubspecies: 'Heliconius erato lativitta' })
  assert.deepEqual(any.photos.map((p) => p.id), [204, 202, 205, 201, 203])
  assert.deepEqual(any.photos.map((p) => p.level), ['subspecies', 'subspecies', 'subspecies', 'species', 'species'])
  assert.equal(any.photos[0].taxon, 'Heliconius erato lativitta')
  assert.equal(any.speciesFallback, false)

  // 2. Country = Ecuador: Ecuador lativitta FIRST, then deduplicated Ecuador erato (no Argentina or Bolivia!)
  const ec = await c.fieldPhotos('Heliconius erato', { country: 'Ecuador', preferredSubspecies: 'Heliconius erato lativitta' })
  assert.deepEqual(ec.photos.map((p) => p.id), [202, 205, 203])
  assert.deepEqual(ec.photos.map((p) => p.level), ['subspecies', 'subspecies', 'species'])
  assert.equal(ec.place, 'Ecuador')
  assert.equal(ec.placeFallback, false)

  // 3. Country = Ecuador when preferredSubspecies has 0 Ecuador photos: respects Ecuador (does not put Colombia ahead of Ecuador)
  const ecCol = await c.fieldPhotos('Heliconius erato', { country: 'Ecuador', preferredSubspecies: 'Heliconius erato colombina' })
  assert.deepEqual(ecCol.photos.map((p) => p.id), [202, 203])
  assert.equal(ecCol.place, 'Ecuador')
  assert.equal(ecCol.placeFallback, false)

  // 4. Country with 0 photos for both: placeFallback = true, preferredSubspecies FIRST across all places
  const pe = await c.fieldPhotos('Heliconius erato', { country: 'Peru', preferredSubspecies: 'Heliconius erato lativitta' })
  assert.equal(pe.placeFallback, true)
  assert.deepEqual(pe.photos.map((p) => p.id), [204, 202, 205, 201, 203])

  // 5. Preferred subspecies has 0 photos in index: seamless fallback to species, no empty state, 0 live calls
  const miss = await c.fieldPhotos('Heliconius erato', { preferredSubspecies: 'Heliconius erato nonexistent' })
  assert.deepEqual(miss.photos.map((p) => p.id), [201, 202, 203])
  assert.equal(miss.photos[0].level, 'species')
  assert.equal(miss.speciesFallback, false)

  // 6. Unrelated preferredSubspecies is ignored; species without subspecies (Peridroma saucia) unchanged
  const wrong = await c.fieldPhotos('Peridroma saucia', { preferredSubspecies: 'Heliconius erato lativitta' })
  assert.deepEqual(wrong.photos.map((p) => p.id), [401])
  assert.equal(wrong.photos[0].level, 'species')

  // 7. Explicit subspecies with 0 photos falls back to species with speciesFallback = true
  const explicitMiss = await c.fieldPhotos('Heliconius erato nonexistent')
  assert.equal(explicitMiss.speciesFallback, true)
  assert.deepEqual(explicitMiss.photos.map((p) => p.id), [201, 202, 203])
  assert.equal(calls.length, 0, 'indexed genus never triggers live iNaturalist calls')
})

test('live iNaturalist: preferredSubspecies first with species fallback, URL/id dedupe, and rate-limit cap', async () => {
  const { fetchImpl, calls } = mockFetch([
    [byTaxon('Mechanitis messenoides deceptus'), { results: [obs(10, 'Mechanitis messenoides deceptus'), obs(11, 'Mechanitis messenoides deceptus')] }],
    // obs 11 duplicates the subspecies photo; obs 12 is species-level
    [byTaxon('Mechanitis messenoides'), { results: [obs(11, 'Mechanitis messenoides deceptus'), obs(12, 'Mechanitis messenoides')] }],
    // full page (12 photos) skips redundant species fetch
    [byTaxon('Fullis species sub'), { results: Array.from({ length: 12 }, (_, i) => obs(50 + i, 'Fullis species sub')) }],
    // 0-photo subspecies falls back cleanly to species
    [byTaxon('Rara species sub'), { results: [] }],
    [byTaxon('Rara species'), { results: [obs(90, 'Rara species')] }],
  ])
  const c = createInatClient({ fetchImpl, storage: null, namesFor: async (n) => [n] })

  const merged = await c.fieldPhotos('Mechanitis messenoides', { preferredSubspecies: 'Mechanitis messenoides deceptus' })
  assert.deepEqual(merged.photos.map((p) => p.id), [10, 11, 12])
  assert.deepEqual(merged.photos.map((p) => p.level), ['subspecies', 'subspecies', 'species'])

  const beforeFull = calls.length
  const full = await c.fieldPhotos('Fullis species', { preferredSubspecies: 'Fullis species sub' })
  assert.equal(full.photos.length, 12)
  assert.equal(calls.length - beforeFull, 1, 'full subspecies page skips extra live species request')

  // thumbnail lookup (max: 1) skips extra live species request as soon as 1 subspecies photo arrives
  const cThumb = createInatClient({ fetchImpl, storage: null, namesFor: async (n) => [n] })
  const beforeThumb = calls.length
  const thumb = await cThumb.fieldPhotos('Mechanitis messenoides', { preferredSubspecies: 'Mechanitis messenoides deceptus', max: 1 })
  assert.equal(thumb.photos.length, 1)
  assert.equal(thumb.photos[0].id, 10)
  assert.equal(calls.length - beforeThumb, 1, 'max: 1 skips extra live species request when subspecies has >= 1 photo')

  const zero = await c.fieldPhotos('Rara species', { preferredSubspecies: 'Rara species sub' })
  assert.deepEqual(zero.photos.map((p) => p.id), [90])
  assert.equal(zero.photos[0].level, 'species')

  // Direct merge helper deduplicates by URL even when obs ids differ
  const dupUrl = mergeSubspeciesPhotos(
    [{ id: 1, url: 'https://example.org/a.jpg', taxon: 'Heliconius erato lativitta' }],
    [{ id: 2, url: 'https://example.org/a.jpg', taxon: 'Heliconius erato' }, { id: 3, url: 'https://example.org/b.jpg', taxon: 'Heliconius erato' }],
    { sspTaxon: 'Heliconius erato lativitta' },
  )
  assert.deepEqual(dupUrl.map((p) => p.id), [1, 3])
})

test('museum references (Sanger and GBIF) prioritise preferredSubspecies first with species fallback and reject GBIF HIGHERRANK', async () => {
  const COLLECTION = [
    // cyrbia appears BEFORE lativitta in collection.json (just like the real file)
    { CAM_ID: 'CAM100', Species: 'Heliconius erato', Subspecies_Form: 'cyrbia', URLv: 'https://drive.google.com/uc?id=c1' },
    { CAM_ID: 'CAM200', Species: 'Heliconius erato', Subspecies_Form: 'lativitta', URLv: 'https://drive.google.com/uc?id=l1', URLd: 'https://drive.google.com/uc?id=l2' },
  ]
  const BASE = '/Shiny_Ikiam_Wings_Gallery/'
  const gbifMatchCalls = []
  const vite = await createServer({
    configFile: 'vite.config.js', optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent',
  })
  const realFetch = globalThis.fetch
  try {
    globalThis.fetch = async (input) => {
      const url = String(input)
      const json = (body) => ({ ok: true, status: 200, json: async () => body })
      if (url === `${BASE}data/collection.json`) return json(COLLECTION)
      if (url === `${BASE}data/taxon_name_map.json`) return json({ species: {}, leaves: {} })
      if (url.startsWith('https://api.gbif.org/v1/species/match')) {
        const name = new URL(url).searchParams.get('name')
        gbifMatchCalls.push(name)
        if (name === 'Morpho menelaus occidentalis') return json({ usageKey: 701, rank: 'SUBSPECIES', matchType: 'EXACT' })
        if (name === 'Morpho menelaus') return json({ usageKey: 700, rank: 'SPECIES', matchType: 'EXACT' })
        // GBIF returns HIGHERRANK species match for an unknown subspecies
        if (name === 'Morpho menelaus nonexistent') return json({ usageKey: 700, rank: 'SPECIES', matchType: 'HIGHERRANK' })
        return json({})
      }
      if (url.startsWith('https://api.gbif.org/v1/occurrence/search')) {
        const u = new URL(url)
        const key = u.searchParams.get('taxon_key')
        const museum = u.searchParams.get('basis_of_record') === 'PRESERVED_SPECIMEN'
        if (key === '701' && museum) {
          return json({ results: [{ key: 1, basisOfRecord: 'PRESERVED_SPECIMEN', media: [{ type: 'StillImage', identifier: 'https://example.org/ssp1.jpg' }] }] })
        }
        if (key === '700' && museum) {
          return json({ results: [
            { key: 1, basisOfRecord: 'PRESERVED_SPECIMEN', media: [{ type: 'StillImage', identifier: 'https://example.org/ssp1.jpg' }] }, // duplicate
            { key: 2, basisOfRecord: 'PRESERVED_SPECIMEN', media: [{ type: 'StillImage', identifier: 'https://example.org/sp1.jpg' }] },
          ] })
        }
        if (key === '700' && !museum) {
          return json({ results: [
            { key: 3, basisOfRecord: 'HUMAN_OBSERVATION', media: [{ type: 'StillImage', identifier: 'https://example.org/obs1.jpg' }] },
          ] })
        }
        return json({ results: [] })
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const refs = await vite.ssrLoadModule('/src/utils/aiReference.js')
    refs.resetReferenceCache()

    // 1. Sanger: lativitta specimens come FIRST, then deduplicated cyrbia species-level fallback
    const eratoLat = await refs.referencesFor('Heliconius erato', 6, { preferredSubspecies: 'Heliconius erato lativitta' })
    assert.equal(eratoLat.source, 'sanger')
    assert.deepEqual(eratoLat.photos.map((p) => p.boxKey), ['CAM200v', 'CAM200d', 'CAM100v'])
    assert.deepEqual(eratoLat.photos.map((p) => p.level), ['subspecies', 'subspecies', 'species'])
    assert.equal(eratoLat.photos[0].taxon, 'Heliconius erato lativitta')

    // 1b. Cache isolation and slice-down: plain species call does not reuse preferredSubspecies cache; smaller max slices cleanly
    const eratoPlain = await refs.referencesFor('Heliconius erato', 6)
    assert.deepEqual(eratoPlain.photos.map((p) => p.boxKey), ['CAM100v', 'CAM200v', 'CAM200d'])
    const eratoLat2 = await refs.referencesFor('Heliconius erato', 2, { preferredSubspecies: 'Heliconius erato lativitta' })
    assert.deepEqual(eratoLat2.photos.map((p) => p.boxKey), ['CAM200v', 'CAM200d'])

    // 2. Sanger: 0-specimen subspecies falls back cleanly to species specimens
    const eratoMiss = await refs.referencesFor('Heliconius erato', 6, { preferredSubspecies: 'Heliconius erato nonexistent' })
    assert.equal(eratoMiss.source, 'sanger')
    assert.equal(eratoMiss.level, 'species')
    assert.deepEqual(eratoMiss.photos.map((p) => p.boxKey), ['CAM100v', 'CAM200v', 'CAM200d'])

    // 3. GBIF: max = sspCount + 1 (2) with duplicate first in species museum results keeps the distinct museum specimen (never falls back to observation)
    const morpho = await refs.referencesFor('Morpho menelaus', 2, { preferredSubspecies: 'Morpho menelaus occidentalis' })
    assert.equal(morpho.source, 'gbif')
    assert.equal(morpho.photos.length, 2)
    assert.deepEqual(morpho.photos.map((p) => p.level), ['subspecies', 'species'])
    assert.deepEqual(morpho.photos.map((p) => p.caption), ['museum specimen', 'museum specimen'])
    assert.equal(morpho.photos[0].taxon, 'Morpho menelaus occidentalis')

    // 4. GBIF HIGHERRANK match for unknown subspecies is rejected -> falls back to species level (not mislabelled as subspecies)
    const morphoMiss = await refs.referencesFor('Morpho menelaus', 6, { preferredSubspecies: 'Morpho menelaus nonexistent' })
    assert.equal(morphoMiss.source, 'gbif')
    assert.equal(morphoMiss.level, 'species')
    assert.ok(morphoMiss.photos.every((p) => p.level === 'species'))
    assert.ok(gbifMatchCalls.includes('Morpho menelaus nonexistent'))
  } finally {
    globalThis.fetch = realFetch
    await vite.close()
  }
})

test('AIIdTab and AIReferencePanel wire preferredSubspecies, Top match subspecies line, and Subspecies caption', () => {
  const tab = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor
  assert.match(tab.scriptSetup.content, /preferredSubspeciesFor/)
  assert.match(tab.scriptSetup.content, /topMatchSubspecies/)
  assert.match(tab.template.content, /data-testid="top-match-subspecies"/)
  assert.match(tab.template.content, /:preferred-subspecies="preferredSubspecies"/)

  const panel = parse(readFileSync('src/components/AIReferencePanel.vue', 'utf8')).descriptor
  assert.match(panel.scriptSetup.content, /preferredSubspecies: \{ type: String, default: '' \}/)
  assert.match(panel.scriptSetup.content, /fieldPhotos\(t, \{ country: place\.value, priority: true, preferredSubspecies: props\.preferredSubspecies \}\)/)
  assert.match(panel.scriptSetup.content, /referencesFor\(t, MUSEUM_MAX, \{ preferredSubspecies: props\.preferredSubspecies \}\)/)
  assert.match(panel.scriptSetup.content, /subspeciesCaption = \(p\) => \(isSub\.value \|\| !p \|\| p\.group \? ''/)
  assert.match(panel.template.content, /data-testid="ref-subspecies">Subspecies <em>\{\{ subspeciesCaption\(current\) \}\}<\/em>/)
})
