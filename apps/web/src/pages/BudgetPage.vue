<template>
  <div>
    <page-header
      :title="t('budgets.page.title')"
      :subtitle="t('budgets.page.subtitle')"
      :icon="walletOutline"
      icon-background="linear-gradient(135deg, #f59e0b 0%, #ea580c 100%)"
    />

    <report-notice :report="budgetStats" :failed="isError" :refreshing="isFetching" @retry="refetch()" />

    <n-grid v-if="budgetStats" :cols="gridCols" :x-gap="12" :y-gap="12">
      <n-grid-item>
        <n-card :title="t('budgets.sections.monthlyBudgetUsage')">
          <template v-if="budgetStats.budgetSummary?.monthly.budget">
            <div class="budget-progress-row">
              <n-progress
                type="line"
                :percentage="budgetBarPercentage(budgetStats.budgetSummary.monthly.ratio)"
                :status="progressStatus(budgetStats.budgetSummary.monthly.status)"
                :show-indicator="false"
              />
              <span class="budget-progress-value" :class="progressValueClass(budgetStats.budgetSummary.monthly.status)">
                {{ formatBudgetUsage(budgetStats.budgetSummary.monthly.ratio) }}
              </span>
            </div>
            <div class="budget-meta">
              {{ t('budgets.labels.usedPrefix') }}
              <span :class="usedValueClass(budgetStats.budgetSummary.monthly.status)">
                {{ formatMoney(budgetStats.budgetSummary.monthly.spent, baseCurrency) }}
              </span>
              {{ t('budgets.labels.budgetPrefix') }} {{ formatMoney(budgetStats.budgetSummary.monthly.budget ?? 0, baseCurrency) }}
            </div>
          </template>
          <n-empty v-else :description="t(budgetStats.monthlyBudgetBase ? 'statistics.waitingForRates' : 'budgets.empty.noMonthlyBudget')" />
        </n-card>
      </n-grid-item>

      <n-grid-item>
        <n-card :title="t('budgets.sections.yearlyBudgetUsage')">
          <template v-if="budgetStats.budgetSummary?.yearly.budget">
            <div class="budget-progress-row">
              <n-progress
                type="line"
                :percentage="budgetBarPercentage(budgetStats.budgetSummary.yearly.ratio)"
                :status="progressStatus(budgetStats.budgetSummary.yearly.status)"
                :show-indicator="false"
              />
              <span class="budget-progress-value" :class="progressValueClass(budgetStats.budgetSummary.yearly.status)">
                {{ formatBudgetUsage(budgetStats.budgetSummary.yearly.ratio) }}
              </span>
            </div>
            <div class="budget-meta">
              {{ t('budgets.labels.usedPrefix') }}
              <span :class="usedValueClass(budgetStats.budgetSummary.yearly.status)">
                {{ formatMoney(budgetStats.budgetSummary.yearly.spent, baseCurrency) }}
              </span>
              {{ t('budgets.labels.budgetPrefix') }} {{ formatMoney(budgetStats.budgetSummary.yearly.budget ?? 0, baseCurrency) }}
            </div>
          </template>
          <n-empty v-else :description="t(budgetStats.yearlyBudgetBase ? 'statistics.waitingForRates' : 'budgets.empty.noYearlyBudget')" />
        </n-card>
      </n-grid-item>
    </n-grid>

    <template v-if="budgetStats?.enabledTagBudgets">
      <n-alert v-if="editorUnavailable" type="warning" class="budget-editor-warning" style="margin-top: 12px">
        {{ t('budgets.editorUnavailable') }}
        <n-button size="small" :loading="editorLoading || rechecking" :disabled="rechecking" @click="reloadEditor">{{ t('common.actions.refresh') }}</n-button>
      </n-alert>
      <n-space justify="space-between" align="center" style="margin-top: 12px; flex-wrap: wrap; gap: 12px">
        <div class="section-hint">
          {{ t('budgets.hints.section') }}
        </div>
        <n-button type="primary" :disabled="!editorReady" @click="openEditor">{{ t('budgets.buttons.setTagBudgets') }}</n-button>
      </n-space>

      <n-grid :cols="summaryCols" :x-gap="12" :y-gap="12" style="margin-top: 12px">
        <n-grid-item v-for="card in summaryCards" :key="card.label">
          <n-card size="small">
            <div class="summary-card">
              <div class="summary-card__label">{{ card.label }}</div>
              <div class="summary-card__value" :class="card.className">{{ card.value }}</div>
            </div>
          </n-card>
        </n-grid-item>
      </n-grid>

      <template v-if="hasConfiguredTagBudgets">
        <n-grid :cols="gridCols" :x-gap="12" :y-gap="12" style="margin-top: 12px">
          <n-grid-item>
            <n-card :title="t('budgets.sections.tagBudgetUsageRate')">
              <chart-view v-if="tagBudgetOption" :option="tagBudgetOption" />
              <n-empty v-else :description="t(tagReportIncomplete ? 'statistics.waitingForRates' : 'budgets.empty.noTagBudgetData')" />
            </n-card>
          </n-grid-item>

          <n-grid-item>
            <n-card :title="t('budgets.sections.budgetSummary')">
              <div class="summary-list">
                <div class="summary-list__item">
                  <span>{{ t('budgets.labels.configuredTagBudgets') }}</span>
                  <strong>{{ budgetStats.tagBudgetSummary?.configuredCount ?? 0 }}</strong>
                </div>
                <div class="summary-list__item">
                  <span>{{ t('budgets.labels.nearingBudget') }}</span>
                  <strong class="text-warning">{{ budgetStats.tagBudgetSummary?.warningCount ?? '—' }}</strong>
                </div>
                <div class="summary-list__item">
                  <span>{{ t('budgets.labels.overBudget') }}</span>
                  <strong class="text-danger">{{ budgetStats.tagBudgetSummary?.overBudgetCount ?? '—' }}</strong>
                </div>
              </div>

              <n-divider />

              <div class="top-tags">
                <div class="top-tags__title">{{ t('budgets.sections.topUsageRate') }}</div>
                <div v-if="budgetStats.tagBudgetSummary?.topTags.length" class="top-tags__list">
                  <div v-for="tag in budgetStats.tagBudgetSummary.topTags" :key="tag.tagId" class="top-tags__item">
                    <div class="top-tags__name">{{ tag.name }}</div>
                    <div class="top-tags__meta">
                      <span :class="progressValueClass(tag.status)">{{ formatBudgetUsage(tag.ratio) }}</span>
                      <span>{{ formatMoney(tag.spent, baseCurrency) }} / {{ formatMoney(tag.budget, baseCurrency) }}</span>
                    </div>
                  </div>
                </div>
                <n-empty v-else :description="t(tagReportIncomplete ? 'statistics.waitingForRates' : 'budgets.empty.noTagBudgetData')" />
              </div>
            </n-card>
          </n-grid-item>
        </n-grid>

        <n-card :title="t('budgets.sections.tagBudgetUsageTable')" style="margin-top: 12px">
          <n-data-table v-if="budgetStats.tagBudgetUsage.length" :columns="columns" :data="budgetStats.tagBudgetUsage" :pagination="false" :scroll-x="680" />
          <n-empty v-else :description="t('statistics.waitingForRates')" />
        </n-card>
      </template>

      <n-card v-else :title="t('budgets.sections.tagBudget')" style="margin-top: 12px">
        <n-empty :description="t('budgets.empty.noConfiguredTagBudgets')" />
      </n-card>
    </template>

    <tag-budget-settings-modal
      :show="tagBudgetModalVisible"
      :saving="saving"
      :changed="editorChanged"
      :unavailable="editorUnavailable || rechecking"
      :refreshing="rechecking"
      :tags="openedState?.tags ?? []"
      :budgets="openedState?.tagBudgets ?? {}"
      :base-currency="openedState?.baseCurrency ?? baseCurrency"
      @close="tagBudgetModalVisible = false"
      @refresh="reloadEditor"
      @save="saveTagBudgets"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, h, ref, shallowRef, watch } from 'vue'
