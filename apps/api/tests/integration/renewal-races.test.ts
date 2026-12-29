import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const now = new Date('2026-11-01T16:00:00Z')
const due = new Date('2026-11-01T04:00:00Z')
const next = new Date('2026-11-02T05:00:00Z')
const rates = { baseCurrency: 'USD', rates: { USD: 1, CAD: 1.25 } }
const ensureExchangeRates = vi.fn(async (): Promise<{ baseCurrency: string, rates: Record<string, number> }> => rates)
let service: typeof import('../../src/services/subscription.service')

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.doMock('../../src/services/exchange-rate.service', async importOriginal => ({
    ...await importOriginal<typeof import('../../src/services/exchange-rate.service')>(),
    getBaseCurrency: async () => 'USD', ensureExchangeRates
  }))
  const { setSetting } = await import('../../src/services/settings.service')
  await setSetting('timezone', 'America/New_York')
  service = await import('../../src/services/subscription.service')
  const { subscriptionRoutes } = await import('../../src/routes/subscriptions')
  await subscriptionRoutes(app)
}, 30000)

afterAll(async () => {
  await app.close()
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/exchange-rate.service')
})

beforeEach(async () => {
  ensureExchangeRates.mockReset().mockResolvedValue(rates)
  await db.subscription.deleteMany()
})

function create(id = 'a', nextRenewalDate = due, currency = 'USD') {
  return db.subscription.create({ data: {
    id, name: id, amount: 12, currency, billingIntervalUnit: 'day', autoRenew: true,
    startDate: new Date('2026-01-01T05:00:00Z'), nextRenewalDate
  } })
}

function renew(id = 'a', payload = {}) {
  return app.inject({ method: 'POST', url: '/subscriptions/' + id + '/renew', payload })
}

function version(row: Awaited<ReturnType<typeof create>>) {
  return { nextRenewalDate: row.nextRenewalDate.toISOString(), updatedAt: row.updatedAt.toISOString() }
}

function batch(payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/subscriptions/batch/renew', payload })
}

