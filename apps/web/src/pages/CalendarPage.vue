<template>
  <div>
    <page-header
      :title="t('calendar.page.title')"
      :subtitle="t('calendar.page.subtitle')"
      :icon="calendarOutline"
      icon-background="linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)"
    />

    <n-grid :cols="summaryCols" :x-gap="12" :y-gap="12" style="margin-bottom: 12px">
      <n-grid-item>
        <stat-card :label="t('calendar.cards.currentMonth')" :value="panelMonthLabel" :suffix="t('calendar.cards.currentMonthSuffix')" :icon="calendarClearOutline" />
      </n-grid-item>
      <n-grid-item>
        <stat-card :label="t('calendar.cards.monthlyRenewalCount')" :value="ready ? events.length : '—'" :suffix="t('calendar.cards.monthlyRenewalCountSuffix')" :icon="notificationsOutline" />
      </n-grid-item>
      <n-grid-item>
        <stat-card
          :label="t('calendar.cards.monthlySpend')"
          :value="formatConverted(monthConvertedAmount)"
          :suffix="monthConvertedAmount === null ? '' : t('calendar.cards.convertedSuffix')"
          :icon="walletOutline"
        />
      </n-grid-item>
      <n-grid-item>
        <stat-card
          :label="t('calendar.cards.selectedDateRenewals')"
          :value="ready ? selectedDateEvents.length : '—'"
          :suffix="`${selectedDateLabel} · ${formatConverted(selectedDateConvertedAmount)}`"
          :icon="todayOutline"
        />
      </n-grid-item>
    </n-grid>

    <n-card class="calendar-panel-card">
      <n-alert v-if="settingsError || calendarEventsQuery.isError.value" type="error">
        {{ ready ? t('calendar.refreshFailed') : t('common.errors.requestFailed') }}
        <n-button size="small" :loading="retrying" @click="reloadCalendar">{{ t('common.actions.refresh') }}</n-button>
      </n-alert>
      <n-alert v-if="unpriced.length || usingRetainedRates" type="warning">
        <div v-if="unpriced.length">{{ t('calendar.missingRates', { currencies: unpriced.join(', '), baseCurrency }) }}</div>
        <div v-if="usingRetainedRates">{{ t('settings.messages.ratesRetained') }}</div>
        <router-link to="/settings">{{ t('settings.page.title') }}</router-link>
      </n-alert>
      <div class="calendar-navigation">
        <strong class="calendar-month-title" aria-live="polite">{{ panelMonthLabel }}</strong>
        <n-button-group size="small">
          <n-button :aria-label="t('calendar.navigation.previous')" @click="changeMonth(-1)">
            <template #icon><n-icon><chevron-back-outline /></n-icon></template>
          </n-button>
          <n-button @click="selectToday">{{ t('calendar.navigation.today') }}</n-button>
          <n-button :aria-label="t('calendar.navigation.next')" @click="changeMonth(1)">
            <template #icon><n-icon><chevron-forward-outline /></n-icon></template>
          </n-button>
        </n-button-group>
      </div>
      <n-tabs v-model:value="tab">
        <n-tab-pane name="month" :tab="t('calendar.tabs.month')">
          <n-grid :cols="calendarCols" :x-gap="12" :y-gap="12">
            <n-grid-item>
              <div class="calendar-wrapper">
                <!-- NCalendar initializes its grid from defaultValue, independently of value. -->
                <n-calendar
                  :key="panelMonthKey"
                  :default-value="selectedDateTs"
                  :value="selectedDateTs"
                  @update:value="selectDay"
                >
                  <template #default="{ year, month, date }">
                    <span v-if="dayKey(year, month, date) === today" class="calendar-today" aria-current="date"></span>
                    <div v-if="getDaySummary(year, month, date)" class="calendar-cell-summary">
                      <div class="calendar-cell-summary__count">{{ getDaySummary(year, month, date)?.count }} {{ t('calendar.detail.itemsSuffix') }}</div>
                      <div class="calendar-cell-summary__amount">
                        {{ formatConverted(getDaySummary(year, month, date)?.convertedAmount, 0) }}
                      </div>
                    </div>
                  </template>
                </n-calendar>
              </div>
            </n-grid-item>

            <n-grid-item>
              <n-card :title="t('calendar.detail.dayRenewalsTitle', { date: selectedDateLabel })" size="small" class="day-detail-card">
                <template #header-extra>
                  <span class="day-summary-inline">
                    {{ ready ? t('calendar.detail.dayRenewalsSummary', { count: selectedDateEvents.length, total: formatConverted(selectedDateConvertedAmount) }) : '—' }}
                  </span>
                </template>

                <n-empty v-if="ready && selectedDateEvents.length === 0" :description="t('calendar.detail.noRenewalOnDay')" />

                <n-space v-else vertical :size="10">
                  <div v-for="item in selectedDateEvents" :key="item.id" class="day-event-item">
                    <div class="day-event-item__title-row">
                      <span class="day-event-item__title">{{ item.title }}</span>
                      <n-tag size="small" :type="getSubscriptionStatusTagType(item.status)">
                        {{ getSubscriptionStatusText(item.status) }}
                      </n-tag>
                    </div>

                    <div class="day-event-item__meta">
                      {{ item.currency }} {{ item.amount.toFixed(2) }} / {{ t('calendar.detail.converted') }} {{ formatConverted(item.convertedAmount) }}
                    </div>
                  </div>
                </n-space>
              </n-card>
            </n-grid-item>
          </n-grid>
        </n-tab-pane>

        <n-tab-pane name="list" :tab="t('calendar.tabs.list')">
          <n-data-table v-if="ready" :columns="columns" :data="events" :pagination="{ pageSize: 12 }" />
        </n-tab-pane>
      </n-tabs>
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useNow, useWindowSize } from '@vueuse/core'
import { NAlert, NButton, NButtonGroup, NCalendar, NCard, NDataTable, NEmpty, NGrid, NGridItem, NIcon, NSpace, NTabPane, NTabs, NTag } from 'naive-ui'
import {
  CalendarClearOutline,
  CalendarOutline,
  ChevronBackOutline,
  ChevronForwardOutline,
  NotificationsOutline,
  TodayOutline,
  WalletOutline
} from '@vicons/ionicons5'
import { t } from '@/locales'
import { useCalendarEventsQuery } from '@/composables/calendar-events-query'
import { useSettingsQuery } from '@/composables/settings-query'
import PageHeader from '@/components/PageHeader.vue'
import StatCard from '@/components/StatCard.vue'
import type { CalendarEvent } from '@/types/api'
import { getSubscriptionStatusTagType, getSubscriptionStatusText } from '@/utils/subscription-status'
import {
  businessDateToPickerTs,
  currentBusinessDateString,
  formatDateInTimezone,
  formatMonthLabelInTimezone,
  monthRangeFromMonthKey,
  pickerTsToDateString,
  resolveCalendarPanelDate,
  shiftMonthKey
} from '@/utils/timezone'

