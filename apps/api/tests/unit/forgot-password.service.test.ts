import { beforeEach, describe, expect, it, vi } from 'vitest'

const forgotPasswordState = vi.hoisted(() => ({
  getSettingMock: vi.fn(),
  setSettingMock: vi.fn(),
  getNotificationChannelSettingsMock: vi.fn(),
  getStoredCredentialsMock: vi.fn(),
  resetPasswordForStoredUsernameMock: vi.fn(),
  sendForgotPasswordVerificationCodeMock: vi.fn()
}))

vi.mock('../../src/db', () => ({
  prisma: { $transaction: async (run: (tx: object) => Promise<unknown>) => run({}) }
}))

vi.mock('../../src/services/settings.service', () => ({
  getSetting: (key: string, fallback: unknown) => key === 'authCredentials'
    ? forgotPasswordState.getStoredCredentialsMock()
    : forgotPasswordState.getSettingMock(key, fallback),
  setSetting: forgotPasswordState.setSettingMock,
  getNotificationChannelSettings: forgotPasswordState.getNotificationChannelSettingsMock
}))

vi.mock('../../src/services/auth.service', () => ({
  CREDENTIALS_KEY: 'authCredentials',
  getStoredCredentials: forgotPasswordState.getStoredCredentialsMock,
  resetPasswordForStoredUsername: forgotPasswordState.resetPasswordForStoredUsernameMock
}))

vi.mock('../../src/services/channel-notification.service', () => ({
  sameRecoveryDestinations: (past: unknown, current: unknown) => past === current,
  sendForgotPasswordVerificationCode: forgotPasswordState.sendForgotPasswordVerificationCodeMock
}))

