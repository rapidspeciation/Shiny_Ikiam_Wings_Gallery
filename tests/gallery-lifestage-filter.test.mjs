import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import {
  GALLERY_STAGES,
  resolvePhotoStage,
  matchesStage,
  filterPhotosByStage,
  normalizeLifeStage,
  lifeStageNote,
  LIFE_STAGE_NOTES
} from '../src/utils/lifeStage.js'
import { applyGlobalPipeline } from '../src/utils/galleryPipeline.js'
import { getPhotoLifeStage } from '../src/composables/useCurationData.js'
import { VIEW_DEFAULTS, readView, writeView } from '../src/utils/shareView.js'

const driveUrl = (id) => `https://drive.google.com/uc?id=${id}`

const TAG_MAP = {
  id_larva_1: ['l', 0.96, 'model'],
  id_pupa_1: ['p', 0.985, 'model'],
  id_larva_mixed: ['l', 0.91, 'model']
}

test('existing AI Identifier lifeStage exports remain intact alongside new gallery helpers', () => {
  assert.deepEqual([...GALLERY_STAGES], ['Adults', 'Larvae', 'Pupae', 'All'])
  assert.equal(typeof normalizeLifeStage, 'function')
  assert.equal(typeof lifeStageNote, 'function')
  assert.ok(LIFE_STAGE_NOTES.immature)
})

test('mixed-stage specimen filters cleanly at both specimen level and photo level', () => {
  const mixed = {
    CAM_ID: 'SPEC_MIXED',
    Species: 'Mechanitis polymnia',
    Subspecies_Form: 'chimborazona',
    Sex: 'female',
    all_photos: [
      { Name: 'SPEC_MIXEDd.JPG', URL_to_view: driveUrl('id_adult_d') },
      { Name: 'SPEC_MIXEDv.JPG', URL_to_view: driveUrl('id_adult_v') },
      { Name: 'SPEC_MIXED_larva.JPG', URL_to_view: driveUrl('id_larva_mixed') }
    ]
  }

  assert.equal(resolvePhotoStage(mixed.all_photos[0], mixed, TAG_MAP), 'adult')
  assert.equal(resolvePhotoStage(mixed.all_photos[2], mixed, TAG_MAP), 'larva')

  // Specimen matches Adults, Larvae, and All; does not match Pupae
  assert.equal(matchesStage(mixed, 'Adults', TAG_MAP, { onlyPhotos: true }), true)
  assert.equal(matchesStage(mixed, 'Larvae', TAG_MAP, { onlyPhotos: true }), true)
  assert.equal(matchesStage(mixed, 'Pupae', TAG_MAP, { onlyPhotos: true }), false)
  assert.equal(matchesStage(mixed, 'All', TAG_MAP, { onlyPhotos: true }), true)

  // Photo-level filtering shows only the matching stage's photos
  assert.deepEqual(
    filterPhotosByStage(mixed.all_photos, mixed, 'Adults', TAG_MAP).map(p => p.Name),
    ['SPEC_MIXEDd.JPG', 'SPEC_MIXEDv.JPG']
  )
  assert.deepEqual(
    filterPhotosByStage(mixed.all_photos, mixed, 'Larvae', TAG_MAP).map(p => p.Name),
    ['SPEC_MIXED_larva.JPG']
  )
  assert.deepEqual(filterPhotosByStage(mixed.all_photos, mixed, 'Pupae', TAG_MAP), [])
  assert.equal(filterPhotosByStage(mixed.all_photos, mixed, 'All', TAG_MAP).length, 3)

  // Under All (and SearchTab), immature photos without d/v in filename stay visible even when Side is Dorsal or Ventral
  assert.deepEqual(
    filterPhotosByStage(mixed.all_photos, mixed, 'All', TAG_MAP, { side: 'Dorsal' }).map(p => p.Name),
    ['SPEC_MIXEDd.JPG', 'SPEC_MIXED_larva.JPG']
  )
  assert.deepEqual(
    filterPhotosByStage(mixed.all_photos, mixed, 'All', TAG_MAP, { side: 'Ventral' }).map(p => p.Name),
    ['SPEC_MIXEDv.JPG', 'SPEC_MIXED_larva.JPG']
  )
  assert.deepEqual(
    filterPhotosByStage(mixed.all_photos, mixed, 'Larvae', TAG_MAP, { side: 'Dorsal' }).map(p => p.Name),
    ['SPEC_MIXED_larva.JPG']
  )
})