const { width } = useWindowSize()
const calendarOutline = CalendarOutline
const calendarClearOutline = CalendarClearOutline
const notificationsOutline = NotificationsOutline
const walletOutline = WalletOutline
const todayOutline = TodayOutline

const tab = ref(width.value < 720 ? 'list' : 'month')
const settingsQuery = useSettingsQuery()
const { data: settings, isError: settingsError } = settingsQuery
const now = useNow({ interval: 60000 })
const today = computed(() => currentBusinessDateString(settings.value?.timezone, now.value))
const selectedDay = ref<string | null>(null)
const selectedDateLabel = computed(() => selectedDay.value ?? today.value)
const selectedDateTs = computed(() => businessDateToPickerTs(selectedDateLabel.value))
const panelMonthKey = computed(() => selectedDateLabel.value.slice(0, 7))
const panelMonthLabel = computed(() => formatMonthLabelInTimezone(selectedDateLabel.value, settings.value?.timezone))
const panelMonthRange = computed(() => monthRangeFromMonthKey(panelMonthKey.value))
const calendarEventsQuery = useCalendarEventsQuery(panelMonthRange, settings)
const ready = computed(() => calendarEventsQuery.data.value !== undefined)
const events = computed(() => calendarEventsQuery.data.value ?? [])
const baseCurrency = computed(() => events.value[0]?.baseCurrency ?? settings.value?.baseCurrency)
const unpriced = computed(() => [...new Set(events.value.filter(item => item.convertedAmount == null).map(item => item.currency))])
const usingRetainedRates = computed(() => events.value.some(item => item.rateIsStale))
const retrying = ref(false)
async function reloadCalendar() {
  if (retrying.value) return
  retrying.value = true
  try {
    if (settingsError.value) await settingsQuery.refetch()
    if (settings.value && calendarEventsQuery.isError.value) await calendarEventsQuery.refetch()
  } finally {
    retrying.value = false
  }
}
const summaryCols = computed(() => (width.value < 640 ? 1 : width.value < 1100 ? 2 : 4))
const calendarCols = computed(() => (width.value < 1100 ? 1 : 2))

