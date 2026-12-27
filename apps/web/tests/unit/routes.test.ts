// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import { router } from '@/router'

const { loadLayout } = vi.hoisted(() => ({ loadLayout: vi.fn() }))
vi.mock('@/components/AuthenticatedLayout.vue', () => {
  loadLayout()
  return { default: {} }
})
vi.mock('@/pages/LoginPage.vue', () => ({ default: {} }))
vi.mock('@/pages/SubscriptionsPage.vue', () => ({ default: {} }))

describe('route layout', () => {
  it('keeps public login outside the authenticated layout and preserves every deep link', () => {
    const login = router.resolve('/login')
    expect(login.matched).toHaveLength(1)
    expect(login.meta.public).toBe(true)
    const parent = router.resolve('/').matched[0]
    for (const name of ['dashboard', 'subscriptions', 'calendar', 'statistics', 'budgets', 'settings']) {
      const route = router.resolve({ name })
      expect(route.path).toBe('/' + name)
      expect(route.matched[0]).toBe(parent)
      expect(route.meta.public).toBeFalsy()
    }
  })

  it('only imports the layout once the login guard accepts navigation', async () => {
    await router.push('/subscriptions?status=active#row')
    expect(router.currentRoute.value.path).toBe('/login')
    expect(router.currentRoute.value.query.redirect).toBe('/subscriptions?status=active#row')
    expect(loadLayout).not.toHaveBeenCalled()
    sessionStorage.setItem('subtracker.auth.token', 'local-test')
    try {
      await router.push('/subscriptions')
      expect(router.currentRoute.value.name).toBe('subscriptions')
      expect(loadLayout).toHaveBeenCalledOnce()
    } finally {
      sessionStorage.removeItem('subtracker.auth.token')
    }
  })
})
