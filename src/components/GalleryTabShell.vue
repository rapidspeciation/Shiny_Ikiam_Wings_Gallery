<script setup>
import ShareViewButton from './ShareViewButton.vue'
import PhotoGrid from './PhotoGrid.vue'

defineProps({
  shareUrl: { type: Function, required: true },
  buttonLabel: { type: String, default: 'Show Photos' },
  queryCount: { type: Number, default: 0 },
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
  isFiltered: { type: Boolean, default: false },
  items: { type: Array, default: () => [] },
  totalCount: { type: Number, default: 0 },
  hasMore: { type: Boolean, default: false },
  side: { type: String, required: true },
  stage: { type: String, default: 'All' },
  columns: { type: [String, Number], default: 'Auto' }
})

const emit = defineEmits(['show-photos', 'load-more'])
</script>

<template>
  <div>
    <!-- Filters -->
    <div class="row g-3 mb-4">
      <slot name="filters" />
    </div>

    <!-- Action -->
    <div class="mb-4 text-center">
      <button class="btn btn-primary px-5 fw-bold" @click="emit('show-photos')">{{ buttonLabel }}</button>
      <ShareViewButton class="ms-2" :get-url="shareUrl" />
      <slot name="errors" />
    </div>

    <!-- Grid -->
    <PhotoGrid
      :scroll-key="queryCount"
      :loading="loading"
      :error="error"
      :isFiltered="isFiltered"
      :items="items"
      :totalCount="totalCount"
      :hasMore="hasMore"
      :side="side"
      :stage="stage"
      :columns="columns"
      @loadMore="emit('load-more')"
    />
  </div>
</template>
