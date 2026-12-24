<script setup>
// Recorded | predicted sex on one boxed line (sexStrip in utils/sexPrediction.js).
defineProps({ strip: { type: Object, required: true } })
</script>

<template>
  <div class="sex-strip" :class="{ differs: strip.differs }" data-testid="sex-strip">
    <span class="sex-side"><span class="wg-tag wg-tag--recorded">Recorded</span><span class="sex-value">{{ strip.recorded.text }}</span></span>
    <span class="sex-side"><span class="wg-tag wg-tag--predicted">Predicted</span><span class="sex-value" :class="{ quiet: strip.predicted.state !== 'supported' }">{{ strip.predicted.text }}</span></span>
    <span v-if="strip.differs" class="wg-tag wg-tag--differs">Sex differs</span>
  </div>
</template>

<style scoped>
.sex-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 8px 10px; border: 1px solid var(--wg-card-border); border-radius: 6px; background: var(--wg-card); text-align: left; }
.sex-side { display: inline-flex; align-items: center; gap: 6px; }
.sex-value { color: var(--wg-text-strong); font-size: 0.875rem; font-weight: 600; white-space: nowrap; }
.sex-value.quiet { color: var(--wg-text-3); font-weight: 400; }
.sex-strip > .wg-tag--differs { margin-left: auto; }
</style>