import { useQueryClient } from '@tanstack/vue-query'
import { useWindowSize } from '@vueuse/core'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NCard, NDataTable, NDivider, NEmpty, NGrid, NGridItem, NProgress, NSpace, NTag, useThemeVars } from 'naive-ui'
import { WalletOutline } from '@vicons/ionicons5'
import { t } from '@/locales'
import { api } from '@/composables/api'
import { BUDGET_STATISTICS_QUERY_KEY, useBudgetStatisticsQuery } from '@/composables/budget-statistics-query'
import { cacheSavedSettings, SETTINGS_QUERY_KEY, useSettingsQuery } from '@/composables/settings-query'
import { beginSettingsWrite } from '@/composables/backup-queries'
import { TAGS_QUERY_KEY, useTagsQuery } from '@/composables/tags-query'
import ChartView from '@/components/ChartView.vue'
import PageHeader from '@/components/PageHeader.vue'
import ReportNotice from '@/components/ReportNotice.vue'
import TagBudgetSettingsModal from '@/components/TagBudgetSettingsModal.vue'
import type { BudgetSummaryEntry, TagBudgetUsage } from '@/types/api'
import { useLocalizedMessage } from '@/utils/localized-message'
import { useAuthStore } from '@/stores/auth'
import { getStoredToken } from '@/utils/auth-storage'
import { budgetBarPercentage, formatBudgetUsage } from '@/utils/budget-usage'

