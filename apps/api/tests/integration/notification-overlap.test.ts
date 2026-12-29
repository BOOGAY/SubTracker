import { createServer, request, type RequestOptions, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const now = new Date('2026-05-01T09:30:00Z')
const sink = 'http://receiver.invalid/notify'
const bodies: string[] = []
const sendMail = vi.fn()
const schedule = vi.fn()
let respond: (res: ServerResponse) => void
let scan: typeof import('../../src/services/notification.service').scanRenewalNotifications
let settings: typeof import('../../src/services/settings.service')

const receiver = createServer((req, res) => {
  let body = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    bodies.push(body)
    respond(res)
  })
})

beforeAll(async () => {
  await initialize()
  vi.doMock('node-cron', () => ({ default: { schedule } }))
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  const address = receiver.address()
  if (!address || typeof address === 'string') throw new Error('Missing test HTTP port')
  // Only the transport is redirected. All deliveries terminate at this test server.
  vi.doMock('node:http', async importOriginal => {
    const http = await importOriginal<typeof import('node:http')>()
    return { ...http, default: { ...http, request: (url: URL, options: RequestOptions, cb: (res: IncomingMessage) => void) => {
      if (url.href !== sink) throw new Error('Unexpected destination')
      return request('http://127.0.0.1:' + address.port + '/notify', options, cb)
    } } }
  })
  vi.doMock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }))
  vi.doMock('../../src/db', () => ({ prisma: db }))
  settings = await import('../../src/services/settings.service')
  scan = (await import('../../src/services/notification.service')).scanRenewalNotifications
  await (await import('../../src/routes/notifications')).notificationRoutes(app)
}, 30000)

afterAll(async () => {
  await app.close()
  receiver.closeAllConnections()
  await new Promise<void>(resolve => receiver.close(() => resolve()))
  await dispose()
  vi.doUnmock('node:http')
  vi.doUnmock('node-cron')
  vi.doUnmock('nodemailer')
  vi.doUnmock('../../src/db')
})

function subscribe(id: string) {
  return db.subscription.create({ data: {
    id, name: id, currency: 'CNY', amount: 10, billingIntervalUnit: 'month',
    startDate: new Date('2026-04-01T00:00:00Z'), nextRenewalDate: new Date('2026-05-01T00:00:00Z'),
    advanceReminderRules: '0&09:00;', webhookEnabled: true
  } })
}

beforeEach(async () => {
  await db.webhookDelivery.deleteMany()
  await db.subscription.deleteMany()
  await db.setting.deleteMany()
  await settings.setSetting('timezone', 'UTC')
  await settings.setSetting('notificationWebhook', {
    enabled: true, url: sink, requestMethod: 'POST', headers: 'Content-Type: text/plain',
    payloadTemplate: '{{subscription_name}}', ignoreSsl: false
  })
  await settings.setSetting('smtpConfig', {
    host: 'smtp.invalid', port: 587, secure: false, username: 'test', password: 'test',
    from: 'test@example.invalid', to: 'sink@example.invalid'
  })
  await settings.setSetting('emailNotificationsEnabled', true)
  await subscribe('Alpha')
  sendMail.mockReset().mockResolvedValue({})
  bodies.length = 0
  respond = res => { res.end('ok') }
})

async function manual(dryRun = false) {
  const response = await app.inject({
    method: 'POST', url: '/notifications/scan-debug', payload: { dryRun, now: now.toISOString() }
  })
  expect(response.statusCode, response.body).toBe(200)
  return response.json().data
}

