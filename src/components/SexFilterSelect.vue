<script setup>
defineProps({
  id: { type: String, required: true },
  modelValue: { type: String, default: 'male and female' }
})

const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <div>
    <label class="form-label small fw-bold" :for="id">Sex</label>
    <select
      :id="id"
      class="form-select"
      :value="modelValue"
      @change="emit('update:modelValue', $event.target.value)"
    >
      <option>male and female</option>
      <option>male</option>
      <option>female</option>
    </select>
  </div>
</template>
