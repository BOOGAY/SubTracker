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

describe('tag budget editor preconditions', () => {
  const tags = [{ id: 'work', name: 'Work' }, { id: 'video', name: 'Video' }]
  const expectedTagBudgetState = {
    baseCurrency: 'CNY', tagBudgets: { video: 100, work: 20 }, tags
  }
  const changes = { tagBudgets: { video: 100, work: 30 }, expectedTagBudgetState }

  beforeEach(async () => {
    await db.tag.deleteMany()
    await db.tag.createMany({ data: [...tags].reverse() })
    await settings.setSetting('baseCurrency', 'CNY')
    await settings.setSetting('enableTagBudgets', true)
    await settings.setSetting('tagBudgets', { work: 20, video: 100 })
  })

  it('accepts the original values in any order after an unrelated save, without storing metadata', async () => {
    expect((await save({ monthlyBudgetBase: 123 })).statusCode).toBe(200)
    const result = await save(changes)
    expect(result.statusCode, result.body).toBe(200)
    expect(await settings.getAppSettings()).toMatchObject({ monthlyBudgetBase: 123, tagBudgets: changes.tagBudgets })
    expect(await db.setting.findUnique({ where: { key: 'expectedTagBudgetState' } })).toBeNull()
    expect((await save({ tagBudgets: {} })).statusCode).toBe(200)
    expect((await settings.getAppSettings()).tagBudgets).toEqual({})
  })

  it.each([
    { tagBudgets: { video: 200, work: 20 } },
    { baseCurrency: 'EUR' },
    { enableTagBudgets: false }
  ])('rejects the whole stale patch after a peer saves %o', async peer => {
    expect((await save(peer)).statusCode).toBe(200)
    const original = await db.setting.findMany({ orderBy: { key: 'asc' } })
    const response = await save({ ...changes, monthlyBudgetBase: 123, appriseNotificationsEnabled: true })
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('tag_budget_conflict')
    expect(await db.setting.findMany({ orderBy: { key: 'asc' } })).toEqual(original)
    expect(sync).not.toHaveBeenCalled()
  })

  it('checks removed, renamed and duplicate tags within the save transaction', async () => {
    const duplicate = { ...expectedTagBudgetState, tags: [tags[0], tags[0]] }
    expect((await save({ ...changes, expectedTagBudgetState: duplicate })).statusCode).toBe(409)
    await db.tag.update({ where: { id: 'work' }, data: { name: 'Home' } })
    expect((await save(changes)).statusCode).toBe(409)
    await db.tag.delete({ where: { id: 'work' } })
    expect((await save(changes)).statusCode).toBe(409)
    expect((await settings.getAppSettings()).tagBudgets).toEqual(expectedTagBudgetState.tagBudgets)
  })

  it('rejects an incomplete or detached precondition instead of silently dropping it', async () => {
    expect((await save({ ...changes, expectedTagBudgetState: { tags } })).statusCode).toBe(422)
    expect((await save({ expectedTagBudgetState })).statusCode).toBe(422)
  })

  it('commits only the first of two racing editors, leaving the other draft uncommitted', async () => {
    const options = [changes, { ...changes, tagBudgets: { video: 200, work: 20 } }]
    const responses = await Promise.all(options.map(save))
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409])
    const winner = responses.findIndex(r => r.statusCode === 200)
    expect((await settings.getAppSettings()).tagBudgets).toEqual(options[winner].tagBudgets)
  })
})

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
