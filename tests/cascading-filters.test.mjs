import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ref, h, KeepAlive, nextTick, createRenderer } from 'vue/dist/vue.esm-bundler.js'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { createServer } from 'vite'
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

function createMiniRenderer() {
  function createNode(tag) {
    return {
      tag,
      props: {},
      style: {},
      options: [],
      value: '',
      children: [],
      parent: null,
      text: '',
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { top: 0 } }
    }
  }
  const { createApp } = createRenderer({
    patchProp(el, key, _prev, next) {
      el.props[key] = next
    },
    insert(child, parent, anchor) {
      if (child.parent) {
        const idx = child.parent.children.indexOf(child)
        if (idx >= 0) child.parent.children.splice(idx, 1)
      }
      child.parent = parent
      const anchorIdx = anchor ? parent.children.indexOf(anchor) : -1
      if (anchorIdx >= 0) parent.children.splice(anchorIdx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child.parent) return
      const idx = child.parent.children.indexOf(child)
      if (idx >= 0) child.parent.children.splice(idx, 1)
      child.parent = null
    },
    createElement: (tag) => createNode(tag),
    createText: (text) => ({ tag: '#text', text: String(text), children: [], parent: null, props: {} }),
    createComment: (text) => ({ tag: '#comment', text: String(text), children: [], parent: null, props: {} }),
    setText(node, text) { node.text = String(text) },
    setElementText(el, text) {
      el.children = text ? [{ tag: '#text', text: String(text), children: [], parent: el, props: {} }] : []
    },
    parentNode: (node) => node.parent,
    nextSibling(node) {
      if (!node.parent) return null
      const idx = node.parent.children.indexOf(node)
      return idx >= 0 ? node.parent.children[idx + 1] || null : null
    },
    querySelector: () => createNode('body')
  })

  function findAll(root, predicate, out = []) {
    if (predicate(root)) out.push(root)
    for (const c of root.children || []) findAll(c, predicate, out)
    return out
  }
  function textOf(node) {
    if (node.tag === '#text') return node.text
    return (node.children || []).map(textOf).join('')
  }
  return { createApp, createNode, findAll, textOf }
}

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

test('shared gallery shell, SexFilterSelect, and tab SFCs compile both scripts and templates cleanly', () => {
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
    const compiledScript = compileScript(descriptor, { id: file })
    const compiledTpl = compileTemplate({
      source: descriptor.template.content,
      filename: file,
      id: file,
      compilerOptions: { bindingMetadata: compiledScript.bindings }
    })
    assert.equal(compiledTpl.errors.length, 0, `${file} template compile errors: ${compiledTpl.errors.join('; ')}`)
  }

  for (const tab of ['src/components/CollectionTab.vue', 'src/components/InsectaryTab.vue', 'src/components/CrisprTab.vue']) {
    const src = readFileSync(tab, 'utf8')
    assert.doesNotMatch(src, /const getUnique\b/, `${tab} should use useCascadingFilters instead of local getUnique`)
    assert.match(src, /<GalleryTabShell/, `${tab} should use GalleryTabShell`)
    assert.match(src, /<SexFilterSelect/, `${tab} should use SexFilterSelect`)
  }
})

