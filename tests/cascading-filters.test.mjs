import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'
import {
  getUniqueValues,
  matchesFilterValue,
  computeLevelOptions,
  matchesCascadingFilters,
  useCascadingFilters
} from '../src/composables/useCascadingFilters.js'

const SAMPLE_COLLECTION = [
  { Family: 'Nymphalidae', Subfamily: 'Danainae', Tribe: 'Ithomiini', Species: 'Mechanitis polymnia', Subspecies_Form: 'chimborazona', ID_status: 'Confirmed', Sex: 'male' },
  { Family: 'Nymphalidae', Subfamily: 'Danainae', Tribe: 'Ithomiini', Species: 'Mechanitis messenoides', Subspecies_Form: 'deceptus', ID_status: 'Pending', Sex: 'female' },
  { Family: 'Nymphalidae', Subfamily: 'Heliconiinae', Tribe: 'Heliconiini', Species: 'Heliconius erato', Subspecies_Form: 'lativitta', ID_status: 'Confirmed', Sex: 'male' },
  { Family: 'Papilionidae', Subfamily: 'Papilioninae', Tribe: 'Papilionini', Species: 'Papilio thoas', Subspecies_Form: 'NA', ID_status: '', Sex: 'female' },
  { Family: 'NA', Subfamily: null, Tribe: undefined, Species: 'Mechanitis polymnia', Subspecies_Form: 'chimborazona', ID_status: 'Confirmed', Sex: 'male' }
]

const COLLECTION_LEVELS = [
  { key: 'family', field: 'Family', resets: ['subfamily', 'tribe', 'species', 'subspecies'] },
  { key: 'subfamily', field: 'Subfamily', dependsOn: ['family'], resets: ['tribe', 'species', 'subspecies'] },
  { key: 'tribe', field: 'Tribe', dependsOn: ['family', 'subfamily'], resets: ['species', 'subspecies'] },
  { key: 'species', field: 'Species', dependsOn: ['family', 'subfamily', 'tribe'], multiple: true },
  {
    key: 'subspecies',
    field: 'Subspecies_Form',
    dependsOn: ['species'],
    fallbackDependsOn: ['family', 'subfamily', 'tribe'],
    multiple: true
  },
  { key: 'idStatus', field: 'ID_status', multiple: true }
]

test('getUniqueValues extracts sorted unique non-empty non-NA values', () => {
  assert.deepEqual(getUniqueValues(SAMPLE_COLLECTION, 'Family'), ['Nymphalidae', 'Papilionidae'])
  assert.deepEqual(getUniqueValues(SAMPLE_COLLECTION, 'Subspecies_Form'), ['chimborazona', 'deceptus', 'lativitta'])
  assert.deepEqual(getUniqueValues(SAMPLE_COLLECTION, 'ID_status'), ['Confirmed', 'Pending'])
  assert.deepEqual(getUniqueValues([], 'Family'), [])
  assert.deepEqual(getUniqueValues(null, 'Family'), [])
})

test('matchesFilterValue handles single and multi-select filter semantics', () => {
  assert.equal(matchesFilterValue('Nymphalidae', null), true)
  assert.equal(matchesFilterValue('Nymphalidae', 'Nymphalidae'), true)
  assert.equal(matchesFilterValue('Nymphalidae', 'Papilionidae'), false)
  assert.equal(matchesFilterValue('Heliconius erato', [], { multiple: true }), true)
  assert.equal(matchesFilterValue('Heliconius erato', ['Heliconius erato', 'Papilio thoas'], { multiple: true }), true)
  assert.equal(matchesFilterValue('Mechanitis polymnia', ['Heliconius erato'], { multiple: true }), false)
})

test('computeLevelOptions cascades parent selections and preserves species-overrides-ancestors fallback for subspecies', () => {
  const empty = { family: null, subfamily: null, tribe: null, species: [], subspecies: [], idStatus: [] }
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, empty, COLLECTION_LEVELS, 'family'), ['Nymphalidae', 'Papilionidae'])
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, empty, COLLECTION_LEVELS, 'subspecies'), ['chimborazona', 'deceptus', 'lativitta'])

  const byFamily = { ...empty, family: 'Nymphalidae' }
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, byFamily, COLLECTION_LEVELS, 'subfamily'), ['Danainae', 'Heliconiinae'])
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, byFamily, COLLECTION_LEVELS, 'species'), ['Heliconius erato', 'Mechanitis messenoides', 'Mechanitis polymnia'])

  const bySubfamily = { ...byFamily, subfamily: 'Danainae' }
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, bySubfamily, COLLECTION_LEVELS, 'tribe'), ['Ithomiini'])
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, bySubfamily, COLLECTION_LEVELS, 'subspecies'), ['chimborazona', 'deceptus'])

  // When species is explicitly picked, subspecies filters by species rather than family/subfamily/tribe
  const bySpecies = { ...empty, family: 'Papilionidae', species: ['Mechanitis polymnia'] }
  assert.deepEqual(computeLevelOptions(SAMPLE_COLLECTION, bySpecies, COLLECTION_LEVELS, 'subspecies'), ['chimborazona'])
})

