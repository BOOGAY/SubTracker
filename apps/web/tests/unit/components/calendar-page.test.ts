// @vitest-environment jsdom

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import CalendarPage from '@/pages/CalendarPage.vue'
import type { CalendarEvent } from '@/types/api'

const settings = ref<{ timezone: string; baseCurrency: string }>()
const readEvents = vi.hoisted(() => vi.fn<() => Promise<CalendarEvent[]>>().mockResolvedValue([]))
vi.mock('@/composables/settings-query', () => ({
  useSettingsQuery: () => ({ data: settings, isError: ref(false) })
}))
vi.mock('@/composables/api', () => ({ api: { getCalendarEvents: readEvents } }))

it('keeps the real month grid, selected date and query aligned across New Year and delayed settings', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2025-12-31T16:30:00Z'))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = { template: '<div><slot /></div>' }
  const wrapper = mount(CalendarPage, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      stubs: {
        PageHeader: true, StatCard: true, NGrid: container, NGridItem: container,
        NCard: container, NTabs: container, NTabPane: container, NDataTable: true, RouterLink: container
      }
    }
  })
  const first = () => wrapper.get('.n-calendar-cell:not(.n-calendar-cell--other-month) .n-calendar-date__date').attributes('title')
  const selected = () => wrapper.get('.n-calendar-cell--selected .n-calendar-date__date').attributes('title')
  try {
    await flushPromises()
    expect(readEvents).not.toHaveBeenCalled()
    settings.value = { timezone: 'America/Los_Angeles', baseCurrency: 'CNY' }
    await flushPromises()
    expect(readEvents).toHaveBeenCalledExactlyOnceWith({ start: '2025-12-01', end: '2025-12-31' })
    expect(first()).toBe('2025-12-01')
    expect(selected()).toBe('2025-12-31')
    expect(wrapper.get('.calendar-month-title').text()).toBe('2025 年 12 月')
    const controls = wrapper.findAll('.calendar-navigation button')
    await controls[2].trigger('click')
    await flushPromises()
    expect(first()).toBe('2026-01-01')
    expect(selected()).toBe('2026-01-31')
    await controls[1].trigger('click')
    await flushPromises()
    expect(selected()).toBe('2025-12-31')
    expect(readEvents).toHaveBeenCalledTimes(2)
    settings.value = { timezone: 'America/Los_Angeles', baseCurrency: 'USD' }
    await flushPromises()
    expect(readEvents).toHaveBeenCalledTimes(3)
    settings.value = { timezone: 'Asia/Shanghai', baseCurrency: 'USD' }
    await flushPromises()
    expect(first()).toBe('2026-01-01')
    expect(selected()).toBe('2026-01-01')
    expect(readEvents).toHaveBeenLastCalledWith({ start: '2026-01-01', end: '2026-01-31' })
  } finally {
    wrapper.unmount()
    client.clear()
    settings.value = undefined
    vi.useRealTimers()
  }
})

function mountCalendar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = { template: '<div><slot /></div>' }
  const wrapper = mount(CalendarPage, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      stubs: {
        PageHeader: true,
        StatCard: { props: ['label', 'value', 'suffix'], template: '<div class="stat">{{ label }} {{ value }} {{ suffix }}</div>' },
        NGrid: container, NGridItem: container,
        NCard: { template: '<div><slot name="header-extra" /><slot /></div>' },
        NTabs: container, NTabPane: container, NDataTable: true, RouterLink: container
      }
    }
  })
  return { wrapper, client, dispose: () => { wrapper.unmount(); client.clear(); settings.value = undefined; vi.useRealTimers() } }
}

const local: CalendarEvent = {
  id: 'base', title: 'Music', date: '2026-05-08', currency: 'CNY', amount: 5,
  convertedAmount: 5, baseCurrency: 'CNY', rateIsStale: false, status: 'active'
}
const foreign = { ...local, id: 'foreign', title: 'Movies', currency: 'USD', convertedAmount: null }

it('keeps unpriced reminders visible, hides incomplete totals and restores them on refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-08T12:00:00Z') })
  settings.value = { timezone: 'UTC', baseCurrency: 'CNY' }
  readEvents.mockResolvedValueOnce([local, foreign, { ...local, id: 'next', date: '2026-05-09' }])
  const { wrapper, client, dispose } = mountCalendar()
  try {
    await flushPromises()
    expect(wrapper.get('.n-alert').text()).toContain('USD')
    expect(wrapper.text()).toContain('USD 5.00')
    expect(wrapper.findAll('.day-event-item')).toHaveLength(2)
    expect(wrapper.findAll('.stat')[2].text()).toContain('—')
    expect(wrapper.get('.day-summary-inline').text()).not.toContain('CNY 5.00')
    expect(wrapper.findAll('.calendar-cell-summary__amount').map(cell => cell.text())).toEqual(['—', 'CNY 5'])
    readEvents.mockResolvedValueOnce([local, { ...foreign, convertedAmount: 40, rateIsStale: true }])
    await client.invalidateQueries({ queryKey: ['calendar-events'] })
    await flushPromises()
    expect(wrapper.get('.n-alert').text()).toContain('上次')
    expect(wrapper.get('.day-summary-inline').text()).toContain('CNY 45.00')
    readEvents.mockRejectedValueOnce(new Error('offline during refresh'))
    await client.invalidateQueries({ queryKey: ['calendar-events'] })
    await flushPromises()
    expect(wrapper.findAll('.n-alert')).toHaveLength(2)
    expect(wrapper.text()).toContain('上次有效汇率')
    expect(wrapper.get('.day-summary-inline').text()).toContain('CNY 45.00')
    readEvents.mockResolvedValueOnce([local, { ...foreign, convertedAmount: 35 }])
    await wrapper.get('.n-alert button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.n-alert').exists()).toBe(false)
    expect(wrapper.findAll('.stat')[2].text()).toContain('CNY 40.00')
  } finally {
    dispose()
  }
})

it('distinguishes a failed calendar request from a successful empty month', async () => {
  settings.value = { timezone: 'UTC', baseCurrency: 'EUR' }
  readEvents.mockRejectedValueOnce(new Error('offline'))
  const { wrapper, dispose } = mountCalendar()
  try {
    await flushPromises()
    expect(wrapper.findAll('.stat')[2].text()).not.toContain('EUR 0.00')
    expect(wrapper.text()).not.toContain('当天无续订')
    await wrapper.get('.n-alert button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.stat')[2].text()).toContain('EUR 0.00')
    expect(wrapper.text()).toContain('当天无续订')
  } finally {
    dispose()
  }
})