test('Insectary metadata LIFESTAGE fallback handles larvae, pupae, adults, and isolates Egg rows to All only', () => {
  const larvaNoPhoto = { CAM_ID: 'INS_L1', LIFESTAGE: '3rd instar larva', all_photos: [] }
  const prePupaNoPhoto = { CAM_ID: 'INS_P1', LIFESTAGE: 'Pre-pupa', all_photos: [] }
  const eggNoPhoto = { CAM_ID: 'INS_E1', LIFESTAGE: 'Egg', all_photos: [] }
  const adultNoPhoto = { CAM_ID: 'INS_A1', LIFESTAGE: 'Adult', all_photos: [] }
  const blankNoPhoto = { CAM_ID: 'INS_B1', LIFESTAGE: null, all_photos: [] }

  // With onlyPhotos=true, photo-less rows never match a specific stage
  assert.equal(matchesStage(larvaNoPhoto, 'Larvae', TAG_MAP, { onlyPhotos: true }), false)
  assert.equal(matchesStage(prePupaNoPhoto, 'Pupae', TAG_MAP, { onlyPhotos: true }), false)

  // With onlyPhotos=false, recorded LIFESTAGE surfaces photo-less rearing rows in the matching bucket
  assert.equal(matchesStage(larvaNoPhoto, 'Larvae', TAG_MAP, { onlyPhotos: false }), true)
  assert.equal(matchesStage(larvaNoPhoto, 'Adults', TAG_MAP, { onlyPhotos: false }), false)
  assert.equal(matchesStage(prePupaNoPhoto, 'Pupae', TAG_MAP, { onlyPhotos: false }), true)
  assert.equal(matchesStage(prePupaNoPhoto, 'Adults', TAG_MAP, { onlyPhotos: false }), false)
  assert.equal(matchesStage(adultNoPhoto, 'Adults', TAG_MAP, { onlyPhotos: false }), true)
  assert.equal(matchesStage(blankNoPhoto, 'Adults', TAG_MAP, { onlyPhotos: false }), true)

  // Recorded Egg rows appear under All only (never under Adults, Larvae, or Pupae)
  assert.equal(matchesStage(eggNoPhoto, 'All', TAG_MAP, { onlyPhotos: false }), true)
  assert.equal(matchesStage(eggNoPhoto, 'Adults', TAG_MAP, { onlyPhotos: false }), false)
  assert.equal(matchesStage(eggNoPhoto, 'Larvae', TAG_MAP, { onlyPhotos: false }), false)
  assert.equal(matchesStage(eggNoPhoto, 'Pupae', TAG_MAP, { onlyPhotos: false }), false)

  // Untagged photo on a larva-labelled Insectary specimen inherits LIFESTAGE fallback
  const larvaWithUntaggedPhoto = {
    CAM_ID: 'INS_L2',
    LIFESTAGE: '5th instar larva',
    all_photos: [{ Name: 'INS_L2_photo.JPG', URL_to_view: driveUrl('id_untagged_new') }]
  }
  assert.equal(resolvePhotoStage(larvaWithUntaggedPhoto.all_photos[0], larvaWithUntaggedPhoto, TAG_MAP), 'larva')
  assert.equal(matchesStage(larvaWithUntaggedPhoto, 'Larvae', TAG_MAP, { onlyPhotos: true }), true)
  assert.equal(matchesStage(larvaWithUntaggedPhoto, 'Adults', TAG_MAP, { onlyPhotos: true }), false)
})

test('applyGlobalPipeline filters life stage BEFORE onePerSubspecies and sortItems', () => {
  const items = [
    {
      CAM_ID: 'SPEC_01',
      Subspecies_Form: 'ssp_alpha',
      Sex: 'female',
      Preservation_date_formatted: '2026-05-02',
      all_photos: [{ Name: 'SPEC_01.JPG', URL_to_view: driveUrl('id_larva_1') }]
    },
    {
      CAM_ID: 'SPEC_02',
      Subspecies_Form: 'ssp_alpha',
      Sex: 'female',
      Preservation_date_formatted: '2026-05-01',
      all_photos: [{ Name: 'SPEC_02d.JPG', URL_to_view: driveUrl('id_adult_2') }]
    },
    {
      CAM_ID: 'SPEC_03',
      Subspecies_Form: 'ssp_beta',
      Sex: 'male',
      Preservation_date_formatted: '2026-05-03',
      all_photos: [{ Name: 'SPEC_03.JPG', URL_to_view: driveUrl('id_pupa_1') }]
    }
  ]

  // If onePerSubspecies ran before stage filter, SPEC_01 (larva) would shadow SPEC_02 (adult) for ssp_alpha|female
  const adults = applyGlobalPipeline(items, {
    onlyPhotos: true,
    onePerSubspecies: true,
    stage: 'Adults',
    lifeStageMap: TAG_MAP,
    sortBy: 'Preservation_date',
    sortOrder: 'desc'
  })
  assert.deepEqual(adults.map(x => x.CAM_ID), ['SPEC_02'])

  const larvae = applyGlobalPipeline(items, {
    onlyPhotos: true,
    onePerSubspecies: false,
    stage: 'Larvae',
    lifeStageMap: TAG_MAP,
    sortBy: 'CAM_ID',
    sortOrder: 'asc'
  })
  assert.deepEqual(larvae.map(x => x.CAM_ID), ['SPEC_01'])

  const pupae = applyGlobalPipeline(items, {
    onlyPhotos: true,
    onePerSubspecies: false,
    stage: 'Pupae',
    lifeStageMap: TAG_MAP,
    sortBy: 'CAM_ID',
    sortOrder: 'asc'
  })
  assert.deepEqual(pupae.map(x => x.CAM_ID), ['SPEC_03'])

  const all = applyGlobalPipeline(items, {
    onlyPhotos: true,
    onePerSubspecies: false,
    stage: 'All',
    lifeStageMap: TAG_MAP,
    sortBy: 'CAM_ID',
    sortOrder: 'asc'
  })
  assert.deepEqual(all.map(x => x.CAM_ID), ['SPEC_01', 'SPEC_02', 'SPEC_03'])
})

