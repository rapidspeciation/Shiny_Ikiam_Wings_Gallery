<script setup>
// The record's other facts, boxed. Only the ones that exist.
import { computed } from 'vue'
const props = defineProps({ item: { type: Object, required: true } })
const known = (v) => (typeof v === 'string' && v.trim() && !['NA', 'None', 'NOT_FOUND', 'NOT_COLLECTED'].includes(v.trim()) ? v.trim() : '')
const facts = computed(() => [
  ['Date', known(props.item.Preservation_date_formatted)],
  ['Andes', known(props.item.Side_Andes)],
  ['Insectary ID', known(props.item.Insectary_ID)],
  ['Mutant', known(props.item.Mutant)]
].filter(([, value]) => value))
</script>

<template>
  <dl v-if="facts.length" class="spec-facts">
    <div v-for="[name, value] in facts" :key="name"><dt>{{ name }}</dt><dd>{{ value }}</dd></div>
  </dl>
</template>

<style scoped>
.spec-facts { display: flex; flex-wrap: wrap; gap: 2px 20px; margin: 0; padding: 6px 10px; border: 1px solid var(--wg-card-border); border-radius: 6px; background: var(--wg-card); font-size: 0.8125rem; }
.spec-facts > div { display: flex; gap: 6px; }
.spec-facts dt { color: var(--wg-text-3); font-weight: 400; }
.spec-facts dd { margin: 0; color: var(--wg-text-strong); font-weight: 600; }
</style>
