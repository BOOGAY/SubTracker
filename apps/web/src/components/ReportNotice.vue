<template>
  <div v-if="failed || missing || report?.rateIsStale" class="report-notice">
    <n-alert v-if="failed" type="error">
      {{ report ? t('statistics.refreshFailed') : t('common.errors.requestFailed') }}
      <n-button size="small" :loading="refreshing" @click="$emit('retry')">{{ t('common.actions.refresh') }}</n-button>
    </n-alert>
    <n-alert v-if="report && (missing || report.rateIsStale)" type="warning">
      <div v-if="missing">{{ t('statistics.missingRates', { currencies: missing, baseCurrency: report.baseCurrency }) }}</div>
      <div v-if="report.rateIsStale">{{ t('statistics.retainedRates') }}</div>
      <div v-if="unpriced">{{ t('statistics.unpricedTags', { names: unpriced }) }}</div>
      <router-link to="/settings">{{ t('settings.page.title') }}</router-link>
    </n-alert>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { NAlert, NButton } from 'naive-ui'
import type { ReportPricing } from '@subtracker/shared'
import { t } from '@/locales'

const props = defineProps<{ report?: ReportPricing; failed: boolean; refreshing: boolean }>()
defineEmits<{ retry: [] }>()
const missing = computed(() => props.report?.missingCurrencies?.join(', '))
const unpriced = computed(() => props.report?.unpricedTagBudgets?.map(tag => tag.name).join(', '))
</script>

<style scoped>
.report-notice {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}
</style>
