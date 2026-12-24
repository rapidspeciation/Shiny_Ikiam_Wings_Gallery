<script setup>
// Recorded and predicted sex in two equal columns (sexStrip in utils/sexPrediction.js).
defineProps({ strip: { type: Object, required: true } })
</script>

<template>
  <section class="sex-strip" aria-label="Sex" data-testid="sex-strip" :aria-busy="strip.predicted.state === 'loading' || undefined">
    <div class="sex-head">
      <span class="sex-title" aria-hidden="true">Sex</span>
      <span v-if="strip.differs" class="wg-tag wg-tag--differs">Sex differs</span>
    </div>
    <div class="sex-columns">
      <span class="sex-side"><span class="wg-tag wg-tag--recorded">Recorded</span><span class="sex-value">{{ strip.recorded.text }}</span></span>
      <span class="sex-side"><span class="wg-tag wg-tag--predicted">Predicted</span><span class="sex-value" :class="{ quiet: strip.predicted.state !== 'supported' }">{{ strip.predicted.text }}</span></span>
    </div>
  </section>
</template>

<style scoped>
.sex-strip { padding: 6px 10px 8px; border: 1px solid var(--wg-card-border); border-radius: 6px; background: var(--wg-card); text-align: left; }
.sex-head { display: flex; align-items: center; justify-content: space-between; min-height: 24px; }
.sex-title { color: var(--wg-text-strong); font-size: 0.875rem; font-weight: 700; }
.sex-columns { display: grid; grid-template-columns: 1fr 1fr; padding-top: 6px; border-top: 1px solid var(--wg-line); }
.sex-side { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; }
.sex-side + .sex-side { padding-left: 10px; border-left: 1px solid var(--wg-line-strong); }
.sex-side .wg-tag { padding: 0 5px; }
.sex-value { color: var(--wg-text-strong); font-size: 0.875rem; font-weight: 600; line-height: 1.35; white-space: nowrap; }
.sex-value.quiet { color: var(--wg-text-3); font-weight: 400; }
@media (max-width: 575.98px) { .sex-strip { padding: 2px 10px 5px; } .sex-columns { padding-top: 4px; } }
</style>
