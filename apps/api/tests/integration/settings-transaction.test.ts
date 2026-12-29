import Fastify from 'fastify'
import type { Prisma } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const sync = vi.fn<() => Promise<void>>()
let settings: typeof import('../../src/services/settings.service')
let delayCommit: (() => Promise<void>) | undefined

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({
    prisma: {
      setting: db.setting,
      async $transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
        const delay = delayCommit
        delayCommit = undefined
        const result = await db.$transaction(run)
        if (delay) await delay()
        return result
      }
    }
  }))
  vi.doMock('../../src/services/apprise-notification.service', () => ({ syncAppriseConfig: sync }))
  settings = await import('../../src/services/settings.service')
  const { settingsRoutes } = await import('../../src/routes/settings')
  await settingsRoutes(app)
}, 30000)

beforeEach(async () => {
  await db.setting.deleteMany()
  sync.mockReset().mockResolvedValue(undefined)
})

afterAll(async () => {
  await app.close()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/apprise-notification.service')
  await dispose()
})

function save(payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url: '/settings', payload }).then(response => response)
}

function apprise(name: string) {
  return {
    apiBaseUrl: 'https://apprise.example.com',
    key: 'example',
    targets: [{ id: name, name, url: 'mailto://' + name + '@example.com', enabled: true }]
  }
}

function deferredSync() {
  let release!: () => void
  let started!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const ready = new Promise<void>(resolve => { started = resolve })
  sync.mockImplementationOnce(() => {
    started()
    return wait
  })
  return { ready, release }
}

