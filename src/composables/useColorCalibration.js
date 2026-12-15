import { ref, shallowRef, reactive } from 'vue'
import { loadColorLuts, boxKeyFromName } from './useCurationData.js'
import { decodeWireEntryToSvgTables, filterIdForKey } from '../utils/colorCalibration.js'

// Module-wide lazy color calibration registry.
// Fetches public/data/color_luts.json ONLY when calibrateColors turns ON,
// keeps the raw map in shallowRef (never proxied), caches decoded SVG tableValues
// in a bounded Map, and mounts only ref-counted near-viewport/lightbox <filter> nodes.
const MAX_TABLE_CACHE = 400

const lutMap = shallowRef(null)
const lutStatus = ref('idle') // idle | loading | ready | empty | error
const activeDefs = reactive({}) // filterId -> { id, r, g, b }
const refCounts = new Map()
const tableCache = new Map()

export function ensureColorLuts(loader = loadColorLuts) {
  if (['loading', 'ready', 'empty'].includes(lutStatus.value)) return
  lutStatus.value = 'loading'
  Promise.resolve()
    .then(() => loader())
    .then(map => {
      const normalized = map && typeof map === 'object' ? map : {}
      lutMap.value = normalized
      lutStatus.value = Object.keys(normalized).length ? 'ready' : 'empty'
    })
    .catch(() => {
      lutMap.value = {}
      lutStatus.value = 'error'
    })
}

function lookupEntry(map, name) {
  const key = boxKeyFromName(name)
  if (!map || !key) return null
  const raw = map[key] || map[key.toUpperCase()] || map[key.toLowerCase()]
  if (!raw) return null
  return { raw, key }
}

function getTablesForEntry(entry) {
  if (tableCache.has(entry.key)) {
    const hit = tableCache.get(entry.key)
    // Refresh insertion order for LRU eviction
    tableCache.delete(entry.key)
    tableCache.set(entry.key, hit)
    return hit
  }
  const tables = decodeWireEntryToSvgTables(entry.raw)
  if (!tables) return null
  if (tableCache.size >= MAX_TABLE_CACHE) {
    const oldest = tableCache.keys().next().value
    if (oldest !== undefined) tableCache.delete(oldest)
  }
  tableCache.set(entry.key, tables)
  return tables
}

export function retainColorFilter(name) {
  const entry = lookupEntry(lutMap.value, name)
  if (!entry) return null
  const tables = getTablesForEntry(entry)
  if (!tables) return null
  const id = filterIdForKey(entry.key)
  const prev = refCounts.get(id) || 0
  refCounts.set(id, prev + 1)
  if (prev === 0) {
    activeDefs[id] = { id, r: tables.r, g: tables.g, b: tables.b }
  }
  return id
}

export function releaseColorFilter(id) {
  if (!id) return
  const next = (refCounts.get(id) || 0) - 1
  if (next <= 0) {
    refCounts.delete(id)
    delete activeDefs[id]
  } else {
    refCounts.set(id, next)
  }
}

export function resetColorCalibrationForTest(mockMap = null) {
  for (const key of Object.keys(activeDefs)) delete activeDefs[key]
  refCounts.clear()
  tableCache.clear()
  if (mockMap === null) {
    lutMap.value = null
    lutStatus.value = 'idle'
  } else {
    lutMap.value = mockMap
    lutStatus.value = Object.keys(mockMap).length ? 'ready' : 'empty'
  }
}

export function useColorCalibration() {
  return { lutMap, lutStatus, activeDefs, ensureColorLuts, retainColorFilter, releaseColorFilter }
}