const walletOutline = WalletOutline
const { width } = useWindowSize()
const router = useRouter()
const message = useLocalizedMessage()
const queryClient = useQueryClient()
const auth = useAuthStore()
const tagBudgetModalVisible = ref(false)
const themeVars = useThemeVars()

const { data: budgetStats, isError, isFetching, isPaused, refetch } = useBudgetStatisticsQuery()

const settingsQuery = useSettingsQuery()
const { data: settings } = settingsQuery

const tagsQuery = useTagsQuery()
const { data: tagsData } = tagsQuery
const tags = computed(() => tagsData.value ?? [])

watch(
  [() => settings.value?.enableTagBudgets, tagBudgetModalVisible],
  ([enabled, editing]) => {
    if (enabled === false && !editing) {
      router.replace('/dashboard')
    }
  },
  { immediate: true }
)

const baseCurrency = computed(() => budgetStats.value?.baseCurrency ?? settings.value?.baseCurrency ?? 'CNY')
const saving = ref(false)
const rechecking = ref(false)
const editorLoading = computed(() => settingsQuery.isFetching.value || tagsQuery.isFetching.value || isFetching.value)
const editorUnavailable = computed(() => settingsQuery.isError.value || tagsQuery.isError.value || isError.value ||
  settingsQuery.isPaused.value || tagsQuery.isPaused.value || isPaused.value ||
  Boolean(settings.value && settings.value.baseCurrency !== baseCurrency.value))
const editorReady = computed(() => Boolean(settings.value?.enableTagBudgets && tagsData.value && !saving.value &&
  !editorUnavailable.value && !editorLoading.value && !rechecking.value))
// Keep the labels, currency and values that the user actually edited, even
// when a conflicting write forces a refresh while the dialog is open.
const editorState = computed(() => ({
  baseCurrency: baseCurrency.value,
  tagBudgets: { ...settings.value?.tagBudgets },
  tags: tags.value.map(tag => ({ ...tag }))
}))
const openedState = shallowRef<typeof editorState.value>()
let editingSession = ''
const editorChanged = computed(() => {
  const opened = openedState.value
  const current = editorState.value
  if (!opened || !settings.value?.enableTagBudgets || opened.baseCurrency !== current.baseCurrency) return true
  const names = new Map(current.tags.map(tag => [tag.id, tag.name]))
  return opened.tags.length !== names.size || opened.tags.some(tag => names.get(tag.id) !== tag.name) ||
    Object.keys(opened.tagBudgets).length !== Object.keys(current.tagBudgets).length ||
    Object.entries(opened.tagBudgets).some(([id, amount]) => current.tagBudgets[id] !== amount)
})