const eventMap = computed(() => {
  const map = new Map<string, CalendarEvent[]>()
  for (const event of events.value) {
    const key = formatDateInTimezone(event.date, settings.value?.timezone)
    const list = map.get(key) ?? []
    list.push(event)
    map.set(key, list)
  }
  return map
})

function total(items: CalendarEvent[]) {
  if (!ready.value) return null
  let sum = 0
  for (const item of items) {
    if (item.convertedAmount == null) return null
    sum += item.convertedAmount
  }
  return sum
}

function formatConverted(amount: number | null | undefined, digits = 2) {
  return amount == null || !baseCurrency.value ? '—' : `${baseCurrency.value} ${amount.toFixed(digits)}`
}

const selectedDateEvents = computed(() => eventMap.value.get(selectedDateLabel.value) ?? [])
const selectedDateConvertedAmount = computed(() => total(selectedDateEvents.value))
const monthConvertedAmount = computed(() => total(events.value))

const columns = [
  { title: t('calendar.table.subscription'), key: 'title' },
  {
    title: t('calendar.table.date'),
    key: 'date',
    render: (row: CalendarEvent) => formatDateInTimezone(row.date, settings.value?.timezone)
  },
  {
    title: t('calendar.table.amount'),
    key: 'amount',
    render: (row: CalendarEvent) => `${row.currency} ${row.amount.toFixed(2)}`
  },
  {
    title: t('calendar.table.convertedAmount'),
    key: 'convertedAmount',
    render: (row: CalendarEvent) => formatConverted(row.convertedAmount)
  },
  {
    title: t('calendar.table.status'),
    key: 'status',
    render: (row: CalendarEvent) => getSubscriptionStatusText(row.status)
  }
]

function selectDay(timestamp: number) {
  selectedDay.value = pickerTsToDateString(timestamp)
}

function selectToday() {
  now.value = new Date()
  selectedDay.value = null
}

function changeMonth(delta: number) {
  selectedDay.value = resolveCalendarPanelDate(
    selectedDateLabel.value,
    shiftMonthKey(panelMonthKey.value, delta),
    settings.value?.timezone
  )
}

function dayKey(year: number, month: number, date: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`
}

function getDaySummary(year: number, month: number, date: number) {
  const key = dayKey(year, month, date)
  const items = eventMap.value.get(key)
  if (!items?.length) return null

  return {
    count: items.length,
    convertedAmount: total(items)
  }
}
</script>

<style scoped>
.calendar-panel-card {
  overflow: hidden;
}

.calendar-wrapper {
  max-width: 720px;
}

.day-detail-card {
  min-height: 180px;
}

.day-event-item {
  padding: 10px 12px;
  border: 1px solid var(--app-border-soft);
  border-radius: 10px;
  background: var(--app-surface);
}

.day-event-item__title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.day-event-item__title {
  min-width: 0;
  font-weight: 600;
  color: var(--app-text-strong);
}

.day-event-item__meta {
  font-size: 12px;
  color: var(--app-text-secondary);
  line-height: 1.5;
}

.calendar-cell-summary {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  line-height: 1.2;
}

.calendar-cell-summary__count {
  color: var(--app-accent);
  font-weight: 600;
}

.calendar-cell-summary__amount {
  color: var(--app-text-secondary);
}

.day-summary-inline {
  font-size: 12px;
  color: var(--app-text-secondary);
}

.calendar-navigation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

/* The built-in Today button and current marker use the browser's time zone. */
:deep(.n-calendar .n-calendar-header) {
  display: none;
}

:deep(.n-calendar .n-calendar-cell--current .n-calendar-date__date) {
  color: inherit;
  background: transparent;
}

:deep(.n-calendar .n-calendar-cell:has(.calendar-today) .n-calendar-date__date) {
  color: var(--n-date-text-color-current);
  background: var(--n-date-color-current);
}

:deep(.n-calendar .n-calendar-dates .n-calendar-cell) {
  min-height: 56px;
}

:deep(.n-calendar .n-calendar-dates .n-calendar-cell-value) {
  padding: 3px 5px 2px;
}

@media (max-width: 1100px) {
  .calendar-wrapper {
    max-width: none;
  }
}
</style>
