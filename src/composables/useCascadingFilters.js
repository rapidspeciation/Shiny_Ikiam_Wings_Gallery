import { computed, watch } from 'vue'

/**
 * Extract sorted unique non-empty, non-"NA" values for a field from a dataset array.
 *
 * @param {Array<Record<string, any>>} data
 * @param {string} field
 * @returns {string[]}
 */
export function getUniqueValues(data, field) {
  if (!Array.isArray(data) || !field) return []
  const set = new Set()
  for (const item of data) {
    const val = item?.[field]
    if (val && val !== 'NA') set.add(val)
  }
  return Array.from(set).sort()
}

/**
 * Check whether a single item matches one filter value.
 *
 * @param {any} itemValue
 * @param {any} filterValue
 * @param {{ multiple?: boolean }} [options]
 * @returns {boolean}
 */
export function matchesFilterValue(itemValue, filterValue, { multiple = false } = {}) {
  if (multiple) {
    return !Array.isArray(filterValue) || filterValue.length === 0 || filterValue.includes(itemValue)
  }
  return !filterValue || itemValue === filterValue
}

/**
 * Check whether a filter value is currently active (non-empty).
 *
 * @param {any} filterValue
 * @param {boolean} [multiple=false]
 * @returns {boolean}
 */
export function hasActiveFilterValue(filterValue, multiple = false) {
  return multiple ? Array.isArray(filterValue) && filterValue.length > 0 : Boolean(filterValue)
}

/**
 * Compute option lists for a set of cascading filter levels from raw records.
 *
 * Each level descriptor supports:
 * - `key`: property name in `filterValues`
 * - `field`: property name on each record in `data`
 * - `multiple`: whether the filter holds an array of selected values
 * - `dependsOn`: ancestor level keys that narrow this level's options
 * - `fallbackDependsOn`: ancestor level keys used ONLY when none of `dependsOn` are active
 *   (matches CollectionTab subspecies behavior: filter by selected species when chosen,
 *   otherwise fall back to family/subfamily/tribe)
 * - `resets`: descendant level keys cleared synchronously when this level changes
 *
 * @param {Array<Record<string, any>>} data
 * @param {Record<string, any>} filterValues
 * @param {Array<object>} levels
 * @param {string} targetKey
 * @returns {string[]}
 */
export function computeLevelOptions(data, filterValues, levels, targetKey) {
  const byKey = new Map(levels.map(level => [level.key, level]))
  const target = byKey.get(targetKey)
  if (!target || !Array.isArray(data)) return []

  const primaryKeys = target.dependsOn || []
  const hasPrimarySelection = primaryKeys.some(depKey => {
    const dep = byKey.get(depKey)
    return dep && hasActiveFilterValue(filterValues?.[depKey], dep.multiple)
  })

  const activeDeps = hasPrimarySelection
    ? primaryKeys
    : [...primaryKeys, ...(target.fallbackDependsOn || [])]

  let subset = data
  for (const depKey of activeDeps) {
    const dep = byKey.get(depKey)
    if (!dep) continue
    const val = filterValues?.[depKey]
    if (!hasActiveFilterValue(val, dep.multiple)) continue
    subset = subset.filter(item => matchesFilterValue(item?.[dep.field], val, { multiple: dep.multiple }))
  }

  return getUniqueValues(subset, target.field)
}

/**
 * Test whether a record matches all configured cascading filter levels.
 *
 * @param {Record<string, any>} item
 * @param {Record<string, any>} filterValues
 * @param {Array<object>} levels
 * @returns {boolean}
 */
export function matchesCascadingFilters(item, filterValues, levels) {
  for (const level of levels) {
    if (!matchesFilterValue(item?.[level.field], filterValues?.[level.key], { multiple: level.multiple })) {
      return false
    }
  }
  return true
}

/**
 * Reactive cascading filter options and synchronous reset watchers for gallery tabs.
 *
 * Reset watchers use `{ flush: 'sync' }` so URL/history restoration (`useShareView`),
 * which writes keys in parent-to-child order, clears stale descendants immediately
 * before child keys are restored.
 *
 * @param {import('vue').Ref<Array<Record<string, any>>>} rawData
 * @param {import('vue').Ref<Record<string, any>>} filters
 * @param {Array<object>} levels
 */
export function useCascadingFilters(rawData, filters, levels) {
  const byKey = new Map(levels.map(level => [level.key, level]))
  const options = {}

  for (const level of levels) {
    options[level.key] = computed(() =>
      computeLevelOptions(rawData.value, filters.value, levels, level.key)
    )

    if (Array.isArray(level.resets) && level.resets.length > 0) {
      watch(
        () => filters.value[level.key],
        () => {
          for (const resetKey of level.resets) {
            const target = byKey.get(resetKey)
            filters.value[resetKey] = target?.multiple ? [] : null
          }
        },
        { flush: 'sync' }
      )
    }
  }

  const matchesItem = (item) => matchesCascadingFilters(item, filters.value, levels)

  return { options, matchesItem }
}