test('mounted GalleryTabShell, SexFilterSelect, and CollectionTab pass dev-mode prop validation with 0 warnings across URL restore, sex filter, Show Photos, and Load More', async () => {
  // Stub only browser-only leaf components (PhotoCard/vue-multiselect) so real CollectionTab,
  // GalleryTabShell, SexFilterSelect, PhotoGrid, useGalleryTab, useCascadingFilters, and useShareView run end-to-end.
  const stubPlugin = {
    name: 'test-client-vue-and-stubs',
    enforce: 'pre',
    resolveId(source) {
      if (source === './PhotoCard.vue' || source.endsWith('/PhotoCard.vue')) return '\0stub:PhotoCard'
      if (source === 'vue-multiselect') return '\0stub:VueMultiselect'
      return null
    },
    load(id) {
      if (id === '\0stub:PhotoCard') {
        return `
          import { h } from 'vue'
          export default {
            name: 'PhotoCardStub',
            props: ['item', 'side'],
            render() { return h('div', { class: 'photo-card-stub', 'data-cam': this.item?.CAM_ID }, this.item?.CAM_ID) }
          }
        `
      }
      if (id === '\0stub:VueMultiselect') {
        return `
          import { h } from 'vue'
          export default {
            name: 'VueMultiselectStub',
            props: ['id', 'modelValue', 'options', 'placeholder', 'multiple', 'closeOnSelect', 'searchable', 'showLabels'],
            emits: ['update:model-value'],
            render() { return h('div', { class: 'multiselect-stub', 'data-id': this.id }) }
          }
        `
      }
      // Compile real project SFCs in client mode (ssr: false) so createRenderer mounts real
      // client render functions, DOM event listeners, KeepAlive hooks, and dev prop validation.
      if (id.endsWith('.vue') && !id.includes('node_modules')) {
        const src = readFileSync(id, 'utf8')
        const { descriptor } = parse(src, { filename: id })
        const compiled = compileScript(descriptor, {
          id,
          inlineTemplate: true,
          templateOptions: { ssr: false }
        })
        return compiled.content
      }
      return null
    }
  }

  // Build 205 fixture collection rows (202 female Nymphalidae Mechanitis polymnia + 3 male Heliconius erato)
  const fixtureRows = [
    ...Array.from({ length: 202 }, (_, i) => ({
      CAM_ID: `CAMF${String(i + 1).padStart(4, '0')}`,
      Family: 'Nymphalidae',
      Subfamily: 'Danainae',
      Tribe: 'Ithomiini',
      Species: 'Mechanitis polymnia',
      Subspecies_Form: 'chimborazona',
      ID_status: 'Confirmed',
      Sex: 'female',
      URLd: `https://example.org/f${i}.jpg`
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      CAM_ID: `CAMM${String(i + 1).padStart(4, '0')}`,
      Family: 'Nymphalidae',
      Subfamily: 'Heliconiinae',
      Tribe: 'Heliconiini',
      Species: 'Heliconius erato',
      Subspecies_Form: 'lativitta',
      ID_status: 'Confirmed',
      Sex: 'male',
      URLd: `https://example.org/m${i}.jpg`
    }))
  ]

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevFetch = globalThis.fetch
  const listeners = new Map()
  const historyState = { href: 'https://example.org/Shiny_Ikiam_Wings_Gallery/collection?family=Nymphalidae&species=Mechanitis+polymnia&sex=female&columns=2' }
  const syncLocation = () => {
    const u = new URL(historyState.href)
    globalThis.window.location = { href: u.href, pathname: u.pathname, search: u.search }
  }
  globalThis.document = { querySelector: () => null }
  globalThis.window = {
    location: null,
    scrollY: 0,
    scrollTo() {},
    matchMedia: () => ({ matches: false }),
    history: {
      state: null,
      replaceState(_st, _t, url) {
        historyState.href = new URL(url, historyState.href).href
        syncLocation()
      }
    },
    addEventListener(ev, fn) { listeners.set(ev, fn) },
    removeEventListener(ev) { listeners.delete(ev) }
  }
  syncLocation()
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => fixtureRows })

  const vite = await createServer({
    configFile: false,
    base: '/Shiny_Ikiam_Wings_Gallery/',
    mode: 'development',
    plugins: [stubPlugin],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })

  try {
    const [shellMod, sexMod, collectionMod] = await Promise.all([
      vite.ssrLoadModule('/src/components/GalleryTabShell.vue'),
      vite.ssrLoadModule('/src/components/SexFilterSelect.vue'),
      vite.ssrLoadModule('/src/components/CollectionTab.vue')
    ])

    const { createApp, createNode, findAll, textOf } = createMiniRenderer()

    // 1. Direct GalleryTabShell + SexFilterSelect dev-mode prop check with 'Auto' and '2'
    const shellWarnings = []
    const shellCols = ref('Auto')
    const shellSex = ref('male and female')
    let showClicks = 0
    let loadMoreClicks = 0
    const shellRoot = createNode('root')
    const shellApp = createApp({
      render: () => h(shellMod.default, {
        shareUrl: () => 'https://example.org/test',
        side: 'both',
        columns: shellCols.value,
        isFiltered: true,
        items: fixtureRows.slice(0, 2),
        totalCount: 10,
        hasMore: true,
        onShowPhotos: () => { showClicks++ },
        onLoadMore: () => { loadMoreClicks++ }
      }, {
        filters: () => h(sexMod.default, {
          id: 'test-sex',
          modelValue: shellSex.value,
          'onUpdate:modelValue': (v) => { shellSex.value = v }
        }),
        errors: () => h('div', { class: 'slot-err' }, 'err')
      })
    })
    shellApp.config.warnHandler = (msg) => shellWarnings.push(msg)
    shellApp.mount(shellRoot)
    await nextTick()

    assert.equal(shellWarnings.length, 0, `unexpected Vue warnings on Auto: ${shellWarnings.join(' | ')}`)
    const gridEl = findAll(shellRoot, n => typeof n.props.class === 'string' && n.props.class.includes('custom-grid'))[0]
    assert.ok(gridEl.props.class.includes('cols-Auto'), 'PhotoGrid receives Auto columns')

    shellCols.value = '2'
    await nextTick()
    assert.equal(shellWarnings.length, 0, `unexpected Vue warnings on '2': ${shellWarnings.join(' | ')}`)
    assert.ok(gridEl.props.class.includes('cols-2'), 'PhotoGrid receives "2" columns')

    const selectEl = findAll(shellRoot, n => n.tag === 'select' && n.props.id === 'test-sex')[0]
    assert.deepEqual(
      findAll(selectEl, n => n.tag === 'option').map(textOf),
      ['male and female', 'male', 'female']
    )
    selectEl.props.onChange({ target: { value: 'male' } })
    await nextTick()
    assert.equal(shellSex.value, 'male', 'SexFilterSelect emits update:modelValue')

    const showBtn = findAll(shellRoot, n => n.tag === 'button' && textOf(n).trim() === 'Show Photos')[0]
    showBtn.props.onClick()
    assert.equal(showClicks, 1)
    const loadMoreBtn = findAll(shellRoot, n => n.tag === 'button' && textOf(n).trim() === 'Load More')[0]
    loadMoreBtn.props.onClick()
    assert.equal(loadMoreClicks, 1)
    assert.equal(findAll(shellRoot, n => n.props.class === 'slot-err').length, 1)
    shellApp.unmount()

    // 2. Real CollectionTab mounted in KeepAlive: restores parent+child+sex+columns from URL,
    //    paginates 200 -> 202 via Load More, then changes sex and re-applies filters.
    const colWarnings = []
    const colRoot = createNode('root')
    const colApp = createApp({
      render: () => h(KeepAlive, null, { default: () => h(collectionMod.default) })
    })
    colApp.config.warnHandler = (msg) => colWarnings.push(msg)
    colApp.mount(colRoot)

    // Allow async dataset fetch + useShareView restore + apply to settle
    await new Promise(r => setTimeout(r, 20))
    await nextTick()

    assert.equal(colWarnings.length, 0, `unexpected Vue warnings in CollectionTab: ${colWarnings.join(' | ')}`)
    const colGrid = findAll(colRoot, n => typeof n.props.class === 'string' && n.props.class.includes('custom-grid'))[0]
    assert.ok(colGrid, 'CollectionTab rendered PhotoGrid after URL restore')
    assert.ok(colGrid.props.class.includes('cols-2'), 'URL-restored columns="2" reached PhotoGrid')

    const cardsPage1 = findAll(colRoot, n => n.props.class === 'photo-card-stub')
    assert.equal(cardsPage1.length, 200, 'first page renders 200 restored female Nymphalidae Mechanitis polymnia rows')
    assert.ok(cardsPage1.every(c => c.props['data-cam'].startsWith('CAMF')))

    // Trigger Load More -> remaining 2 female rows appear (202 total)
    const colLoadMore = findAll(colRoot, n => n.tag === 'button' && textOf(n).trim() === 'Load More')[0]
    assert.ok(colLoadMore, 'Load More button rendered when totalCount > 200')
    colLoadMore.props.onClick()
    await nextTick()
    assert.equal(findAll(colRoot, n => n.props.class === 'photo-card-stub').length, 202)
    assert.equal(findAll(colRoot, n => n.tag === 'button' && textOf(n).trim() === 'Load More').length, 0)

    // Switch Sex to male (still filtered to Mechanitis polymnia -> 0 male rows) and click Show Photos
    const colSex = findAll(colRoot, n => n.tag === 'select' && n.props.id === 'col-sex')[0]
    colSex.props.onChange({ target: { value: 'male' } })
    await nextTick()
    const colShowBtn = findAll(colRoot, n => n.tag === 'button' && textOf(n).trim() === 'Show Photos')[0]
    await colShowBtn.props.onClick()
    await nextTick()
    assert.equal(findAll(colRoot, n => n.props.class === 'photo-card-stub').length, 0)
    assert.equal(colWarnings.length, 0, `unexpected Vue warnings after interaction: ${colWarnings.join(' | ')}`)
    colApp.unmount()
  } finally {
    await vite.close()
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    globalThis.fetch = prevFetch
  }
})
