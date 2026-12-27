<template>
  <component :is="VChart" :option="option" autoresize class="chart-view" />
</template>

<script setup lang="ts">
import { defineAsyncComponent } from 'vue'

const VChart = defineAsyncComponent(() => import('./chart-renderer'))

defineProps<{ option: Record<string, unknown> }>()
</script>

<style scoped>
.chart-view {
  width: 100%;
  height: 320px;
}

@media (max-width: 900px) {
  .chart-view {
    height: 260px;
  }
}
</style>
