// @vitest-environment jsdom

import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, BackupRejectedError } from '@/composables/api'
import { cacheSavedSettings, SETTINGS_QUERY_KEY, useSettingsQuery } from '@/composables/settings-query'
import { useAuthStore } from '@/stores/auth'
import { clearAuthSession, getStoredToken, saveAuthSession } from '@/utils/auth-storage'
import { watchPageSession } from '@/utils/page-session'

const adapter = vi.hoisted(() => vi.fn())
vi.mock('axios', async importOriginal => {
  const axios = (await importOriginal<typeof import('axios')>()).default
  return { default: { create: (config: AxiosRequestConfig) => axios.create({ ...config, adapter }) } }
})

function deferred() {
  let resolve!: () => void
  const waiting = new Promise<void>(done => { resolve = done })
  return { waiting, resolve }
}

function rejectAfter(waiting: Promise<void>, code = 'unauthorized') {
  adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
    await waiting
    throw { config, response: { status: 401, data: { error: { code, message: 'Rejected' } } } }
  })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/login')
  setActivePinia(createPinia())
  adapter.mockReset()
})
afterEach(clearAuthSession)

describe('session changes during requests', () => {
  it('distinguishes a rejected restore from an unknown outcome', async () => {
    saveAuthSession('one', 'owner')
    for (const [status, code, rejected] of [
      [400, 'subtracker_backup_commit_failed', true],
      [422, 'validation_error', true],
      [502, 'subtracker_backup_commit_failed', false],
      [400, 'unknown', false]
    ] as const) {
      adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
        throw { config, response: { status, data: { error: { code, message: 'restore failed' } } } }
      })
      const result = await api.commitSubtrackerBackup({ importToken: 'test', mode: 'replace', restoreSettings: true })
        .catch(error => error)
      expect(result).toBeInstanceOf(Error)
      expect(result instanceof BackupRejectedError).toBe(rejected)
    }
  })

  it('binds a request before a same-turn session change', async () => {
    saveAuthSession('one', 'owner')
    rejectAfter(Promise.resolve())
    const prior = api.getSettings()
    saveAuthSession('two', 'owner')
    await expect(prior).rejects.toThrow('Rejected')
    expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer one')
    expect(getStoredToken()).toBe('two')
  })

  it('does not deliver a successful credential change to a logged-out session', async () => {
    saveAuthSession('one', 'owner')
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { token: 'replacement', user: { username: 'owner' } } } }
    })
    const pending = api.changeDefaultPassword('sample-only')
    await flushPromises()
    clearAuthSession()
    gate.resolve()
    await expect(pending).rejects.toThrow('登录状态已变更')
    expect(getStoredToken()).toBeNull()
  })

  it.each([null, 'old'])('ignores late 401 responses for session %s after login', async previous => {
    if (previous) saveAuthSession(previous, 'owner')
    const gate = deferred()
    rejectAfter(gate.waiting)
    const response = api.getSettings()
    await flushPromises()
    expect(adapter.mock.calls[0][0].headers.Authorization).toBe(previous ? 'Bearer old' : undefined)
    saveAuthSession('new', 'owner', true)
    gate.resolve()
    await expect(response).rejects.toThrow('Rejected')
    expect(getStoredToken()).toBe('new')
  })

  it('still clears the rejected session if the request used the current token', async () => {
    saveAuthSession('expired', 'owner', true)
    rejectAfter(Promise.resolve())
    await expect(api.getCurrentUser()).rejects.toThrow('Rejected')
    expect(getStoredToken()).toBeNull()
  })

  it('keeps a valid login when changing credentials fails validation', async () => {
    saveAuthSession('valid', 'owner')
    rejectAfter(Promise.resolve(), 'invalid_credentials')
    await expect(api.changeCredentials({
      oldUsername: 'owner', oldPassword: 'test-old', newUsername: 'owner', newPassword: 'test-new'
    })).rejects.toThrow('Rejected')
    expect(getStoredToken()).toBe('valid')
  })

  it('deduplicates requests within one session only, even if the old request settles first', async () => {
    const first = deferred()
    const second = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await first.waiting
      return { config, data: { data: { timezone: 'UTC' } } }
    }).mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await second.waiting
      return { config, data: { data: { timezone: 'Asia/Shanghai' } } }
    })
    saveAuthSession('one', 'owner')
    const prior = api.getSettings()
    await flushPromises()
    saveAuthSession('two', 'owner')
    const current = api.getSettings()
    first.resolve()
    await expect(prior).rejects.toThrow('登录状态已变更')
    const repeated = api.getSettings()
    second.resolve()
    const results = await Promise.all([current, repeated])
    expect(results.map(item => item.timezone)).toEqual(['Asia/Shanghai', 'Asia/Shanghai'])
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not apply an old profile to a newly signed-in user', async () => {
    const auth = useAuthStore()
    auth.setSession('one', 'first')
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { user: { username: 'first', mustChangePassword: true } } } }
    })
    const refresh = auth.refreshCurrentUser()
    await flushPromises()
    auth.setSession('two', 'second')
    gate.resolve()
    await expect(refresh).rejects.toThrow('登录状态已变更')
    expect(auth.username).toBe('second')
    expect(auth.mustChangePassword).toBe(false)
  })

  it('starts a fresh settings read after a budget save instead of adopting a cancelled snapshot', async () => {
    const pinia = createPinia()
    useAuthStore(pinia).setSession('same', 'owner')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const old = deferred()
    const snapshot = (amount: number) => ({ tagBudgets: { video: amount } })
    let reads = 0
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) => {
      const prior = config.method === 'get' && ++reads === 1
      if (prior) await old.waiting
      return { config, data: { data: snapshot(prior ? 100 : 200) } }
    })
    const wrapper = mount({
      setup() { useSettingsQuery(); return () => null }
    }, { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } })
    try {
      await flushPromises()
      expect(reads).toBe(1)
      const result = await api.updateSettings(snapshot(200))
      await cacheSavedSettings(client, result)
      expect(adapter.mock.calls[0][0].signal.aborted).toBe(true)
      const refreshing = client.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY })
      await flushPromises()
      old.resolve()
      await refreshing
      expect(client.getQueryData(SETTINGS_QUERY_KEY)).toEqual(snapshot(200))
      expect(reads).toBe(2)
    } finally {
      old.resolve()
      wrapper.unmount()
      client.clear()
    }
  })

  it('orders settings writes, snapshots queued edits and still coalesces adjacent duplicate clicks', async () => {
    saveAuthSession('same', 'owner')
    const gate = deferred()
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) => {
      if (JSON.parse(config.data).monthlyBudgetBase === 100) await gate.waiting
      return { config, data: { data: JSON.parse(config.data) } }
    })
    const first = api.updateSettings({ monthlyBudgetBase: 100 })
    const next = { tagBudgets: { video: 200 } }
    const second = api.updateSettings(next)
    const duplicate = api.updateSettings(next)
    next.tagBudgets.video = 500
    const started = adapter.mock.calls.length
    gate.resolve()
    await first
    expect(await second).toEqual({ tagBudgets: { video: 200 } })
    expect(await duplicate).toEqual({ tagBudgets: { video: 200 } })
    expect(started).toBe(1)
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('keeps a deliberate change back to the first value behind a different queued edit', async () => {
    saveAuthSession('same', 'owner')
    const gate = deferred()
    const sent: number[] = []
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) => {
      const settings = JSON.parse(config.data)
      sent.push(settings.monthlyBudgetBase)
      if (sent.length === 1) await gate.waiting
      return { config, data: { data: settings } }
    })
    const edits = [100, 200, 100].map(monthlyBudgetBase => api.updateSettings({ monthlyBudgetBase }))
    gate.resolve()
    await Promise.all(edits)
    expect(sent).toEqual([100, 200, 100])
  })

  it.each(['first', 'second'])('does not replay an old edit after signing back in with token %s', async token => {
    saveAuthSession('first', 'owner')
    const gate = deferred()
    rejectAfter(gate.waiting, 'invalid_credentials')
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) => ({ config, data: { data: JSON.parse(config.data) } }))
    const failed = api.updateSettings({ baseCurrency: 'USD' })
    const queued = api.updateSettings({ monthlyBudgetBase: 100 })
    clearAuthSession()
    saveAuthSession(token, 'owner')
    const later = api.updateSettings({ monthlyBudgetBase: 200 })
    const outbound = adapter.mock.calls.map(([config]) => config.headers.Authorization)
    gate.resolve()
    await expect(failed).rejects.toThrow('Rejected')
    await expect(queued).rejects.toThrow(/登录状态已变更|session changed/i)
    await expect(later).resolves.toEqual({ monthlyBudgetBase: 200 })
    expect(outbound).toEqual(['Bearer first', `Bearer ${token}`])
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('releases the next save when the first one failed in the same session', async () => {
    saveAuthSession('same', 'owner')
    const gate = deferred()
    rejectAfter(gate.waiting, 'invalid_credentials')
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => ({ config, data: { data: JSON.parse(config.data) } }))
    const first = api.updateSettings({ baseCurrency: 'USD' })
    const queued = api.updateSettings({ monthlyBudgetBase: 80 })
    gate.resolve()
    await expect(first).rejects.toThrow('Rejected')
    await expect(queued).resolves.toEqual({ monthlyBudgetBase: 80 })
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('also rejects a cancelled-era settings response if the same token is reused', async () => {
    saveAuthSession('same', 'owner')
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { monthlyBudgetBase: 100 } } }
    })
    const pending = api.getSettings(new AbortController().signal)
    clearAuthSession()
    saveAuthSession('same', 'owner')
    gate.resolve()
    await expect(pending).rejects.toThrow(/登录状态已变更|session changed/i)
  })

  it('starts settings after login and stops fetching on logout', async () => {
    const pinia = createPinia()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) => (
      { config, data: { data: { timezone: 'UTC' } } }
    ))
    const wrapper = mount({
      setup() { useSettingsQuery(); return () => null }
    }, { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } })
    try {
      await flushPromises()
      expect(adapter).not.toHaveBeenCalled()
      const auth = useAuthStore(pinia)
      auth.setSession('live', 'owner')
      await flushPromises()
      expect(adapter).toHaveBeenCalledTimes(1)
      expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer live')
      auth.clearSession()
      await flushPromises()
      await client.invalidateQueries()
      expect(adapter).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      client.clear()
    }
  })
})