function openEditor() {
  if (!editorReady.value) return
  if (auth.token !== getStoredToken()) {
    message.error(t('common.errors.sessionChanged'))
    return
  }
  editingSession = auth.token
  openedState.value = editorState.value
  tagBudgetModalVisible.value = true
}

async function reloadEditor() {
  if (rechecking.value) return
  rechecking.value = true
  try {
    await Promise.all([settingsQuery.refetch(), tagsQuery.refetch(), refetch()])
  } finally {
    rechecking.value = false
  }
}

const tagReportIncomplete = computed(() => Boolean(budgetStats.value?.unpricedTagBudgets?.length))
const gridCols = computed(() => (width.value < 1100 ? 1 : 2))
const summaryCols = computed(() => (width.value < 900 ? 1 : 3))
const hasConfiguredTagBudgets = computed(() => (budgetStats.value?.tagBudgetSummary?.configuredCount ?? 0) > 0)

const summaryCards = computed(() => {
  const summary = budgetStats.value?.tagBudgetSummary
  return [
    { label: t('budgets.labels.configuredTagBudgets'), value: summary?.configuredCount ?? 0, className: '' },
    { label: t('budgets.labels.nearingBudget'), value: summary?.warningCount ?? '—', className: 'text-warning' },
    { label: t('budgets.labels.overBudget'), value: summary?.overBudgetCount ?? '—', className: 'text-danger' }
  ]
})

const tagBudgetOption = computed(() => {
  const usage = (budgetStats.value?.tagBudgetUsage ?? []).filter(item => item.ratio !== null)
  if (!usage.length) return null

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: themeVars.value.cardColor,
      borderColor: themeVars.value.borderColor,
      textStyle: { color: themeVars.value.textColor2 },
      formatter: (params: Array<{ data: number; axisValue: string }>) => {
        const row = usage.find((item) => item.name === params[0]?.axisValue)
        if (!row) return ''
        return [
          `${row.name}`,
          `${t('budgets.labels.usageRate')}：${formatBudgetUsage(row.ratio)}`,
          `${t('budgets.labels.spent')}：${formatMoney(row.spent, baseCurrency.value)}`,
          `${t('budgets.labels.budget')}：${formatMoney(row.budget, baseCurrency.value)}`
        ].join('<br/>')
      }
    },
    grid: { left: 80, right: 24, top: 20, bottom: 20 },
    xAxis: {
      type: 'value',
      axisLabel: { color: themeVars.value.textColor3 },
      splitLine: { lineStyle: { color: themeVars.value.dividerColor } }
    },
    yAxis: {
      type: 'category',
      data: usage.map((item) => item.name),
      axisLabel: { color: themeVars.value.textColor3 },
      axisLine: { lineStyle: { color: themeVars.value.borderColor } }
    },
    series: [
      {
        type: 'bar',
        data: usage.map((item) => ({
          value: (item.ratio ?? 0) * 100,
          itemStyle: {
            color: item.status === 'over' ? '#ef4444' : item.status === 'warning' ? '#f59e0b' : '#2563eb'
          }
        })),
        barMaxWidth: 24
      }
    ]
  }
})

const columns = [
  { title: t('budgets.labels.tag'), key: 'name' },
  {
    title: t('budgets.labels.spent'),
    key: 'spent',
    render: (row: TagBudgetUsage) => formatMoney(row.spent, baseCurrency.value)
  },
  {
    title: t('budgets.labels.budget'),
    key: 'budget',
    render: (row: TagBudgetUsage) => formatMoney(row.budget, baseCurrency.value)
  },
  {
    title: t('budgets.labels.remainingOrOver'),
    key: 'remaining',
    render: (row: TagBudgetUsage) =>
      row.overBudget > 0
        ? `${t('budgets.labels.overPrefix')} ${formatMoney(row.overBudget, baseCurrency.value)}`
        : `${t('budgets.labels.remainingPrefix')} ${formatMoney(row.remaining, baseCurrency.value)}`
  },
  {
    title: t('budgets.labels.usageRate'),
    key: 'ratio',
    render: (row: TagBudgetUsage) =>
      h(
        'span',
        {
          class: progressValueClass(row.status)
        },
        formatBudgetUsage(row.ratio)
      )
  },
  {
    title: t('budgets.labels.status'),
    key: 'status',
    render: (row: TagBudgetUsage) =>
      h(
        NTag,
        { type: row.status === 'over' ? 'error' : row.status === 'warning' ? 'warning' : 'success' },
        {
          default: () =>
            row.status === 'over'
              ? t('budgets.status.over')
              : row.status === 'warning'
                ? t('budgets.status.warning')
                : t('budgets.status.normal')
        }
      )
  }
]