describe('renewal interleavings with a real SQLite transaction', () => {
  it('checks the full calendar cycle on create and on individual schedule edits', async () => {
    const payload = {
      name: 'Plan', amount: 10, currency: 'USD', startDate: '2026-01-01',
      nextRenewalDate: '2026-11-01', billingIntervalCount: 10000, billingIntervalUnit: 'year'
    }
    const created = await app.inject({ method: 'POST', url: '/subscriptions', payload })
    expect(created.statusCode).toBe(422)
    expect(created.json().error.code).toBe('invalid_billing_interval')
    expect(created.json().error.message).toContain('计费周期')
    const en = await app.inject({ method: 'POST', url: '/subscriptions', payload, headers: { 'accept-language': 'en-US' } })
    expect(en.json().error.message).toContain('billing interval')
    expect(await db.subscription.count()).toBe(0)

    await create()
    const edit = (payload: object) => app.inject({ method: 'PATCH', url: '/subscriptions/a', payload })
    // Ten thousand days fits. The same count in years does not.
    expect((await edit({ billingIntervalCount: 10000 })).statusCode).toBe(200)
    for (const change of [{ billingIntervalUnit: 'year' }, { nextRenewalDate: '9999-12-31' }, { billingIntervalCount: 2147483648 }]) {
      expect((await edit(change)).statusCode).toBe(422)
    }
    expect(await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).toMatchObject({
      billingIntervalCount: 10000, billingIntervalUnit: 'day', nextRenewalDate: due
    })
  })

  it('allows a legacy row with an overflowing cycle to be viewed, paused and repaired', async () => {
    await create()
    await db.subscription.update({ where: { id: 'a' }, data: { billingIntervalCount: 2147483647 } })
    const detail = await app.inject({ method: 'GET', url: '/subscriptions/a' })
    expect(detail.statusCode).toBe(200)
    expect(detail.json().data).toMatchObject({ currentCycleStartDate: '2026-01-01', currentCycleEndDate: '2026-11-01' })
    const edit = (payload: object) => app.inject({ method: 'PATCH', url: '/subscriptions/a', payload })
    expect((await edit({ status: 'paused' })).statusCode).toBe(200)
    expect((await edit({ billingIntervalCount: 1 })).statusCode).toBe(200)
    expect((await renew()).statusCode).toBe(200)
    expect(await db.paymentRecord.count()).toBe(1)
  })

  it.each([0, -1, 2147483647])('refuses an invalid %i-day cycle before fetching rates or writing', async billingIntervalCount => {
    await create()
    await db.subscription.update({ where: { id: 'a' }, data: { billingIntervalCount } })
    const response = await renew()
    expect(response.statusCode).toBe(422)
    expect(response.json().error.code).toBe('invalid_billing_interval')
    expect(ensureExchangeRates).not.toHaveBeenCalled()
    await create('b')
    expect((await batch({ ids: ['a', 'b'] })).json().data).toMatchObject({
      successCount: 1, failureCount: 1, failures: [{ id: 'a' }]
    })
    expect(await db.paymentRecord.findMany()).toMatchObject([{ subscriptionId: 'b' }])
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(due)
  })

  it('never records repeated or backwards periods on successive automatic scans', async () => {
    await create()
    await create('b')
    await create('c')
    await db.subscription.update({ where: { id: 'a' }, data: { billingIntervalCount: 0 } })
    await db.subscription.update({ where: { id: 'b' }, data: { billingIntervalCount: -1 } })
    expect(await service.autoRenewDueSubscriptions(now)).toBe(1)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.findMany()).toMatchObject([{ subscriptionId: 'c', periodStart: due, periodEnd: next }])
  })

  it('skips missing rates before filling the page and catches up after rates recover', async () => {
    const template = await create('valid')
    await db.subscription.createMany({ data: Array.from({ length: 100 }, (_, i) => ({
      ...template, id: 'missing-' + i, currency: i === 0 ? 'EUR' : 'USDT'
    })) })
    expect(await service.autoRenewDueSubscriptions(now)).toBe(1)
    expect(ensureExchangeRates).toHaveBeenCalledOnce()
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.findMany()).toMatchObject([{ subscriptionId: 'valid', convertedAmount: 12 }])
    expect(await db.subscription.count({ where: { nextRenewalDate: due } })).toBe(100)
    const recovered = { baseCurrency: 'USD', rates: { USD: 1, EUR: 0.75 } }
    ensureExchangeRates.mockResolvedValue(recovered)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(1)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.findFirst({ where: { subscriptionId: 'missing-0' } })).toMatchObject({
      currency: 'EUR', amount: 12, convertedAmount: 16, periodStart: due, periodEnd: next
    })
    expect(await db.paymentRecord.count()).toBe(2)
  })

  it('reports a missing rate for manual and bulk renewals without charging that subscription', async () => {
    await create()
    await create('b')
    await db.subscription.update({ where: { id: 'a' }, data: { currency: 'EUR' } })
    const failed = await renew()
    expect(failed.statusCode).toBe(422)
    expect(failed.json().error.code).toBe('exchange_rate_unavailable')
    expect(failed.json().error.message).toContain('汇率')
    const en = await app.inject({ method: 'POST', url: '/subscriptions/a/renew', payload: {},
      headers: { 'accept-language': 'en-US' } })
    expect(en.statusCode).toBe(422)
    expect(en.json().error.message).toMatch(/exchange rate/i)
    const response = (await batch({ ids: ['a', 'b'] })).json().data
    expect(response).toMatchObject({ successCount: 1, failureCount: 1, failures: [{ id: 'a' }] })
    expect(JSON.stringify(response.failures)).toContain('汇率')
    expect(await db.paymentRecord.findMany()).toMatchObject([{ subscriptionId: 'b' }])
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(due)
  })

  it('keeps an unpriced subscription readable and repairable in its original currency', async () => {
    await create()
    await db.subscription.update({ where: { id: 'a' }, data: { currency: 'EUR' } })
    const read = () => app.inject({ method: 'GET', url: '/subscriptions/a' })
    const detail = await read()
    expect(detail.statusCode).toBe(200)
    expect(detail.json().data.remainingValueCurrency).toBe('EUR')
    const edit = await app.inject({ method: 'PATCH', url: '/subscriptions/a', payload: { currency: 'USD' } })
    expect(edit.statusCode).toBe(200)
    expect((await read()).json().data.remainingValueCurrency).toBe('USD')
    expect(await service.autoRenewDueSubscriptions(now)).toBe(1)
  })

  it('does not commit negative rates or an overflowing converted amount', async () => {
    await create()
    await db.subscription.update({ where: { id: 'a' }, data: { currency: 'EUR' } })
    for (const EUR of [-1, Number.MIN_VALUE, NaN, Infinity]) {
      const snapshot = { baseCurrency: 'USD', rates: { USD: 1, EUR } }
      ensureExchangeRates.mockResolvedValue(snapshot)
      expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
      expect((await renew()).statusCode).toBe(422)
    }
    expect(await db.paymentRecord.count()).toBe(0)
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(due)
  })

  it('looks past a page of unrepresentable periods without raising the 100-row limit', async () => {
    const row = await create('bad-0')
    await db.subscription.update({ where: { id: row.id }, data: { billingIntervalCount: 10000, billingIntervalUnit: 'year' } })
    await db.subscription.createMany({ data: Array.from({ length: 200 }, (_, i) => ({
      ...row, id: i < 99 ? 'bad-' + (i + 1) : 'valid-' + i, billingIntervalCount: i < 99 ? 2147483647 : 1
    })) })
    expect(await service.autoRenewDueSubscriptions(now)).toBe(100)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(1)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.count()).toBe(101)
    expect(await db.paymentRecord.count({ where: { subscriptionId: { startsWith: 'bad-' } } })).toBe(0)
  })

  it('commits exactly one of eight concurrent requests for a displayed cycle', async () => {
    const expected = version(await create())
    const responses = await Promise.all(Array.from({ length: 8 }, () => renew('a', { expected })))
    expect(responses.map(response => response.statusCode).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409])
    expect(await db.paymentRecord.count()).toBe(1)
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(next)
  })

  it('rejects a stale tab and allows another explicitly requested period after refreshing', async () => {
    const original = await create('a', due, 'CAD')
    const expected = version(original)
    expect((await renew('a', { expected })).statusCode).toBe(200)
    const stale = await renew('a', { expected })
    expect(stale.statusCode).toBe(409)
    expect(await db.paymentRecord.count()).toBe(1)
    expect(ensureExchangeRates).toHaveBeenCalledOnce()
    const fresh = await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })
    expect((await renew('a', { expected: version(fresh), amount: 3 })).statusCode).toBe(200)
    expect(await db.paymentRecord.count()).toBe(2)
    expect(await db.paymentRecord.findFirst({ where: { amount: 3 } })).toMatchObject({ periodStart: next })
  })

  it('rejects a stale version even when an edit kept the same due date', async () => {
    const original = await create()
    await db.subscription.update({ where: { id: 'a' }, data: {
      status: 'paused', updatedAt: new Date(original.updatedAt.getTime() + 1000)
    } })
    expect((await renew('a', { expected: version(original) })).statusCode).toBe(409)
    expect(await db.paymentRecord.count()).toBe(0)
  })

  it('reports stale batch rows without double billing fresh rows', async () => {
    const first = await create()
    const second = await create('b')
    await service.renewSubscription('a')
    const expected = [second,first].map(row => ({ id: row.id, ...version(row) }))
    const res = await batch({ ids: ['a','b'], expected })
    expect(res.statusCode).toBe(200)
    expect(res.json().data).toMatchObject({ successCount: 1, failureCount: 1, failures: [{id:'a'}] })
    expect(await db.paymentRecord.count()).toBe(2)
  })

  it('pins legacy batch requests at selection time, before waiting for earlier rows', async () => {
    await create('a', due, 'CAD')
    await create('b')
    ensureExchangeRates.mockImplementationOnce(async () => {
      await service.renewSubscription('b')
      return rates
    })
    const res = await batch({ ids: ['a','b'] })
    expect(res.json().data).toMatchObject({ successCount: 1, failureCount: 1, failures: [{id:'b'}] })
    expect(await db.paymentRecord.count()).toBe(2)
  })

  it('rejects duplicate, incomplete and unrelated versions before any batch write', async () => {
    const row = await create()
    await create('b')
    const a = {id:'a',...version(row)}
    for (const expected of [[a], [a,a], [a,{...a,id:'other'}]]) {
      expect((await batch({ ids: ['a','b'], expected })).statusCode).toBe(422)
    }
    expect((await batch({ ids: ['a','a'] })).statusCode).toBe(422)
    expect((await renew('a', { expected: {} })).statusCode).toBe(422)
    expect(await db.paymentRecord.count()).toBe(0)
  })

  it('rolls back the claimed due date if SQLite rejects the payment', async () => {
    await create()
    await db.$executeRaw`CREATE TRIGGER block_test_payment BEFORE INSERT ON PaymentRecord
      BEGIN SELECT RAISE(ABORT, 'fixture storage error'); END`
    try {
      const res = await renew()
      expect(res.statusCode).toBe(500)
      expect(res.body).not.toContain('fixture storage error')
      expect(await db.paymentRecord.count()).toBe(0)
      expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(due)
    } finally {
      await db.$executeRaw`DROP TRIGGER block_test_payment`
    }
    expect((await renew()).statusCode).toBe(200)
  })

  it('keeps a missing subscription distinct from a stale one and skips empty scans', async () => {
    expect((await renew('missing')).statusCode).toBe(404)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(ensureExchangeRates).not.toHaveBeenCalled()
  })

  it('rejects a second manual renewal of the same snapshot without recording another payment', async () => {
    await create('a', due, 'CAD')
    ensureExchangeRates.mockImplementationOnce(async () => {
      expect((await renew()).statusCode).toBe(200)
      return rates
    })
    const res = await renew()
    const payments = await db.paymentRecord.findMany()
    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ periodStart: due, periodEnd: next })
    expect(res.statusCode, res.body).toBe(409)
    expect(res.json().error.code).toBe('renewal_conflict')
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'a' } })).nextRenewalDate).toEqual(next)
  })

  it('skips a changed auto-renewal and continues with the other subscription', async () => {
    await create('a', due, 'CAD')
    await create('b')
    ensureExchangeRates.mockImplementationOnce(async () => {
      await db.subscription.update({ where: { id: 'a' }, data: { status: 'cancelled' } })
      return rates
    })
    const count = await service.autoRenewDueSubscriptions(now)
    expect(await db.subscription.findUnique({ where: { id: 'a' } })).toMatchObject({ status: 'cancelled', nextRenewalDate: due })
    expect(count).toBe(1)
    expect(await db.paymentRecord.findMany()).toMatchObject([{ subscriptionId: 'b', periodEnd: next }])
  })

  it('does not roll a manual renewal back to an old due date during automatic catch-up', async () => {
    await create('a', due, 'CAD')
    ensureExchangeRates.mockImplementationOnce(async () => {
      await service.renewSubscription('a')
      return rates
    })
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.count()).toBe(1)
  })

  it('keeps concurrent amount, currency and schedule edits even if the timestamp is unchanged', async () => {
    const row = await create('a', due, 'CAD')
    ensureExchangeRates.mockImplementationOnce(async () => {
      await db.subscription.update({ where: { id: 'a' }, data: {
        amount: 30, currency: 'CNY', autoRenew: false, updatedAt: row.updatedAt
      } })
      return rates
    })
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.count()).toBe(0)
  })

  it('advances each overdue day once and expires only active, still-overdue rows', async () => {
    const old = new Date('2026-10-30T04:00:00Z')
    await create('a',old)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(3)
    expect(await service.autoRenewDueSubscriptions(now)).toBe(0)
    expect(await db.paymentRecord.count()).toBe(3)
    await create('b',old)
    await create('c',old)
    await db.subscription.update({ where: { id: 'c' }, data: {status:'paused'} })
    expect(await service.reconcileExpiredSubscriptions(now)).toBe(1)
    expect(await service.reconcileExpiredSubscriptions(now)).toBe(0)
    const rows = await db.subscription.findMany({ orderBy: { id: 'asc' } })
    expect(rows.map(item=>item.status)).toEqual(['active','expired','paused'])
  })
})