describe('overlapping scheduled and manual reminders', () => {
  it('uses the actual scan minute when auto-renewal crosses the reminder time', async () => {
    const { startSchedulers } = await import('../../src/services/scheduler.service')
    const subscriptions = await import('../../src/services/subscription.service')
    const renew = vi.spyOn(subscriptions, 'autoRenewDueSubscriptions').mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2026-05-01T09:00:01Z'))
      return 0
    })
    schedule.mockClear()
    startSchedulers()
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-01T08:59:59Z') })
    try {
      await schedule.mock.calls[1][1]()
      expect(renew).toHaveBeenCalledOnce()
      expect(bodies).toEqual(['Alpha'])
      expect(sendMail).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      renew.mockRestore()
    }
  })

  it('does not expire or send overdue alerts for unsettled auto-renewals when the renewal step fails', async () => {
    const { startSchedulers } = await import('../../src/services/scheduler.service')
    const renewal = await subscribe('Automatic')
    await db.subscription.update({ where: { id: renewal.id }, data: {
      nextRenewalDate: new Date('2026-04-30T00:00:00Z'), autoRenew: true, overdueReminderRules: '1&08:00;'
    } })
    schedule.mockClear()
    startSchedulers()
    const tick = schedule.mock.calls[1][1]
    const read = () => db.subscription.findUniqueOrThrow({ where: { id: renewal.id } })
    await db.$executeRaw`CREATE TRIGGER refuse_payment BEFORE INSERT ON PaymentRecord
      BEGIN SELECT RAISE(ABORT, 'temporary transaction failure'); END`
    vi.useFakeTimers({ toFake: ['Date'], now })
    try {
      await tick()
      await db.$executeRaw`DROP TRIGGER refuse_payment`
      const first = await read()
      expect(first.nextRenewalDate).toEqual(new Date('2026-04-30T00:00:00Z'))
      const firstBodies = [...bodies]
      await tick()
      expect((await read()).nextRenewalDate).toEqual(new Date('2026-05-30T00:00:00Z'))
      expect(await db.paymentRecord.count({ where: { subscriptionId: renewal.id } })).toBe(1)
      expect({ status: first.status, firstBodies, bodies }).toEqual({
        status: 'active', firstBodies: ['Alpha'], bodies: ['Alpha']
      })
      expect(sendMail).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      await db.$executeRaw`DROP TRIGGER IF EXISTS refuse_payment`
    }
  })

  it('keeps a partially delivered period across pause, retention cleanup and resume', async () => {
    const { scanNotificationPlans } = await import('../../src/services/notification-plan.service')
    const { cleanupOldNotificationDedupSettings } = await import('../../src/services/channel-notification.service')
    const { id } = await db.notificationPlan.create({ data: {
      subscriptionId: 'Alpha', name: 'Repeat', currency: 'CNY', intervalUnit: 'month',
      nextDate: new Date('2026-05-01T00:00:00Z')
    } })
    respond = res => { res.writeHead(503).end() }
    await scanNotificationPlans(now)
    expect(sendMail).toHaveBeenCalledOnce()
    await db.notificationPlan.update({ where: { id }, data: { enabled: false } })
    await db.setting.updateMany({
      where: { key: { startsWith: 'notification:email:' } }, data: { updatedAt: now }
    })
    const later = new Date('2026-06-02T09:30:00Z')
    await cleanupOldNotificationDedupSettings(later)
    await db.notificationPlan.update({ where: { id }, data: { enabled: true } })
    respond = res => { res.writeHead(204).end() }
    await scanNotificationPlans(later)
    expect(await db.notificationPlan.findUniqueOrThrow({ where: { id } })).toMatchObject({
      nextDate: new Date('2026-07-01T00:00:00Z')
    })
    expect(bodies).toHaveLength(2)
    expect(sendMail).toHaveBeenCalledOnce()
  })

  it('never posts one pending delivery twice and keeps dry runs independent', async () => {
    let held: ServerResponse | undefined
    respond = res => {
      if (held) res.writeHead(503).end('duplicate')
      else held = res
    }
    const scheduled = scan(now)
    try {
      await vi.waitFor(() => expect(bodies).toEqual(['Alpha']))
      const preview = await manual(true)
      expect(preview.matchedReminderCount).toBe(1)
      expect(preview.notifications[0].channelResults).toEqual([])
      const other = await manual()
      expect(bodies).toEqual(['Alpha'])
      expect(other.notifications[0].channelResults).toContainEqual({
        channel: 'webhook', status: 'skipped', message: 'webhook_in_progress'
      })
    } finally {
      held?.end('ok')
      await scheduled
    }
    await manual()
    expect(bodies).toEqual(['Alpha'])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'success', attemptCount: 1 }])
  })

  it('sends only the additional subscription when a later merged scan overlaps a single email', async () => {
    let release!: () => void
    sendMail.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const scheduled = scan(now)
    try {
      await vi.waitFor(() => expect(sendMail).toHaveBeenCalledOnce())
      await subscribe('Bravo')
      await manual()
      expect(sendMail).toHaveBeenCalledTimes(2)
      expect(sendMail.mock.calls[1][0].text).toContain('Bravo')
      expect(sendMail.mock.calls[1][0].text).not.toContain('Alpha')
    } finally {
      release?.()
      await scheduled
    }
    await manual()
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(bodies).toEqual(['Alpha', 'Bravo'])
  })

  it('releases failed deliveries for an explicit retry and skips already successful channels', async () => {
    respond = res => { res.writeHead(503).end('unavailable') }
    await scan(now)
    respond = res => { res.end('ok') }
    await manual()
    await manual()
    expect(bodies).toEqual(['Alpha', 'Alpha'])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'success', attemptCount: 2 }])
  })

  it('sends only new entries while a merged webhook is held and retries the failed group alone', async () => {
    await subscribe('Bravo')
    let held: ServerResponse | undefined
    respond = res => {
      if (!held) held = res
      else res.end('ok')
    }
    const scheduled = scan(now)
    try {
      await vi.waitFor(() => expect(bodies).toHaveLength(1))
      await subscribe('Charlie')
      await manual()
      await manual()
      expect(bodies).toHaveLength(2)
      expect(bodies[1]).toBe('Charlie')
    } finally {
      held?.writeHead(503).end()
      await scheduled
    }
    await manual()
    await manual()
    expect(bodies).toEqual([bodies[0], 'Charlie', bodies[0]])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany({ orderBy: { subscriptionId: 'asc' } })).toMatchObject([
      { subscriptionId: 'Alpha', status: 'success', attemptCount: 2 },
      { subscriptionId: 'Bravo', status: 'success', attemptCount: 2 },
      { subscriptionId: 'Charlie', status: 'success', attemptCount: 1 }
    ])
  })

  it('coalesces eight simultaneous manual and scheduled scans per channel', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => i % 2 ? scan(now) : manual()))
    expect(bodies).toEqual(['Alpha'])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'success', attemptCount: 1 }])
  })

  it('keeps totals in their original currency and retries only the failed currency group', async () => {
    await subscribe('Bravo')
    await subscribe('Charlie')
    await db.subscription.update({ where: { id: 'Bravo' }, data: { currency: 'USD' } })
    await settings.setSetting('notificationWebhook', {
      enabled: true, url: sink, requestMethod: 'POST', headers: 'Content-Type: text/plain',
      payloadTemplate: '{{subscription_amount}} {{subscription_currency}}', ignoreSsl: false
    })
    respond = res => { res.writeHead(bodies.at(-1) === '10 USD' ? 503 : 200).end() }
    const first = await scan(now)
    expect([...bodies].sort()).toEqual(['10 USD', '20 CNY'])
    expect(first.notifications[0].channelResults[0].status).toBe('failed')
    respond = res => { res.end('ok') }
    await manual()
    await manual()
    expect(bodies.slice(2)).toEqual(['10 USD'])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(sendMail.mock.calls[0][0].text).toContain('10 USD')
    expect(sendMail.mock.calls[0][0].text).toContain('10 CNY')
  })

  it('preserves literal subscription fields and emits valid JSON with the default template', async () => {
    const name = 'Movies "paid" $& {{subscription_currency}}'
    const notes = 'Line one\nLine two\\end'
    await db.subscription.update({ where: { id: 'Alpha' }, data: { name, notes } })
    await settings.setSetting('notificationWebhook', { enabled: true, url: sink })
    await scan(now)
    expect(JSON.parse(bodies[0]).subscription).toMatchObject({ name, notes })
  })

  it('releases a rejected email without repeating the successful webhook', async () => {
    sendMail.mockRejectedValueOnce(new Error('smtp rejected'))
    await scan(now)
    await manual()
    await manual()
    expect(bodies).toEqual(['Alpha'])
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  it('never marks an unfollowed redirect as delivered, including the settings test', async () => {
    const { sendTestWebhookNotification } = await import('../../src/services/webhook.service')
    respond = res => { res.writeHead(307, { Location: '/elsewhere' }).end() }
    await expect(sendTestWebhookNotification()).rejects.toThrow('HTTP 307')
    const result = await scan(now)
    expect(result.notifications[0].channelResults).toContainEqual({
      channel: 'webhook', status: 'failed', message: 'webhook_http_307'
    })
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'failed', responseCode: 307 }])
    respond = res => { res.writeHead(204).end() }
    await manual()
    await manual()
    expect(bodies).toHaveLength(3)
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'success', responseCode: 204, attemptCount: 2 }])
  })

  it('retains a bounded diagnostic preview for a large reply without resending the accepted reminder', async () => {
    respond = res => { res.write('accepted'); res.end('x'.repeat(512 * 1024)) }
    await scan(now)
    await manual()
    expect(bodies).toEqual(['Alpha'])
    const record = await db.webhookDelivery.findFirstOrThrow()
    expect(record.status).toBe('success')
    expect(record.responseBody?.length).toBeLessThan(66000)
    expect(record.responseBody).toMatch(/^accepted.*\[truncated\]$/s)
  })

  it.each(['timeout', 'interrupted'])('releases a webhook after a %s response and continues to email', async failure => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    let pending: ServerResponse | undefined
    respond = res => {
      pending = res
      if (failure === 'interrupted') res.write('partial')
    }
    const running = scan(now)
    try {
      await vi.waitFor(() => expect(bodies).toEqual(['Alpha']))
      if (failure === 'interrupted') pending!.destroy()
      else controller.abort()
      const finished = await Promise.race([
        running, new Promise<null>(resolve => { setTimeout(() => resolve(null), 750).unref() })
      ])
      expect(finished, 'a broken receiver must not hold the rest of the scan').not.toBeNull()
      expect(finished!.notifications[0].channelResults[0].status).toBe('failed')
      expect(timeout).toHaveBeenCalledWith(15000)
      expect(sendMail).toHaveBeenCalledOnce()
    } finally {
      timeout.mockRestore()
      pending?.end()
    }
    respond = res => { res.end('ok') }
    await manual()
    expect(bodies).toEqual(['Alpha', 'Alpha'])
    expect(sendMail).toHaveBeenCalledOnce()
    expect(await db.webhookDelivery.findMany()).toMatchObject([{ status: 'success', attemptCount: 2 }])
  })
})