test('UI components wire Stage select, dorsal/ventral bypass, empty states, and SearchTab stage=All', () => {
  const opts = parse(readFileSync('src/components/GalleryOptionsBar.vue', 'utf8')).descriptor
  compileScript(opts, { id: 'opts-stage' })
  assert.match(opts.scriptSetup.content, /\['Collection',\s*'Insectary',\s*'CRISPR'\]\.includes\(props\.currentTab\)/)
  assert.match(opts.template.content, /id="opt-stage"/)
  assert.match(opts.template.content, /:disabled="sideDisabled"/)

  const card = parse(readFileSync('src/components/PhotoCard.vue', 'utf8')).descriptor
  compileScript(card, { id: 'card-stage' })
  assert.match(card.scriptSetup.content, /filterPhotosByStage\(raw, props\.item, stage, lifeStageMap\.value, \{ side \}\)/)
  assert.match(card.scriptSetup.content, /displayPhotos\('Dorsal and Ventral', props\.stage\)/)
  assert.match(card.scriptSetup.content, /if \(!isAdultPhoto\(photo\)\)/)
  assert.match(card.scriptSetup.content, /new AbortController\(\)/)
  assert.match(card.scriptSetup.content, /pz\._ac\?\.abort\(\)/)
  assert.match(card.scriptSetup.content, /if \(gen !== boxGen\) return/)
  assert.match(card.scriptSetup.content, /originalUrl:\s*p\.URL_to_view/)

  const search = parse(readFileSync('src/components/SearchTab.vue', 'utf8')).descriptor
  compileScript(search, { id: 'search-stage' })
  assert.match(search.scriptSetup.content, /stage:\s*'All'/)
  assert.match(search.template.content, /stage="All"/)

  const grid = parse(readFileSync('src/components/PhotoGrid.vue', 'utf8')).descriptor
  compileScript(grid, { id: 'grid-stage' })
  assert.match(grid.scriptSetup.content, /No larvae photos in this selection\./)
  assert.match(grid.scriptSetup.content, /No pupae photos in this selection\./)
})

test('shareView omits default stage=Adults and round-trips Larvae, Pupae, and All', () => {
  assert.equal(VIEW_DEFAULTS.stage, 'Adults')
  const defUrl = new URL(writeView('https://example.org/gallery/collection', VIEW_DEFAULTS, VIEW_DEFAULTS))
  assert.equal(defUrl.searchParams.has('stage'), false)

  for (const st of ['Larvae', 'Pupae', 'All']) {
    const url = new URL(writeView('https://example.org/gallery/insectary', { ...VIEW_DEFAULTS, stage: st }, VIEW_DEFAULTS))
    assert.equal(url.searchParams.get('stage'), st)
    assert.equal(readView(url.search, VIEW_DEFAULTS).stage, st)
  }

  // Invalid stage restores default Adults
  assert.equal(readView('?stage=Egg', VIEW_DEFAULTS).stage, 'Adults')
})

test('getPhotoLifeStage parses the canonical { tags: { ... } } JSON envelope cleanly', async () => {
  const prevFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (url) => {
    requested.push(String(url))
    return {
      ok: true,
      status: 200,
      json: async () => ({
        schema: 'wings-gallery-photo-lifestage/1',
        tags: {
          drive_pupa_1: ['p', 0.985, 'model'],
          drive_larva_1: ['l', 0.95, 'model']
        }
      })
    }
  }
  try {
    const tags = await getPhotoLifeStage()
    assert.equal(requested.length, 1)
    assert.match(requested[0], /data\/photo_lifestage\.json$/)
    assert.deepEqual(tags.drive_pupa_1, ['p', 0.985, 'model'])
    assert.deepEqual(tags.drive_larva_1, ['l', 0.95, 'model'])
    assert.ok(Object.isFrozen(tags))
  } finally {
    globalThis.fetch = prevFetch
  }
})
