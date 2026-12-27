import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession, getStoredToken, getStoredUsername, isPageOnlySession, isRememberedSession, saveAuthSession
} from '@/utils/auth-storage'
import { getAppLocale, hydrateAppLocale, setAppLocale } from '@/locales'
import { getStoredSubscriptionPageSize, setStoredSubscriptionPageSize } from '@/utils/subscription-pagination'

function makeStore() {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
    removeItem: (key: string) => { items.delete(key) }
  }
}

const blocked = () => { throw new DOMException('Storage unavailable', 'SecurityError') }
const tokenKey = 'subtracker.auth.token'

describe('restricted browser storage', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { localStorage: makeStore(), sessionStorage: makeStore() })
    clearAuthSession()
  })
  afterEach(() => {
    clearAuthSession()
    vi.unstubAllGlobals()
  })

  it('can still sign in for the tab when the local storage getter is blocked', () => {
    Object.defineProperty(window, 'localStorage', { get: blocked })
    saveAuthSession('token', 'owner', true)
    expect(window.sessionStorage.getItem(tokenKey)).toBe('token')
    expect(getStoredUsername()).toBe('owner')
    expect(isRememberedSession()).toBe(false)
    expect(isPageOnlySession()).toBe(false)
    clearAuthSession()
    expect(window.sessionStorage.getItem(tokenKey)).toBeNull()
  })

  it('cleans up a partial persistent write when the token would exceed quota', () => {
    const original = window.localStorage.setItem
    window.localStorage.setItem = (key, value) => {
      if (key === tokenKey) throw new DOMException('Quota', 'QuotaExceededError')
      original(key, value)
    }
    saveAuthSession('token', 'owner', true)
    expect(window.localStorage.getItem('subtracker.auth.username')).toBeNull()
    expect(getStoredToken()).toBe('token')
    expect(isRememberedSession()).toBe(false)
  })

  it('never upgrades a non-remembered login to persistent storage', () => {
    Object.defineProperty(window, 'sessionStorage', { get: blocked })
    saveAuthSession('token', 'owner', false)
    expect(isPageOnlySession()).toBe(true)
    expect(getStoredToken()).toBe('token')
    expect(window.localStorage.getItem(tokenKey)).toBeNull()
    clearAuthSession()
    expect(getStoredToken()).toBeNull()
  })

  it('keeps a blocked removal from reactivating an old login in the current document', () => {
    saveAuthSession('first', 'user', true)
    window.localStorage.removeItem = blocked
    clearAuthSession()
    expect(getStoredToken()).toBeNull()
    saveAuthSession('new', 'other')
    expect(getStoredToken()).toBe('new')
    expect(getStoredUsername()).toBe('other')
  })

  it('keeps a login and preference changes in memory when both storage getters throw', () => {
    Object.defineProperty(window, 'localStorage', { get: blocked })
    Object.defineProperty(window, 'sessionStorage', { get: blocked })
    saveAuthSession('temporary', 'owner', true)
    expect(isPageOnlySession()).toBe(true)
    expect(getStoredToken()).toBe('temporary')
    expect(getStoredUsername()).toBe('owner')
    expect(isRememberedSession()).toBe(false)
    setAppLocale('en-US')
    expect(getAppLocale()).toBe('en-US')
    setStoredSubscriptionPageSize(50)
    expect(getStoredSubscriptionPageSize()).toBe(10)
    clearAuthSession()
    expect(getStoredToken()).toBeNull()
  })

  it('does not pair a remembered token with a different tab username', () => {
    window.localStorage.setItem(tokenKey, 'remembered')
    window.sessionStorage.setItem('subtracker.auth.username', 'unrelated')
    expect(getStoredToken()).toBe('remembered')
    expect(getStoredUsername()).toBeNull()
  })

  it('keeps explicit choices when a slower initial locale read completes', async () => {
    const delayed = hydrateAppLocale(async () => ({ locale: 'en-US' }))
    setAppLocale('en-US')
    setAppLocale('zh-CN')
    await delayed
    expect(getAppLocale()).toBe('zh-CN')
    await hydrateAppLocale(async () => ({ locale: 'en-US' }))
    expect(getAppLocale()).toBe('en-US')
    await hydrateAppLocale(async () => { throw Error('offline') })
    expect(getAppLocale()).toBe('en-US')
  })
})
