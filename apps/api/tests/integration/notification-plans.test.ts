import { createTempDatabase } from './temp-database'
import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const dispatch = vi.fn()
const sendMail = vi.fn()
let scan: typeof import('../../src/services/notification-plan.service').scanNotificationPlans
const due = new Date('2026-05-01T09:30:00+08:00')
const success = [{ channel: 'email', status: 'success' }]
const plan = { name: 'Monthly', amount: 3, currency: 'CNY', intervalUnit: 'month', nextDate: '2026-05-01' }
type Version = { id: string; updatedAt: string }

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.doMock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }))
  vi.doMock('../../src/services/channel-notification.service', () => ({ dispatchNotificationEvent: dispatch }))
  const { subscriptionRoutes } = await import('../../src/routes/subscriptions')
  const { setSetting } = await import('../../src/services/settings.service')
  await setSetting('timezone', 'Asia/Shanghai')
  scan = (await import('../../src/services/notification-plan.service')).scanNotificationPlans
  await subscriptionRoutes(app)
}, 30000)

beforeEach(async () => {
  await db.subscription.deleteMany()
  await db.setting.deleteMany({ where: { key: { not: 'timezone' } } })
  sendMail.mockReset().mockResolvedValue({})
  dispatch.mockReset().mockResolvedValue(success)
})

afterAll(async () => {
  await app.close()
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('nodemailer')
  vi.doUnmock('../../src/services/channel-notification.service')
})

async function create(notificationPlans: Record<string, unknown>[] = [plan]) {
  const res = await app.inject({
    method: 'POST', url: '/subscriptions',
    payload: {
      name: 'Original', amount: 10, currency: 'CNY', billingIntervalUnit: 'month',
      startDate: '2026-04-01', nextRenewalDate: '2026-05-01', notificationPlans
    }
  })
  expect(res.statusCode, res.body).toBe(201)
  const { id, notificationPlans: rows } = res.json().data as { id: string; notificationPlans: Version[] }
  const versions = rows.map(({ id, updatedAt }) => ({ id, updatedAt }))
  return { id, versions, planId: versions[0]?.id }
}

function patch(id: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url: '/subscriptions/' + id, payload })
}

function read(id: string) {
  return db.notificationPlan.findUniqueOrThrow({ where: { id } })
}

