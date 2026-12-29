// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import SubscriptionFormModal from '@/components/SubscriptionFormModal.vue'

const { api, message } = vi.hoisted(() => ({
  api: {
    getSubscriptionLogoLibrary: vi.fn(),
    searchSubscriptionLogos: vi.fn(),
    importSubscriptionLogo: vi.fn(),
    uploadSubscriptionLogo: vi.fn(),
    deleteSubscriptionLogoFromLibrary: vi.fn()
  },
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))
vi.mock('@/composables/api', () => ({ api }))
vi.mock('@/composables/settings-query', () => ({
  useSettingsQuery: () => ({ data: ref({ timezone: 'Asia/Shanghai' }) })
}))
vi.mock('@/utils/localized-message', () => ({ useLocalizedMessage: () => message }))

const updatedAt = '2026-04-10T00:00:00.000Z'
const model = (id: string) => ({
  id, name: id, amount: 10, currency: 'CNY', description: '', status: 'active' as const,
  billingIntervalCount: 1, billingIntervalUnit: 'month' as const, autoRenew: false, startDate: updatedAt,
  nextRenewalDate: updatedAt, notifyDaysBefore: 3, webhookEnabled: true, notes: '',
  createdAt: updatedAt, updatedAt, notificationPlans: [], logoUrl: '/logos/' + id + '.png', logoSource: 'upload'
})
const remote = (name: string) => ({
  label: name, websiteUrl: 'https://' + name + '.invalid', logoUrl: 'https://' + name + '.invalid/image.png', source: 'remote'
})
const imported = { logoUrl: '/logos/new.png', logoSource: 'remote' }
const get = (selector: string) => document.body.querySelector<HTMLElement>(selector)!
const action = (label: string) => Array.from(document.body.querySelectorAll('button'))
  .find(item => item.textContent?.trim() === label)!
async function openPanel() {
  get('.logo-dock__row .n-button').click()
  await flushPromises()
}
function delay<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function editor() {
  return mount(SubscriptionFormModal, {
    attachTo: document.body,
    props: { show: true, tags: [], currencies: ['CNY'], model: model('alpha') }
  })
}

describe('subscription logo selection', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.getSubscriptionLogoLibrary.mockResolvedValue([])
    api.searchSubscriptionLogos.mockImplementation(({ name }) => Promise.resolve([remote(name)]))
  })

  it('keeps a different draft, website and panel intact after an old import completes', async () => {
    const request = delay<typeof imported>()
    api.importSubscriptionLogo.mockReturnValue(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      get('.logo-panel__item').click()
      await nextTick()
      expect(action('保存').disabled).toBe(true)
      await wrapper.setProps({ show: false, model: null })
      await wrapper.setProps({ show: true, model: model('beta') })
      await openPanel()
      request.resolve(imported)
      await flushPromises()
      expect(get('.logo-panel__item-label').textContent).toBe('beta')
      expect(message.success).not.toHaveBeenCalled()
      action('保存').click()
      await nextTick()
      const [payload, id] = wrapper.emitted<[Record<string, unknown>, string]>('submit')![0]
      expect(id).toBe('beta')
      expect(payload.logoUrl).toBe('/logos/beta.png')
      expect(payload.websiteUrl).toBeFalsy()
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['result', 'error'])('ignores a late search %s after a model change', async kind => {
    const request = delay<ReturnType<typeof remote>[]>()
    api.searchSubscriptionLogos.mockReturnValueOnce(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      await wrapper.setProps({ model: model('beta') })
      await openPanel()
      if (kind === 'result') request.resolve([remote('alpha')])
      else request.reject(new Error('Alpha failed'))
      await flushPromises()
      expect(get('.logo-panel__item-label').textContent).toBe('beta')
      expect(message.error).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('can abandon the pending import without resetting a draft that had no image', async () => {
    const request = delay<typeof imported>()
    api.importSubscriptionLogo.mockReturnValueOnce(request.promise)
    const wrapper = editor()
    try {
      await wrapper.setProps({ model: { ...model('no-logo'), logoUrl: '' } })
      await openPanel()
      get('.logo-panel__item').click()
      await nextTick()
      expect(action('保存').disabled).toBe(true)
      action('取消选图').click()
      await nextTick()
      expect(action('保存').disabled).toBe(false)
      request.resolve(imported)
      await flushPromises()
      action('保存').click()
      await nextTick()
      const [payload] = wrapper.emitted<[Record<string, unknown>, string]>('submit')![0]
      expect(payload).toMatchObject({ name: 'no-logo', amount: 10, logoUrl: null })
      expect(payload.websiteUrl).toBeFalsy()
      expect(message.success).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('does not revive an old selection after the user clears it', async () => {
    const request = delay<typeof imported>()
    api.importSubscriptionLogo.mockReturnValueOnce(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      get('.logo-panel__item').click()
      await nextTick()
      get('.logo-dock__clear').click()
      request.resolve(imported)
      await flushPromises()
      expect(get('.logo-dock__image')).toBeNull()
      expect(action('保存').disabled).toBe(false)
      expect(message.success).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('uses a new search after editing the name while the old search is running', async () => {
    const request = delay<ReturnType<typeof remote>[]>()
    api.searchSubscriptionLogos.mockReturnValueOnce(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      const input = get('.name-logo-row__name input') as HTMLInputElement
      input.value = 'new-name'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      await openPanel()
      request.resolve([remote('alpha')])
      await flushPromises()
      expect(get('.logo-panel__item-label').textContent).toBe('new-name')
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a reopened panel visible while finishing an earlier choice', async () => {
    const request = delay<typeof imported>()
    api.importSubscriptionLogo.mockReturnValue(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      get('.logo-panel__item').click()
      get('.logo-panel__close').click()
      await nextTick()
      await openPanel()
      request.resolve(imported)
      await flushPromises()
      expect(get('.logo-dock__image').getAttribute('src')).toContain('new.png')
      expect(get('.logo-panel__item-label').textContent).toBe('alpha')
      expect(action('保存').disabled).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('waits for the latest selection even if an earlier import finishes first', async () => {
    const first = delay<typeof imported>()
    const second = delay<typeof imported>()
    api.searchSubscriptionLogos.mockResolvedValueOnce([remote('one'), remote('two')])
    api.importSubscriptionLogo.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      const choices = document.body.querySelectorAll<HTMLButtonElement>('.logo-panel__item')
      choices[0].click()
      choices[1].click()
      first.resolve(imported)
      await flushPromises()
      expect(action('保存').disabled).toBe(true)
      expect(get('.logo-dock__image').getAttribute('src')).toContain('alpha.png')
      second.resolve({ ...imported, logoUrl: '/logos/second.png' })
      await flushPromises()
      expect(get('.logo-dock__image').getAttribute('src')).toContain('second.png')
      expect(action('保存').disabled).toBe(false)
      expect(message.success).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('retains the current logo and allows saving after an import error', async () => {
    api.importSubscriptionLogo.mockRejectedValueOnce(null)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      get('.logo-panel__item').click()
      await flushPromises()
      expect(action('保存').disabled).toBe(false)
      expect(get('.logo-dock__image').getAttribute('src')).toContain('alpha.png')
      expect(message.error).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('does not resume opening a closed panel after the library arrives', async () => {
    const request = delay<never[]>()
    api.getSubscriptionLogoLibrary.mockReturnValueOnce(request.promise)
    const wrapper = editor()
    try {
      await nextTick()
      await openPanel()
      get('.logo-panel__close').click()
      request.resolve([])
      await flushPromises()
      expect(api.searchSubscriptionLogos).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