describe('atomic settings patches', () => {
  it('rolls back the entire save before contacting Apprise if the target write fails', async () => {
    await settings.setSetting('baseCurrency', 'CNY')
    await settings.setSetting('appriseConfig', apprise('before'))
    const rows = () => db.setting.findMany({ orderBy: { key: 'asc' } })
    const original = await rows()
    await db.$executeRaw`CREATE TRIGGER fail_target BEFORE UPDATE ON "Setting"
      WHEN NEW."key" = 'appriseConfig' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`
    try {
      const response = await save({
        baseCurrency: 'USD', monthlyBudgetBase: 90, appriseNotificationsEnabled: true, appriseConfig: apprise('new')
      })
      expect(response.statusCode).toBe(500)
      expect(await rows()).toEqual(original)
      expect(sync).not.toHaveBeenCalled()
    } finally {
      await db.$executeRaw`DROP TRIGGER fail_target`
    }
  })

  it('writes only the requested budget field, leaving legacy reminders and recovery untouched', async () => {
    await settings.setSetting('defaultNotifyDays', 6)
    const response = await save({ monthlyBudgetBase: 20 })
    expect(response.statusCode, response.body).toBe(200)
    expect(await db.setting.findMany({ select: { key: true, valueJson: true }, orderBy: { key: 'asc' } })).toEqual([
      { key: 'defaultNotifyDays', valueJson: 6 },
      { key: 'monthlyBudgetBase', valueJson: 20 }
    ])
  })

  it('updates related legacy fields together and does not touch the other reminder group', async () => {
    expect((await save({ defaultAdvanceReminderRules: '4&08:15;' })).statusCode).toBe(200)
    expect(await settings.getSetting('defaultNotifyDays', null)).toBe(4)
    expect(await settings.getSetting('notifyOnDueDay', null)).toBe(false)
    expect(await settings.getSetting('overdueReminderDays', null)).toBeNull()
    expect((await save({ overdueReminderDays: [2] })).statusCode).toBe(200)
    const current = await settings.getAppSettings()
    expect(current.defaultAdvanceReminderRules).toBe('4&08:15;')
    expect(current.overdueReminderDays).toEqual([2])
  })

  it('keeps enable and targets consistent during sync, accepts unrelated writes, and respects a later disable', async () => {
    await settings.setSetting('appriseConfig', apprise('old'))
    const gate = deferredSync()
    const pending = save({ appriseNotificationsEnabled: true, appriseConfig: apprise('new'), forgotPasswordEnabled: true })
    try {
      await gate.ready
      const during = await settings.getAppSettings()
      expect(during.appriseNotificationsEnabled).toBe(true)
      expect(during.appriseConfig.targets[0]?.name).toBe('new')
      expect(during.appriseConfig.lastSyncStatus).toBe('idle')
      expect((await save({ monthlyBudgetBase: 45 })).statusCode).toBe(200)
      expect((await save({ appriseNotificationsEnabled: false })).statusCode).toBe(200)
    } finally {
      gate.release()
      await pending
    }
    expect((await pending).statusCode).toBe(200)
    const current = await settings.getAppSettings()
    expect(current.appriseNotificationsEnabled).toBe(false)
    expect(current.appriseConfig.lastSyncStatus).toBe('idle')
    expect(current.appriseConfig.targets[0]?.name).toBe('new')
    expect(current.monthlyBudgetBase).toBe(45)
    expect(await settings.getSetting('forgotPasswordEnabled', null)).toBe(false)
  })

  it('serializes syncs to the same remote key without holding a SQLite transaction open', async () => {
    const gate = deferredSync()
    const pending = save({ appriseNotificationsEnabled: true, appriseConfig: apprise('first') })
    await gate.ready
    const next = save({ appriseConfig: apprise('second') })
    try {
      await vi.waitFor(async () => {
        expect((await settings.getAppSettings()).appriseConfig.targets[0]?.name).toBe('second')
      })
      expect(sync).toHaveBeenCalledTimes(1)
    } finally {
      gate.release()
      await Promise.all([pending, next])
    }
    expect((await next).statusCode).toBe(200)
    expect(sync).toHaveBeenCalledTimes(2)
    const current = await settings.getAppSettings()
    expect(current.appriseConfig.targets[0]?.name).toBe('second')
    expect(current.appriseConfig.lastSyncStatus).toBe('synced')
  })

  it('never enables a stale recovery flag when a channel is added to an old database', async () => {
    await settings.setSetting('forgotPasswordEnabled', true)
    const result = await save({ appriseNotificationsEnabled: true, appriseConfig: apprise('new') })
    expect(result.statusCode, result.body).toBe(200)
    expect(await settings.getSetting('forgotPasswordEnabled', null)).toBe(false)
    expect((await settings.getAppSettings()).forgotPasswordEnabled).toBe(false)
  })

  it('preserves independent budget and reminder patches under concurrent SQLite writes', async () => {
    for (const days of [1, 4, 6, 12]) {
      const responses = await Promise.all([
        save({ defaultNotifyDays: days }),
        save({ monthlyBudgetBase: days * 5 }),
        save({ yearlyBudgetBase: days * 50 })
      ])
      expect(responses.map(item => item.statusCode)).toEqual([200, 200, 200])
      const current = await settings.getAppSettings()
      expect(current).toMatchObject({
        defaultNotifyDays: days, monthlyBudgetBase: days * 5, yearlyBudgetBase: days * 50
      })
    }
  })

  it('ignores stale commits whose callbacks resume after a newer target has synced', async () => {
    let release!: () => void
    let firstCommitted!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const committed = new Promise<void>(resolve => { firstCommitted = resolve })
    delayCommit = async () => {
      firstCommitted()
      await wait
    }
    const older = save({ appriseNotificationsEnabled: true, appriseConfig: apprise('first') })
    try {
      await committed
      const newer = await save({ appriseConfig: apprise('second') })
      expect(newer.statusCode, newer.body).toBe(200)
    } finally {
      release()
      await older
    }
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ targets: [expect.objectContaining({ name: 'second' })] }), expect.anything())
    expect((await settings.getAppSettings()).appriseConfig.lastSyncStatus).toBe('synced')
  })

  it('does not undo a valid save when the remote sync fails, and allows the next sync', async () => {
    sync.mockRejectedValueOnce(new Error('offline'))
    const result = await save({ appriseNotificationsEnabled: true, appriseConfig: apprise('first') })
    expect(result.statusCode).toBe(200)
    expect(result.json().data.appriseConfig.lastSyncStatus).toBe('failed')
    const next = await save({ appriseConfig: apprise('second') })
    expect(next.statusCode).toBe(200)
    expect(next.json().data.appriseConfig.lastSyncStatus).toBe('synced')
  })
})