async function saveTagBudgets(tagBudgets: Record<string, number>) {
  const opened = openedState.value
  if (!opened || saving.value || rechecking.value || editorUnavailable.value ||
      !tagBudgetModalVisible.value || editorChanged.value) return
  if (editingSession !== getStoredToken() || editingSession !== auth.token) {
    message.error(t('common.errors.sessionChanged'))
    return
  }
  saving.value = true
  const finishWrite = beginSettingsWrite()
  try {
    const result = await api.updateSettings({
      tagBudgets,
      expectedTagBudgetState: {
        baseCurrency: opened.baseCurrency,
        tagBudgets: opened.tagBudgets,
        tags: opened.tags.map(({ id, name }) => ({ id, name }))
      }
    })
    tagBudgetModalVisible.value = false
    await cacheSavedSettings(queryClient, result)
    message.success(t('budgets.messages.saved'))
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: BUDGET_STATISTICS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: ['statistics-overview'] }),
      queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY })
    ])
  } catch (error) {
    // A lost response does not prove the write failed. Refresh the saved
    // values before another edit without discarding the open draft.
    if (editingSession === getStoredToken()) {
      // A paused refetch can last until the next connection. Block a new
      // submission, but let the user close the dialog while offline.
      void reloadEditor()
    }
    message.error(error instanceof Error ? error.message : t('common.errors.requestFailed'))
  } finally {
    saving.value = false
    finishWrite()
  }
}

function formatMoney(amount: number, currency: string) {
  return `${currency} ${amount.toFixed(2)}`
}

function progressStatus(status: BudgetSummaryEntry['status']) {
  if (status === 'over') return 'error'
  if (status === 'warning') return 'warning'
  return 'success'
}

function progressValueClass(status: BudgetSummaryEntry['status']) {
  return {
    'text-danger': status === 'over',
    'text-warning': status === 'warning'
  }
}

function usedValueClass(status: BudgetSummaryEntry['status']) {
  return {
    'budget-meta__used--over': status === 'over',
    'budget-meta__used--warning': status === 'warning'
  }
}
</script>

<style scoped>
.budget-progress-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.budget-progress-row :deep(.n-progress) {
  flex: 1;
}

.budget-progress-value {
  min-width: 64px;
  text-align: right;
  color: var(--app-text-primary);
  font-variant-numeric: tabular-nums;
}

.budget-meta {
  margin-top: 10px;
  color: var(--app-text-secondary);
  line-height: 1.5;
}

.budget-meta__used--over {
  color: #dc2626;
  font-weight: 600;
}

.budget-meta__used--warning {
  color: #d97706;
  font-weight: 600;
}

.section-hint {
  color: var(--app-text-secondary);
  line-height: 1.6;
}

.summary-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.summary-card__label {
  color: var(--app-text-secondary);
}

.summary-card__value {
  font-size: 28px;
  font-weight: 700;
  color: var(--app-text-strong);
}

.summary-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.summary-list__item {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.top-tags__title {
  margin-bottom: 12px;
  font-weight: 600;
  color: var(--app-text-strong);
}

.top-tags__list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.top-tags__item {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--app-surface);
}

.top-tags__name {
  font-weight: 600;
  color: var(--app-text-strong);
}

.top-tags__meta {
  display: flex;
  gap: 12px;
  color: var(--app-text-secondary);
  flex-wrap: wrap;
  justify-content: flex-end;
}

.text-danger {
  color: #dc2626;
  font-weight: 600;
}

.text-warning {
  color: #d97706;
  font-weight: 600;
}
</style>
