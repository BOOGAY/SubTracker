import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APP_LOCALE, getMessage } from '@subtracker/shared'
import { startSchedulers } from '../../src/services/scheduler.service'

const mocks = vi.hoisted(() => ({
  schedule: vi.fn(),
  config: { cronRefreshRates: '0 3 * * *', cronScan: '* * * * *' },
  refresh: vi.fn(),
  recordRun: vi.fn(),
  renew: vi.fn(),
  expire: vi.fn(),
  cleanup: vi.fn(),
  reminders: vi.fn(),
  plans: vi.fn()
}))

vi.mock('node-cron', () => ({ default: { schedule: mocks.schedule } }))
vi.mock('../../src/config', () => ({ config: mocks.config }))
vi.mock('../../src/services/settings.service', () => ({
  getAppTimezone: async () => 'UTC',
  getSetting: async () => null,
  setSetting: mocks.recordRun
}))
vi.mock('../../src/services/subscription.service', () => ({
  autoRenewDueSubscriptions: mocks.renew,
  reconcileExpiredSubscriptions: mocks.expire
}))
vi.mock('../../src/services/exchange-rate.service', () => ({ refreshExchangeRates: mocks.refresh }))
vi.mock('../../src/services/channel-notification.service', () => ({ cleanupOldNotificationDedupSettings: mocks.cleanup }))
vi.mock('../../src/services/notification.service', () => ({ scanRenewalNotifications: mocks.reminders }))
vi.mock('../../src/services/notification-plan.service', () => ({
  scanNotificationPlans: mocks.plans, formatNotificationPlanScan: () => 'plans'
}))

const stages = ['renew', 'expire', 'cleanup', 'reminders', 'plans'] as const

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: new Date('2026-05-01T03:00:00Z') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.reminders.mockResolvedValue({ processedCount: 0, matchedReminderCount: 0, notificationCount: 0, notifications: [] })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('scheduled notifications', () => {
  it.each(stages)('continues in order after %s fails and recovers on the next run', async step => {
    startSchedulers()
    const tick = mocks.schedule.mock.calls[1][1]
    mocks[step].mockRejectedValueOnce(new Error('sensitive provider detail'))
    await tick()
    for (const stage of stages) expect(mocks[stage]).toHaveBeenCalledOnce()
    const order = stages.map(stage => mocks[stage].mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(console.error).toHaveBeenCalledOnce()
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).not.toContain('sensitive provider detail')
    await tick()
    for (const stage of stages) expect(mocks[stage]).toHaveBeenCalledTimes(2)
    expect(console.error).toHaveBeenCalledOnce()
  })

  it.each(['0 3 * * *', '*/15 * * * *'])('does not report a stale snapshot as refreshed for %s', async cron => {
    mocks.config.cronRefreshRates = cron
    startSchedulers()
    const refresh = mocks.schedule.mock.calls[0][1]
    mocks.refresh.mockResolvedValueOnce({ isStale: true }).mockResolvedValueOnce({ isStale: false })
    await refresh()
    expect(console.log).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledOnce()
    expect(mocks.recordRun).not.toHaveBeenCalled()
    await refresh()
    expect(console.log).toHaveBeenCalledWith(getMessage(DEFAULT_APP_LOCALE, 'scheduler.logs.exchangeRatesRefreshed'))
    expect(mocks.recordRun).toHaveBeenCalledTimes(cron === '0 3 * * *' ? 1 : 0)
  })
})