test('useCascadingFilters resets descendants synchronously for URL restoration and filters items accurately', () => {
  const rawData = ref(SAMPLE_COLLECTION)
  const filters = ref({
    family: 'Nymphalidae',
    subfamily: 'Danainae',
    tribe: 'Ithomiini',
    species: ['Mechanitis polymnia'],
    subspecies: ['chimborazona'],
    idStatus: ['Confirmed']
  })

  const { options, matchesItem } = useCascadingFilters(rawData, filters, COLLECTION_LEVELS)

  assert.deepEqual(options.tribe.value, ['Ithomiini'])
  assert.deepEqual(options.subspecies.value, ['chimborazona'])
  assert.deepEqual(SAMPLE_COLLECTION.filter(matchesItem).map(r => r.Species), ['Mechanitis polymnia'])

  // Changing family clears subfamily/tribe/species/subspecies synchronously, while leaving independent idStatus intact
  filters.value.family = 'Papilionidae'
  assert.equal(filters.value.subfamily, null)
  assert.equal(filters.value.tribe, null)
  assert.deepEqual(filters.value.species, [])
  assert.deepEqual(filters.value.subspecies, [])
  assert.deepEqual(filters.value.idStatus, ['Confirmed'])

  // Simulating useShareView parent-to-child restoration order works without clobbering child keys
  const restored = {
    family: 'Nymphalidae',
    subfamily: 'Heliconiinae',
    tribe: 'Heliconiini',
    species: ['Heliconius erato'],
    subspecies: ['lativitta'],
    idStatus: []
  }
  for (const key of Object.keys(filters.value)) filters.value[key] = restored[key]
  assert.deepEqual(filters.value, restored)
  assert.deepEqual(SAMPLE_COLLECTION.filter(matchesItem).map(r => r.Subspecies_Form), ['lativitta'])
  assert.equal(matchesCascadingFilters(SAMPLE_COLLECTION[2], restored, COLLECTION_LEVELS), true)
  assert.equal(matchesCascadingFilters(SAMPLE_COLLECTION[0], restored, COLLECTION_LEVELS), false)
})

test('Insectary cascading levels narrow subspecies and insectaryId correctly', () => {
  const rows = [
    { Species: 'Heliconius erato', Subspecies_Form: 'lativitta', Insectary_ID: 'INS-1' },
    { Species: 'Heliconius erato', Subspecies_Form: 'cyrbia', Insectary_ID: 'INS-2' },
    { Species: 'Mechanitis polymnia', Subspecies_Form: 'chimborazona', Insectary_ID: 'INS-3' }
  ]
  const levels = [
    { key: 'species', field: 'Species', multiple: true },
    { key: 'subspecies', field: 'Subspecies_Form', dependsOn: ['species'], multiple: true },
    { key: 'insectaryId', field: 'Insectary_ID', dependsOn: ['species', 'subspecies'] }
  ]
  const rawData = ref(rows)
  const filters = ref({ species: ['Heliconius erato'], subspecies: [], insectaryId: null })
  const { options, matchesItem } = useCascadingFilters(rawData, filters, levels)

  assert.deepEqual(options.subspecies.value, ['cyrbia', 'lativitta'])
  assert.deepEqual(options.insectaryId.value, ['INS-1', 'INS-2'])

  filters.value.subspecies = ['cyrbia']
  assert.deepEqual(options.insectaryId.value, ['INS-2'])
  assert.deepEqual(rows.filter(matchesItem).map(r => r.Insectary_ID), ['INS-2'])
})

test('shared gallery shell and tab SFCs compile cleanly without duplicated getUnique helpers', () => {
  const components = [
    'src/components/GalleryTabShell.vue',
    'src/components/SexFilterSelect.vue',
    'src/components/CollectionTab.vue',
    'src/components/InsectaryTab.vue',
    'src/components/CrisprTab.vue',
    'src/components/SearchTab.vue'
  ]
  for (const file of components) {
    const src = readFileSync(file, 'utf8')
    const { descriptor, errors } = parse(src, { filename: file })
    assert.equal(errors.length, 0, `${file} parse errors`)
    compileScript(descriptor, { id: file })
  }

  for (const tab of ['src/components/CollectionTab.vue', 'src/components/InsectaryTab.vue', 'src/components/CrisprTab.vue']) {
    const src = readFileSync(tab, 'utf8')
    assert.doesNotMatch(src, /const getUnique\b/, `${tab} should use useCascadingFilters instead of local getUnique`)
    assert.match(src, /<GalleryTabShell/, `${tab} should use GalleryTabShell`)
    assert.match(src, /<SexFilterSelect/, `${tab} should use SexFilterSelect`)
  }
})
