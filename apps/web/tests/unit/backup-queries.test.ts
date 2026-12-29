// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin, useQuery } from '@tanstack/vue-query'
import { describe, expect, it, vi } from 'vitest'
import { beginSettingsWrite, hasPendingSettingsWrite, resetBackupQueries } from '@/composables/backup-queries'

describe('backup recovery', () => {
  it('keeps restore disabled until the last writer from any route has finished', () => {
    const first = beginSettingsWrite()
    const second = beginSettingsWrite()
    second()
    expect(hasPendingSettingsWrite.value).toBe(true)
    first()
    expect(hasPendingSettingsWrite.value).toBe(false)
  })

  it.each([true, false])('keeps the mounted editors subscribed when restoredSettings=%s', async (restored) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
    const forms = [['settings'], ['notification-webhook'], ['exchange-rate-snapshot']]
    const inactive = [['tags'], ['calendar-events', '2026-12'], ['statistics-overview'], ['statistics-budgets'], ['dashboard-ai-summary', 'zh-CN']]
    for (const key of [...forms, ...inactive, ['version-update']]) client.setQueryData(key, 'original')
    const read = vi.fn(async () => 'restored')
    const wrapper = mount({
      setup() {
        const editors = forms.map(queryKey => useQuery({ queryKey, queryFn: read }))
        return () => editors.map(editor => editor.data.value ?? 'blocked').join(',')
      }
    }, { global: { plugins: [[VueQueryPlugin, { queryClient: client }]] } })
    try {
      expect(wrapper.text()).toBe('original,original,original')
      const refreshing = resetBackupQueries(client, restored)
      for (const key of forms) expect(client.getQueryData(key)).toBe(restored ? undefined : 'original')
      await refreshing
      await flushPromises()
      expect(read).toHaveBeenCalledTimes(restored ? 3 : 0)
      expect(wrapper.text()).toBe(restored ? 'restored,restored,restored' : 'original,original,original')
      for (const key of inactive) expect(client.getQueryData(key)).toBeUndefined()
      expect(client.getQueryData(['version-update'])).toBe('original')
      client.setQueryData(forms[0], 'next')
      await flushPromises()
      expect(wrapper.text()).toMatch(/^next,/)
    } finally {
      wrapper.unmount()
      client.clear()
    }
  })
})