describe('forgot password service', () => {
  beforeEach(() => {
    vi.resetModules()
    forgotPasswordState.getSettingMock.mockReset()
    forgotPasswordState.setSettingMock.mockReset()
    forgotPasswordState.getNotificationChannelSettingsMock.mockReset()
    forgotPasswordState.getStoredCredentialsMock.mockReset()
    forgotPasswordState.resetPasswordForStoredUsernameMock.mockReset()
    forgotPasswordState.sendForgotPasswordVerificationCodeMock.mockReset()
  })

  it('requires explicit forgot-password switch in addition to direct channels', async () => {
    forgotPasswordState.getSettingMock.mockImplementation(async (_key: string, fallback: unknown) => fallback)
    forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
      emailNotificationsEnabled: true,
      pushplusNotificationsEnabled: false,
      telegramNotificationsEnabled: false,
      serverchanNotificationsEnabled: false,
      gotifyNotificationsEnabled: false,
      barkNotificationsEnabled: false,
      notifyxNotificationsEnabled: false,
      appriseNotificationsEnabled: false,
      appriseConfig: {
        apiBaseUrl: '',
        key: '',
        ignoreSsl: false,
        targets: [],
        lastSyncStatus: 'idle',
        lastSyncAt: null,
        lastSyncError: null
      }
    })

    const { isForgotPasswordEnabled } = await import('../../src/services/forgot-password.service')
    await expect(isForgotPasswordEnabled()).resolves.toBe(false)
  })

  it('enables forgot-password only when switch is on and at least one direct channel is enabled', async () => {
    forgotPasswordState.getSettingMock.mockImplementation(async (key: string, fallback: unknown) =>
      key === 'forgotPasswordEnabled' ? true : fallback
    )
    forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
      emailNotificationsEnabled: false,
      pushplusNotificationsEnabled: true,
      telegramNotificationsEnabled: false,
      serverchanNotificationsEnabled: false,
      gotifyNotificationsEnabled: false,
      barkNotificationsEnabled: false,
      notifyxNotificationsEnabled: false,
      appriseNotificationsEnabled: false,
      appriseConfig: {
        apiBaseUrl: '',
        key: '',
        ignoreSsl: false,
        targets: [],
        lastSyncStatus: 'idle',
        lastSyncAt: null,
        lastSyncError: null
      }
    })

    const { isForgotPasswordEnabled } = await import('../../src/services/forgot-password.service')
    await expect(isForgotPasswordEnabled()).resolves.toBe(true)
  })

  describe('overlapping requests with simulated delivery', () => {
    const send = forgotPasswordState.sendForgotPasswordVerificationCodeMock
    const accepted = [{ channel: 'email', status: 'success' }]
    const deliveryError = { ok: false, error: { code: 'forgot_password_delivery_failed' } }
    const state = new Map<string, unknown>()
    const confirmed = 'authForgotPasswordChallenge'
    const address = '127.0.0.1'

    beforeEach(() => {
      state.clear()
      state.set('forgotPasswordEnabled', true)
      forgotPasswordState.getSettingMock.mockImplementation(async (key, fallback) =>
        state.has(key) ? state.get(key) : fallback
      )
      forgotPasswordState.setSettingMock.mockImplementation(async (key, value) => { state.set(key, value) })
      forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({ emailNotificationsEnabled: true })
      forgotPasswordState.getStoredCredentialsMock.mockResolvedValue({ username: 'demo', passwordSalt: 'fixture' })
      send.mockResolvedValue(accepted)
    })

    function delayDelivery() {
      let finish!: (value: typeof accepted) => void
      const pending = new Promise<typeof accepted>(resolve => { finish = resolve })
      send.mockReturnValueOnce(pending)
      return finish
    }

    it('shares delivery across tabs but counts each request before joining', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      const finish = delayDelivery()
      const requests = [request('demo', address), request(' demo ', address)]
      await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(0))
      finish(accepted)
      expect((await Promise.all(requests)).map(result => result.ok)).toEqual([true, true])
      expect(send.mock.calls.length).toBe(1)
      expect(state.get('authForgotPasswordIpRequest:' + address)).toMatchObject({ count: 2 })
      expect(forgotPasswordState.setSettingMock.mock.calls.filter(([key]) => key === confirmed)).toHaveLength(1)
      expect(await request('demo', address)).toMatchObject({ error: { code: 'forgot_password_request_cooldown' } })
      expect(await request('demo', address)).toMatchObject({ error: { code: 'forgot_password_request_rate_limited' } })
    })

    it('shares a failed delivery, keeps the previous record, then allows a fresh request', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      const old = { username: 'demo', requestedAt: Date.now() - 90000, expiresAt: Date.now() + 60000 }
      state.set(confirmed, old)
      const finish = delayDelivery()
      const requests = [request('demo', address), request('demo', '::1')]
      await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(0))
      finish([{ channel: 'email', status: 'failed' }])
      const result = await Promise.all(requests)
      expect(result[0]).toMatchObject(deliveryError)
      expect(result[1]).toMatchObject(deliveryError)
      expect(send.mock.calls.length).toBe(1)
      expect(state.get(confirmed)).toBe(old)
      expect((await request('demo', address)).ok).toBe(true)
      expect(send.mock.calls.length).toBe(2)
    })

    it.each(['disabled', 'changed'])('does not publish after recovery is %s during delivery', async change => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      const finish = delayDelivery()
      const active = request('demo', address)
      await vi.waitFor(() => expect(send.mock.calls.length).toBe(1))
      if (change === 'disabled') state.set('forgotPasswordEnabled', false)
      else forgotPasswordState.getStoredCredentialsMock.mockResolvedValue({ username: 'demo', passwordSalt: 'new' })
      finish(accepted)
      expect((await active).ok).toBe(false)
      expect(state.has(confirmed)).toBe(false)
    })

    it('lets a new delivery replace a stalled one after the cooldown without publishing the old result', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
      const finish = delayDelivery()
      const old = request('demo', address)
      try {
        await vi.waitFor(() => expect(send.mock.calls.length).toBe(1))
        clock.mockReturnValue(now + 61000)
        expect((await request('demo', address)).ok).toBe(true)
        expect(send.mock.calls.length).toBe(2)
      } finally {
        finish(accepted)
        clock.mockRestore()
      }
      expect((await old).ok).toBe(false)
      expect(state.get(confirmed)).toMatchObject({ requestedAt: now + 61000 })
    })

    it('does not replace a newer destination when an old counter write finishes late', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      let resumeCounter!: () => void
      const counter = new Promise<void>(resolve => { resumeCounter = resolve })
      forgotPasswordState.setSettingMock.mockReturnValueOnce(counter)
      const first = request('demo', address)
      await vi.waitFor(() => expect(forgotPasswordState.setSettingMock.mock.calls.length).toBe(1))
      forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
        emailNotificationsEnabled: true, smtpConfig: { to: 'next@example.invalid' }
      })
      const finish = delayDelivery()
      const next = request('demo', '::1')
      try {
        await vi.waitFor(() => expect(send.mock.calls.length).toBe(1))
        resumeCounter()
        await new Promise(resolve => setImmediate(resolve))
      } finally {
        resumeCounter()
        finish(accepted)
      }
      const [stale, latest] = await Promise.all([first, next])
      expect(latest.ok).toBe(true)
      expect(stale.ok).toBe(false)
      expect(send.mock.calls.length).toBe(1)
      expect(forgotPasswordState.setSettingMock.mock.calls.filter(([key]) => key === confirmed)).toHaveLength(1)
    })

    it('advances a waiting counter update when the previous write rejects', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      let reject!: (error: Error) => void
      const gate = new Promise<void>((_, failed) => { reject = failed })
      forgotPasswordState.setSettingMock.mockReturnValueOnce(gate)
      const pending = Promise.allSettled([request('demo', address), request('demo', address)])
      await vi.waitFor(() => expect(forgotPasswordState.setSettingMock.mock.calls.length).toBeGreaterThan(0))
      const unsettled = forgotPasswordState.setSettingMock.mock.calls.length
      reject(new Error('store busy'))
      const [first, second] = await pending
      expect(unsettled).toBe(1)
      expect(first.status).toBe('rejected')
      expect(second).toMatchObject({ status: 'fulfilled', value: { ok: true } })
      expect(send.mock.calls.length).toBe(1)
    })

    it('clears a rejected dispatch and does not reuse a failed rate counter update', async () => {
      const { requestForgotPasswordChallenge: request } = await import('../../src/services/forgot-password.service')
      forgotPasswordState.setSettingMock.mockRejectedValueOnce(new Error('store unavailable'))
      await expect(request('demo', address)).rejects.toThrow('store unavailable')
      send.mockRejectedValueOnce(new Error('delivery unavailable'))
      await expect(request('demo', address)).rejects.toThrow('delivery unavailable')
      expect((await request('demo', address)).ok).toBe(true)
      expect(send.mock.calls.length).toBe(2)
    })
  })

  it('passes locale to forgot-password notification dispatch', async () => {
    const store = new Map<string, unknown>([['forgotPasswordEnabled', true]])
    forgotPasswordState.getSettingMock.mockImplementation(async (key: string, fallback: unknown) =>
      store.has(key) ? store.get(key) : fallback
    )
    forgotPasswordState.setSettingMock.mockImplementation(async (key: string, value: unknown) => {
      store.set(key, value)
    })
    forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
      emailNotificationsEnabled: true,
      pushplusNotificationsEnabled: false,
      telegramNotificationsEnabled: false,
      serverchanNotificationsEnabled: false,
      gotifyNotificationsEnabled: false,
      barkNotificationsEnabled: false,
      notifyxNotificationsEnabled: false,
      appriseNotificationsEnabled: false,
      appriseConfig: {
        apiBaseUrl: '',
        key: '',
        ignoreSsl: false,
        targets: [],
        lastSyncStatus: 'idle',
        lastSyncAt: null,
        lastSyncError: null
      }
    })
    forgotPasswordState.getStoredCredentialsMock.mockResolvedValue({
      username: 'admin',
      passwordHash: 'hash',
      passwordSalt: 'salt'
    })
    forgotPasswordState.sendForgotPasswordVerificationCodeMock.mockResolvedValue([
      { channel: 'email', status: 'success' }
    ])

    const { requestForgotPasswordChallenge } = await import('../../src/services/forgot-password.service')
    const result = await requestForgotPasswordChallenge('admin', '127.0.0.1', 'en-US')

    expect(result.ok).toBe(true)
    expect(forgotPasswordState.sendForgotPasswordVerificationCodeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'admin'
      }),
      { locale: 'en-US' },
      expect.objectContaining({ emailNotificationsEnabled: true })
    )
  })

  it('treats bark as a valid direct channel for forgot-password enablement', async () => {
    forgotPasswordState.getSettingMock.mockImplementation(async (key: string, fallback: unknown) =>
      key === 'forgotPasswordEnabled' ? true : fallback
    )
    forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
      emailNotificationsEnabled: false,
      pushplusNotificationsEnabled: false,
      telegramNotificationsEnabled: false,
      serverchanNotificationsEnabled: false,
      gotifyNotificationsEnabled: false,
      barkNotificationsEnabled: true,
      notifyxNotificationsEnabled: false,
      appriseNotificationsEnabled: false,
      appriseConfig: {
        apiBaseUrl: '',
        key: '',
        ignoreSsl: false,
        targets: [],
        lastSyncStatus: 'idle',
        lastSyncAt: null,
        lastSyncError: null
      }
    })

    const { isForgotPasswordEnabled } = await import('../../src/services/forgot-password.service')
    await expect(isForgotPasswordEnabled()).resolves.toBe(true)
  })

  it('treats apprise with an enabled target as a valid direct channel for forgot-password enablement', async () => {
    forgotPasswordState.getSettingMock.mockImplementation(async (key: string, fallback: unknown) =>
      key === 'forgotPasswordEnabled' ? true : fallback
    )
    forgotPasswordState.getNotificationChannelSettingsMock.mockResolvedValue({
      emailNotificationsEnabled: false,
      pushplusNotificationsEnabled: false,
      telegramNotificationsEnabled: false,
      serverchanNotificationsEnabled: false,
      gotifyNotificationsEnabled: false,
      barkNotificationsEnabled: false,
      notifyxNotificationsEnabled: false,
      appriseNotificationsEnabled: true,
      appriseConfig: {
        apiBaseUrl: 'https://apprise.example.com',
        key: 'subtracker-main',
        ignoreSsl: false,
        targets: [
          {
            id: 'target-1',
            name: 'Primary',
            url: 'mailto://demo:test@example.com',
            enabled: true
          }
        ],
        lastSyncStatus: 'synced',
        lastSyncAt: '2026-05-28T09:00:00.000Z',
        lastSyncError: null
      }
    })

    const { isForgotPasswordEnabled } = await import('../../src/services/forgot-password.service')
    await expect(isForgotPasswordEnabled()).resolves.toBe(true)
  })
})