describe('session changes before a request', () => {
  let dispose: () => void
  const changed = vi.fn()
  beforeEach(() => {
    const auth = useAuthStore()
    changed.mockClear()
    dispose = watchPageSession(() => auth.token, changed, () => auth.clearSession())
  })
  afterEach(() => dispose())

  it('blocks reads and every write verb before another tab can lend its session to this page', async () => {
    useAuthStore().setSession('old', 'first', true)
    localStorage.setItem('subtracker.auth.token', 'replacement')
    for (const request of [
      () => api.getSettings(),
      () => api.createSubscription({ name: 'stale' }),
      () => api.updateSettings({ baseCurrency: 'USD' }),
      () => api.setAppLocale('en-US'),
      () => api.deleteSubscription('old')
    ]) {
      await expect(request()).rejects.toThrow(/登录状态已变更|session changed/i)
    }
    expect(adapter).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledOnce()
    expect(getStoredToken()).toBe('replacement')
  })

  it('does not clear a replacement login on stale logout or apply an old credential response', () => {
    const auth = useAuthStore()
    auth.setSession('old', 'first', true)
    saveAuthSession('new', 'second', true)
    expect(auth.clearSession()).toBe(false)
    auth.setSession('late', 'old', true)
    expect(getStoredToken()).toBe('new')
    expect(changed).toHaveBeenCalledOnce()
  })

  it('handles storage changes, including a cleared session, without reacting to unrelated storage events', async () => {
    useAuthStore().setSession('live', 'first', true)
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }))
    expect(changed).not.toHaveBeenCalled()
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(changed).toHaveBeenCalledOnce()
    await expect(api.getSubscriptions()).rejects.toThrow(/登录状态已变更|session changed/i)
    expect(adapter).not.toHaveBeenCalled()
  })

  it('allows login, same-tab rotation and logout without stale session alerts', async () => {
    const auth = useAuthStore()
    auth.setSession('first', 'owner', true)
    auth.setSession('renewed', 'owner', true)
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => ({ config, data: { data: [] } }))
    expect(await api.getTags()).toEqual([])
    expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer renewed')
    expect(auth.clearSession()).toBe(true)
    window.dispatchEvent(new Event('pageshow'))
    expect(changed).not.toHaveBeenCalled()
    expect(getStoredToken()).toBeNull()
  })

  it('does not deliver an anonymous login response if another tab has already signed in', async () => {
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { token: 'old', user: { username: 'first' } } } }
    })
    const pending = useAuthStore().login('first', 'fixture')
    saveAuthSession('replacement', 'second', true)
    gate.resolve()
    await expect(pending).rejects.toThrow(/登录状态已变更|session changed/i)
    expect(getStoredToken()).toBe('replacement')
  })

  it('ignores a late anonymous login after a successful password reset on the same page', async () => {
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { token: 'early', user: { username: 'owner' } } } }
    })
    const auth = useAuthStore()
    const pending = auth.login('owner', 'fixture')
    auth.setSession('reset', 'owner')
    gate.resolve()
    await expect(pending).rejects.toThrow(/登录状态已变更|session changed/i)
    expect(getStoredToken()).toBe('reset')
    expect(changed).not.toHaveBeenCalled()
  })

  it('prevents a page-only fallback from removing a new remembered session once storage recovers', () => {
    const auth = useAuthStore()
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      auth.setSession('temporary', 'first')
      expect(getStoredToken()).toBe('temporary')
    } finally {
      write.mockRestore()
    }
    localStorage.setItem('subtracker.auth.token', 'remembered')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(auth.clearSession()).toBe(false)
    expect(localStorage.getItem('subtracker.auth.token')).toBe('remembered')
    expect(changed).toHaveBeenCalledOnce()
  })

  it('retires a displaced tab login so it cannot return after a shared logout', () => {
    useAuthStore().setSession('tab', 'first')
    expect(sessionStorage.getItem('subtracker.auth.token')).toBe('tab')
    localStorage.setItem('subtracker.auth.token', 'remembered')
    window.dispatchEvent(new Event('pageshow'))
    expect(changed).toHaveBeenCalledOnce()
    expect(getStoredToken()).toBe('remembered')
    localStorage.removeItem('subtracker.auth.token')
    expect(getStoredToken()).toBeNull()
    expect(sessionStorage.getItem('subtracker.auth.username')).toBeNull()
  })

  it('keeps the login page usable after a current 401', async () => {
    const auth = useAuthStore()
    auth.setSession('expired', 'owner')
    rejectAfter(Promise.resolve())
    await expect(api.getCurrentUser()).rejects.toThrow('Rejected')
    window.dispatchEvent(new Event('pageshow'))
    expect(auth.isAuthenticated).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    expect(auth.setSession('again', 'owner')).toBe(true)
  })

  it('rejects a delayed password reset after a login and logout, even with no token on both sides', async () => {
    const gate = deferred()
    adapter.mockImplementationOnce(async (config: InternalAxiosRequestConfig) => {
      await gate.waiting
      return { config, data: { data: { token: 'earlier', user: { username: 'owner' } } } }
    })
    const auth = useAuthStore()
    const pending = api.resetForgotPassword({ username: 'owner', code: '123456', newPassword: 'fixture' })
    auth.setSession('later', 'owner')
    auth.clearSession()
    gate.resolve()
    await expect(pending).rejects.toThrow(/登录状态已变更|session changed/i)
    expect(getStoredToken()).toBeNull()
    expect(changed).not.toHaveBeenCalled()
  })
})
