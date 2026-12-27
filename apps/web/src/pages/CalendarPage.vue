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
        <stat-card :label="t('calendar.cards.monthlyRenewalCount')" :value="monthEventCount" :suffix="t('calendar.cards.monthlyRenewalCountSuffix')" :icon="notificationsOutline" />
      </n-grid-item>
      <n-grid-item>
        <stat-card
          :label="t('calendar.cards.monthlySpend')"
          :value="`${baseCurrency} ${monthConvertedAmount.toFixed(2)}`"
          :suffix="t('calendar.cards.convertedSuffix')"
          :icon="walletOutline"
        />
      </n-grid-item>
      <n-grid-item>
        <stat-card
          :label="t('calendar.cards.selectedDateRenewals')"
          :value="selectedDateEvents.length"
          :suffix="`${selectedDateLabel} · ${baseCurrency} ${selectedDateConvertedAmount.toFixed(2)}`"
          :icon="todayOutline"
        />
      </n-grid-item>
    </n-grid>

    <n-card class="calendar-panel-card">
      <n-alert v-if="settingsError || calendarEventsQuery.isError.value" type="error">
        {{ t('common.errors.requestFailed') }}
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
                        {{ baseCurrency }} {{ getDaySummary(year, month, date)?.convertedAmount.toFixed(0) }}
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
                    {{ t('calendar.detail.dayRenewalsSummary', { count: selectedDateEvents.length, currency: baseCurrency, amount: selectedDateConvertedAmount.toFixed(2) }) }}
                  </span>
                </template>

                <n-empty v-if="selectedDateEvents.length === 0" :description="t('calendar.detail.noRenewalOnDay')" />

                <n-space v-else vertical :size="10">
                  <div v-for="item in selectedDateEvents" :key="item.id" class="day-event-item">
                    <div class="day-event-item__title-row">
                      <span class="day-event-item__title">{{ item.title }}</span>
                      <n-tag size="small" :type="getSubscriptionStatusTagType(item.status)">
                        {{ getSubscriptionStatusText(item.status) }}
                      </n-tag>
                    </div>

                    <div class="day-event-item__meta">
                      {{ item.currency }} {{ item.amount.toFixed(2) }} / {{ t('calendar.detail.converted') }} {{ baseCurrency }}
                      {{ item.convertedAmount.toFixed(2) }}
                    </div>
                  </div>
                </n-space>
              </n-card>
            </n-grid-item>
          </n-grid>
        </n-tab-pane>

        <n-tab-pane name="list" :tab="t('calendar.tabs.list')">
          <n-data-table :columns="columns" :data="events" :pagination="{ pageSize: 12 }" />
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
const { data: settings, isError: settingsError } = useSettingsQuery()
const baseCurrency = computed(() => settings.value?.baseCurrency ?? 'CNY')
const now = useNow({ interval: 60000 })
const today = computed(() => currentBusinessDateString(settings.value?.timezone, now.value))
const selectedDay = ref<string | null>(null)
const selectedDateLabel = computed(() => selectedDay.value ?? today.value)
const selectedDateTs = computed(() => businessDateToPickerTs(selectedDateLabel.value))
const panelMonthKey = computed(() => selectedDateLabel.value.slice(0, 7))
const panelMonthLabel = computed(() => formatMonthLabelInTimezone(selectedDateLabel.value, settings.value?.timezone))
const panelMonthRange = computed(() => monthRangeFromMonthKey(panelMonthKey.value))
const calendarEventsQuery = useCalendarEventsQuery(panelMonthRange, settings)
const events = computed(() => calendarEventsQuery.data.value ?? [])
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

const selectedDateEvents = computed(() =>
  events.value.filter((item) => formatDateInTimezone(item.date, settings.value?.timezone) === selectedDateLabel.value)
)
const selectedDateConvertedAmount = computed(() => selectedDateEvents.value.reduce((sum, item) => sum + item.convertedAmount, 0))
const monthEventCount = computed(() => events.value.length)
const monthConvertedAmount = computed(() => events.value.reduce((sum, item) => sum + item.convertedAmount, 0))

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
    render: (row: CalendarEvent) => `${baseCurrency.value} ${row.convertedAmount.toFixed(2)}`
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
    convertedAmount: items.reduce((sum, item) => sum + item.convertedAmount, 0)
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