describe('notification plans with SQLite and real subscription routes', () => {
  it('preserves identity across edits, and distinguishes omission, insertion and clearing', async () => {
    const { id, versions, planId } = await create([plan, { ...plan, name: 'Remove' }])
    const res = await patch(id, {
      expectedNotificationPlans: versions,
      notificationPlans: [{ ...plan, name: 'New' }, { ...plan, id: planId, name: 'Edited' }]
    })
    expect(res.statusCode, res.body).toBe(200)
    expect(await read(planId)).toMatchObject({ name: 'Edited', subscriptionId: id })
    expect(await db.notificationPlan.findUnique({ where: { id: versions[1].id } })).toBeNull()
    const added = await db.notificationPlan.findFirstOrThrow({ where: { name: 'New' } })
    expect(versions.map((v) => v.id)).not.toContain(added.id)
    expect((await patch(id, { name: 'Rename' })).statusCode).toBe(200)
    expect(await db.notificationPlan.count()).toBe(2)
    expect((await patch(id, { notificationPlans: [] })).statusCode).toBe(200)
    expect(await db.notificationPlan.count()).toBe(0)
  })

  it('does not trust IDs on creation and preserves an unchanged legacy submission', async () => {
    const first = await create()
    const second = await create([{ ...plan, id: first.planId }])
    expect(second.planId).not.toBe(first.planId)
    const original = await read(first.planId)
    expect((await patch(first.id, { notificationPlans: [plan] })).statusCode).toBe(200)
    expect(await read(first.planId)).toEqual(original)
  })

  it('retains identical legacy rows as a group and accepts IDs from restored backups', async () => {
    const { id, planId, versions } = await create([plan, plan])
    expect((await patch(id, { notificationPlans: [plan, plan] })).statusCode).toBe(200)
    for (const version of versions) expect((await read(version.id)).updatedAt.toISOString()).toBe(version.updatedAt)
    const backup = await db.notificationPlan.update({ where: { id: planId }, data: { id: 'plan-1' } })
    const res = await patch(id, {
      expectedNotificationPlans: [{ id: backup.id, updatedAt: backup.updatedAt.toISOString() }, versions[1]],
      notificationPlans: [{ ...plan, id: backup.id, name: 'Restored' }]
    })
    expect(res.statusCode, res.body).toBe(200)
    expect((await read(backup.id)).name).toBe('Restored')
  })

  it('rolls back all changes on duplicate, unknown, foreign or stale plan references', async () => {
    const { id, planId, versions } = await create()
    const other = await create()
    const current = { ...plan, id: planId }
    for (const payload of [
      { notificationPlans: [current, current] },
      { notificationPlans: [{ ...plan, id: 'c00000000000000000000000' }] },
      { notificationPlans: [{ ...plan, id: other.planId }] },
      { notificationPlans: [], expectedNotificationPlans: [] },
      { notificationPlans: [], expectedNotificationPlans: [...versions, ...versions] }
    ]) {
      const res = await patch(id, { ...payload, name: 'Must roll back' })
      expect(res.statusCode, res.body).toBe(409)
      expect(res.json().error.code).toBe('notification_plan_conflict')
      expect(res.json().error.message).toContain('通知计划已变更')
    }
    expect(await db.subscription.count({ where: { name: 'Original' } })).toBe(2)
    expect(await db.notificationPlan.count()).toBe(2)
  })

  it('previews a due plan without side effects and rejects stale edits after delivery', async () => {
    const { id, versions, planId } = await create()
    const original = await read(planId)
    expect((await scan(new Date(due.getTime() - 1))).matchedPlanCount).toBe(0)
    const preview = await scan(due, { dryRun: true })
    expect(preview.notifications[0]).toMatchObject({
      planId, nextDate: '2026-05-01', nextDateAfterDelivery: '2026-06-01', channelResults: []
    })
    expect(dispatch).not.toHaveBeenCalled()
    expect(await read(planId)).toEqual(original)
    await scan(due)
    const res = await patch(id, { notificationPlans: [], expectedNotificationPlans: versions })
    expect(res.statusCode).toBe(409)
    expect((await read(planId)).nextDate).toEqual(new Date('2026-06-01T00:00:00+08:00'))
    expect((await scan(due)).notificationCount).toBe(0)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('keeps dry runs read-only for legacy settings and one-shot notification plans', async () => {
    const { planId } = await create([{ ...plan, autoAdvance: false }])
    await db.setting.create({ data: { key: 'systemDefaultLocale', valueJson: 'en-US' } })
    const before = await db.setting.findMany({ orderBy: { key: 'asc' } })
    const original = await read(planId)
    const preview = await scan(due, { dryRun: true })
    expect(await db.setting.findMany({ orderBy: { key: 'asc' } })).toEqual(before)
    expect(await read(planId)).toEqual(original)
    expect(preview.notifications[0]).toMatchObject({ planId, nextDateAfterDelivery: null, channelResults: [] })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('scans custom reminder days past the default database window', async () => {
    const { scanRenewalNotifications } = await import('../../src/services/notification.service')
    const { id } = await create([])
    const later = await create([])
    await db.subscription.update({ where: { id }, data: {
      nextRenewalDate: new Date('2026-04-23T00:00:00+08:00'), overdueReminderRules: '8&09:30;'
    } })
    await db.subscription.update({ where: { id: later.id }, data: {
      nextRenewalDate: new Date('2027-05-03T00:00:00+08:00'), advanceReminderRules: '367&09:30;'
    } })
    const result = await scanRenewalNotifications(due, { dryRun: true, mergeMultiSubscriptionNotifications: false })
    expect(result.notifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ subscriptionId: id, daysOverdue: 8 }),
      expect.objectContaining({ subscriptionId: later.id, daysUntilRenewal: 367 })
    ]))
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('uses overdue rules from settings past seven days and a local-time cutoff', async () => {
    const { scanRenewalNotifications } = await import('../../src/services/notification.service')
    const { id } = await create([])
    await db.subscription.update({ where: { id }, data: {
      nextRenewalDate: new Date('2026-04-01T00:00:00+08:00'), overdueReminderRules: ''
    } })
    const options = { dryRun: true, defaultOverdueReminderRules: '30&09:30;' }
    expect((await scanRenewalNotifications(new Date(due.getTime()-1), options)).matchedReminderCount).toBe(0)
    expect((await scanRenewalNotifications(due, options)).matchedReminderCount).toBe(1)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('distinguishes malformed reminder rules from a missing subscription', async () => {
    const { id } = await create()
    expect((await patch(id, { advanceReminderRules: 'broken' })).statusCode).toBe(422)
    expect((await patch('missing', { name: 'Missing' })).statusCode).toBe(404)
  })

  it('keeps per-channel deduplication keys when a partial failure is edited and retried', async () => {
    const { id, planId } = await create()
    dispatch.mockResolvedValueOnce([...success, { channel: 'bark', status: 'failed' }])
    await scan(due)
    expect((await read(planId)).nextDate).toEqual(new Date('2026-05-01T00:00:00+08:00'))
    expect((await patch(id, { notificationPlans: [{ ...plan, id: planId, notes: 'edit' }] })).statusCode).toBe(200)
    dispatch.mockResolvedValueOnce([
      { channel: 'email', status: 'skipped', message: 'email_already_sent' },
      { channel: 'bark', status: 'success' }
    ])
    await scan(due)
    expect(dispatch).toHaveBeenCalledTimes(2)
    for (const [params] of dispatch.mock.calls) {
      expect(params).toMatchObject({ resourceKey: 'notification-plan:' + planId, periodKey: '2026-05-01:09:30' })
    }
    expect((await read(planId)).nextDate).toEqual(new Date('2026-06-01T00:00:00+08:00'))
  })

  it('sends email once through the real dispatcher across a second channel failure and an edit', async () => {
    const { setSetting } = await import('../../src/services/settings.service')
    const { dispatchNotificationEvent } = await vi.importActual<
      typeof import('../../src/services/channel-notification.service')
    >('../../src/services/channel-notification.service')
    await setSetting('emailNotificationsEnabled', true)
    await setSetting('smtpConfig', {
      host: 'test.invalid', port: 465, secure: true, username: 'fixture', password: 'fixture',
      from: 'sender@test.invalid', to: 'receiver@test.invalid'
    })
    // An incomplete Telegram configuration fails locally before making a request.
    await setSetting('telegramNotificationsEnabled', true)
    dispatch.mockImplementation(dispatchNotificationEvent)
    const { id, planId } = await create()
    const first = await scan(due)
    expect(first.notifications[0].channelResults).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'email', status: 'success' }),
      expect.objectContaining({ channel: 'telegram', status: 'failed' })
    ]))
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].subject).toContain('Monthly')
    expect((await patch(id, { notificationPlans: [{ ...plan, id: planId, notes: 'edit' }] })).statusCode).toBe(200)
    await setSetting('telegramNotificationsEnabled', false)
    const retried = await scan(due)
    expect(retried.notifications[0].channelResults).toContainEqual({
      channel: 'email', status: 'skipped', message: 'email_already_sent'
    })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await read(planId)).nextDate).toEqual(new Date('2026-06-01T00:00:00+08:00'))
  })

  it('skips concurrent scans and never overwrites a reschedule during delivery', async () => {
    const { id, planId } = await create()
    dispatch.mockImplementationOnce(async () => {
      expect((await scan(due)).notificationCount).toBe(0)
      const res = await patch(id, { notificationPlans: [{ ...plan, id: planId, nextDate: '2026-07-15' }] })
      expect(res.statusCode).toBe(200)
      return success
    })
    expect((await scan(due)).failures).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect((await read(planId)).nextDate).toEqual(new Date('2026-07-15T00:00:00+08:00'))
  })

  it('releases failed deliveries and handles disabled channels and confirmed prior sends', async () => {
    const { planId } = await create([{ ...plan, autoAdvance: false }])
    dispatch.mockRejectedValueOnce(new Error('interrupted'))
    expect((await scan(due)).failures).toEqual([{ planId, reason: 'delivery_error' }])
    dispatch.mockResolvedValueOnce([{ channel: 'email', status: 'skipped', message: 'email_disabled' }])
    await scan(due)
    expect((await read(planId)).enabled).toBe(true)
    dispatch.mockResolvedValueOnce([{ channel: 'email', status: 'skipped', message: 'email_already_sent' }])
    await scan(due)
    expect((await read(planId)).enabled).toBe(false)
  })

  it('isolates a broken schedule so that another due plan can still be delivered', async () => {
    const { planId } = await create([{ ...plan, notifyTime: '09:00', intervalUnit: 'year', intervalCount: 8000 }])
    const valid = await create()
    const preview = await scan(due, { dryRun: true })
    expect(preview.failures).toEqual([{ planId, reason: 'invalid_schedule' }])
    expect(preview.notifications.map(row => row.planId)).toEqual([valid.planId])
    expect(dispatch).not.toHaveBeenCalled()
    const result = await scan(due)
    expect(result.failures).toEqual([{ planId, reason: 'invalid_schedule' }])
    expect(result.notifications.map((row) => row.planId)).toEqual([valid.planId])
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('keeps today’s upcoming occurrence after an early retry of yesterday’s delivery', async () => {
    const { planId } = await create([{ ...plan, intervalUnit: 'day', nextDate: '2026-04-30' }])
    await scan(new Date('2026-05-01T08:00:00+08:00'))
    expect((await read(planId)).nextDate).toEqual(new Date('2026-05-01T00:00:00+08:00'))
    await scan(due)
    expect(dispatch.mock.calls.map(([params]) => params.periodKey)).toEqual(['2026-04-30:09:30', '2026-05-01:09:30'])
  })

  it('keeps only the outstanding period through a 30-day dedup cleanup', async () => {
    const { cleanupOldNotificationDedupSettings } = await vi.importActual<
      typeof import('../../src/services/channel-notification.service')
    >('../../src/services/channel-notification.service')
    const { planId } = await create()
    const prefix = 'notification:email:subscription.reminder_due:notification-plan:' + planId + ':'
    const key = prefix + '2026-05-01:09:30'
    const updatedAt = new Date('2026-05-01T01:30:00Z')
    await db.setting.createMany({ data: [key, prefix + '2026-04-01:09:30'].map((key) => ({
      key, updatedAt, valueJson: true
    })) })
    const later = new Date('2026-06-02T09:30:00+08:00')
    expect(await cleanupOldNotificationDedupSettings(later)).toBe(1)
    expect(await db.setting.findUnique({ where: { key } })).not.toBeNull()
    await scan(due)
    expect(await cleanupOldNotificationDedupSettings(later)).toBe(1)
    expect(await db.setting.findUnique({ where: { key } })).toBeNull()
  })
})
