// @vitest-environment jsdom

import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/composables/api'
import { useSettingsQuery } from '@/composables/settings-query'
import { useAuthStore } from '@/stores/auth'
import { clearAuthSession, getStoredToken, saveAuthSession } from '@/utils/auth-storage'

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
