// @vitest-environment jsdom

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import CalendarPage from '@/pages/CalendarPage.vue'

const settings = ref<{ timezone: string; baseCurrency: string }>()
const readEvents = vi.hoisted(() => vi.fn(async () => []))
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
        NCard: container, NTabs: container, NTabPane: container, NDataTable: true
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
    vi.useRealTimers()
  }
})
