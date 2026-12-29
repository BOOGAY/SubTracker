// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDashboardSummary } from '@/composables/dashboard-ai-summary-query'

const { read, post, message } = vi.hoisted(() => ({
  read: vi.fn(),
  post: vi.fn(),
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
}))
const locale = ref('zh-CN')
vi.mock('@/composables/api', () => ({
  api: { getDashboardAiSummary: read, generateDashboardAiSummary: post }
}))
vi.mock('@/utils/localized-message', () => ({ useLocalizedMessage: () => message }))
vi.mock('@/locales', () => ({ t: (key: string) => key, useAppLocale: () => ({ locale }) }))

const idle = { status: 'idle', canGenerate: true, needsGeneration: true }
const ready = { ...idle, status: 'success', needsGeneration: false }
const busy = { ...idle, status: 'generating', canGenerate: false, needsGeneration: false }
const failed = { ...idle, status: 'failed', errorMessage: 'Failed' }

async function withSummary(run: (data: ReturnType<typeof useDashboardSummary>) => Promise<void>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let data!: ReturnType<typeof useDashboardSummary>
  const wrapper = mount({
    setup() {
      data = useDashboardSummary(ref(true), ref(false))
      return () => null
    }
  }, { global: { plugins: [[VueQueryPlugin, { queryClient: client }]] } })
  try {
    await run(data)
  } finally {
    wrapper.unmount()
    client.clear()
  }
}

describe('dashboard summary generation', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    locale.value = 'zh-CN'
    read.mockResolvedValue(idle)
    post.mockResolvedValue(idle)
  })

  it('allows one retry for each explicit action, including after an earlier conflict', () => withSummary(async data => {
    await vi.waitFor(() => expect(message.warning).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledTimes(2)
    await Promise.all([data.regenerateSummary(), data.regenerateSummary()])
    await vi.waitFor(() => expect(message.warning).toHaveBeenCalledTimes(2))
    await data.dashboardAiSummaryQuery.refetch()
    await flushPromises()
    expect(post).toHaveBeenCalledTimes(4)
  }))

  it('does not spend the first auto attempt on fresh data', () => {
    read.mockResolvedValueOnce(ready)
    return withSummary(async data => {
      await vi.waitFor(() => expect(data.canGenerate.value).toBe(true))
      expect(post).not.toHaveBeenCalled()
      post.mockResolvedValue(ready)
      await data.dashboardAiSummaryQuery.refetch()
      await vi.waitFor(() => expect(message.success).toHaveBeenCalledOnce())
      expect(post).toHaveBeenCalledOnce()
    })
  })

  it.each([ready, failed])('does not redo work completed by another tab with $status', answer => {
    post.mockResolvedValue(busy)
    read.mockResolvedValueOnce(idle).mockResolvedValue(answer)
    return withSummary(async data => {
      await vi.waitFor(() => expect(data.dashboardAiSummary.value?.status).toBe(answer.status))
      await flushPromises()
      expect(post).toHaveBeenCalledOnce()
      expect(message.warning).not.toHaveBeenCalled()
    })
  })

  it('can update stale data after a conflict was resolved by another tab', () => {
    post.mockResolvedValueOnce(busy).mockResolvedValue(ready)
    read.mockResolvedValueOnce(idle).mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ ...ready, isStale: true, needsGeneration: true }).mockResolvedValue(ready)
    return withSummary(async data => {
      await vi.waitFor(() => expect(data.dashboardAiSummary.value?.status).toBe('success'))
      await data.dashboardAiSummaryQuery.refetch()
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      expect(message.warning).not.toHaveBeenCalled()
    })
  })

  it('does not retry after a failed progress read', () => {
    read.mockResolvedValueOnce(idle).mockRejectedValue(new Error('offline'))
    return withSummary(async data => {
      await vi.waitFor(() => expect(data.dashboardAiSummaryQuery.isError.value).toBe(true))
      expect(data.canGenerate.value).toBe(false)
      expect(post).toHaveBeenCalledOnce()
    })
  })

  it('leaves model failures to the user', () => {
    post.mockResolvedValue(failed)
    return withSummary(async data => {
      await vi.waitFor(() => expect(message.error).toHaveBeenCalledWith('Failed'))
      await data.dashboardAiSummaryQuery.refetch()
      await flushPromises()
      expect(post).toHaveBeenCalledOnce()
    })
  })

  it('ignores old notices even when switching back to the same language', () => {
    let finish!: (value: typeof ready) => void
    post.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    return withSummary(async data => {
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
      read.mockResolvedValue(ready)
      locale.value = 'en-US'
      await flushPromises()
      locale.value = 'zh-CN'
      finish(ready)
      await vi.waitFor(() => expect(data.canGenerate.value).toBe(true))
      expect(message.success).not.toHaveBeenCalled()
      expect(post).toHaveBeenCalledOnce()
    })
  })
})
