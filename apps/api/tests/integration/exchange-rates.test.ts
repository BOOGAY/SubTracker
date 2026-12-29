import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const provider = vi.fn<typeof fetch>()
const old = new Date('2025-01-01T00:00:00Z')
const previous = { baseCurrency: 'CNY', ratesJson: { CNY: 1, USD: 0.14 }, fetchedAt: old, provider: 'fixture' }
let service: typeof import('../../src/services/exchange-rate.service')

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.stubGlobal('fetch', provider)
  const { setSetting } = await import('../../src/services/settings.service')
  await setSetting('baseCurrency', 'CNY')
  await setSetting('timezone', 'UTC')
  service = await import('../../src/services/exchange-rate.service')
  const { exchangeRateRoutes } = await import('../../src/routes/exchange-rates')
  await exchangeRateRoutes(app)
  const { subscriptionRoutes } = await import('../../src/routes/subscriptions')
  await subscriptionRoutes(app)
  const { calendarRoutes } = await import('../../src/routes/calendar')
  await calendarRoutes(app)
  const { statisticsRoutes } = await import('../../src/routes/statistics')
  await statisticsRoutes(app)
}, 30000)

beforeEach(async () => {
  provider.mockReset()
  await db.exchangeRateSnapshot.deleteMany()
  await db.subscription.deleteMany()
})

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.doUnmock('../../src/db')
  await app.close()
  await dispose()
})

function refresh() {
  return app.inject({ method: 'POST', url: '/exchange-rates/refresh' })
}

describe('calendar pricing and availability', () => {
  const due = new Date('2026-05-08T00:00:00Z')
  function add(currency: string, amount = 5, nextRenewalDate = due) {
    return db.subscription.create({ data: {
      id: currency, name: currency, currency, amount, billingIntervalUnit: 'year',
      startDate: new Date('2025-01-01T00:00:00Z'), nextRenewalDate
    } })
  }
  async function events() {
    const response = await app.inject({ method: 'GET', url: '/calendar/events?start=2026-05-01&end=2026-05-31' })
    expect(response.statusCode, response.body).toBe(200)
    return response.json().data
  }

  it('does not contact the provider for an empty, out-of-range, free or local calendar', async () => {
    provider.mockRejectedValue(new Error('offline'))
    expect(await events()).toEqual([])
    await add('CAD', 7, new Date('2026-04-20T00:00:00Z'))
    await add('CNY')
    await add('USD', 0)
    const rows = await events()
    expect(rows).toHaveLength(2)
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'CNY', convertedAmount: 5 }),
      expect.objectContaining({ currency: 'USD', convertedAmount: 0 })
    ]))
    expect(provider).not.toHaveBeenCalled()
  })

  it('preserves dates and originals offline and converts the same items once rates recover', async () => {
    await add('CNY')
    await add('USD')
    await add('USDT')
    provider.mockRejectedValueOnce(new Error('offline'))
    const offline = await events()
    expect(offline).toHaveLength(3)
    expect(offline).toContainEqual(expect.objectContaining({
      date: '2026-05-08', title: 'USD', currency: 'USD', amount: 5, baseCurrency: 'CNY', convertedAmount: null
    }))
    expect(offline).toContainEqual(expect.objectContaining({ currency: 'CNY', convertedAmount: 5 }))
    expect(provider).toHaveBeenCalledOnce()
    provider.mockResolvedValueOnce(Response.json({ rates: { USD: 0.125 } }))
    const partial = await events()
    expect(partial).toContainEqual(expect.objectContaining({ currency: 'USD', convertedAmount: 40 }))
    expect(partial).toContainEqual(expect.objectContaining({ currency: 'USDT', convertedAmount: null }))
    provider.mockResolvedValueOnce(Response.json({ rates: { USD: 0.125, USDT: 0.2 } }))
    await refresh()
    expect(await events()).toContainEqual(expect.objectContaining({ currency: 'USDT', convertedAmount: 25 }))
    expect(provider).toHaveBeenCalledTimes(3)
    expect(await db.paymentRecord.count()).toBe(0)
  })

  it('identifies an estimate using a retained quote after a refresh failure', async () => {
    await add('USD', 14)
    await db.exchangeRateSnapshot.create({ data: previous })
    provider.mockRejectedValue(new Error('offline'))
    expect(await events()).toMatchObject([{ currency: 'USD', convertedAmount: 100, rateIsStale: true }])
  })
})

describe('statistics with unavailable quotes', () => {
  const today = new Date().toISOString().slice(0, 10)
  function add(currency: string, amount: number, status: 'active' | 'paused' | 'expired' = 'active', date = today) {
    return db.subscription.create({ data: {
      id: currency, name: currency, currency, amount, status,
      billingIntervalUnit: 'month', billingIntervalCount: 1, autoRenew: currency === 'CNY',
      startDate: new Date('2025-01-01T00:00:00Z'), nextRenewalDate: new Date(date)
    } })
  }
  async function report(path = 'overview') {
    const response = await app.inject({ method: 'GET', url: '/statistics/' + path })
    expect(response.statusCode, response.body).toBe(200)
    return response.json().data
  }

  it('needs no provider for empty, local, paused, free and out-of-range expired prices', async () => {
    provider.mockRejectedValue(new Error('offline'))
    expect(await report()).toMatchObject({ activeSubscriptions: 0, monthlyEstimatedBase: 0 })
    await add('CNY', 5)
    await add('USD', 0)
    await add('EUR', 7, 'paused')
    await add('CAD', 7, 'expired', '2099-01-01')
    expect(await report()).toMatchObject({
      baseCurrency: 'CNY', missingCurrencies: [], rateIsStale: false, monthlyEstimatedBase: 5, activeSubscriptions: 2
    })
    expect(await report('budgets')).toMatchObject({ budgetSummary: { monthly: { spent: 5 } } })
    expect(provider).not.toHaveBeenCalled()
  })

  it('does not request missing prices for legacy invalid cycles excluded from estimates', async () => {
    await add('CNY', 5)
    await add('USD', 17, 'active', '2099-01-01')
    await db.subscription.update({ where: { id: 'USD' }, data: { billingIntervalCount: 0 } })
    provider.mockRejectedValue(new Error('offline'))
    expect(await report('budgets')).toMatchObject({ missingCurrencies: [], budgetSummary: { monthly: { spent: 5 } } })
    expect(await report()).toMatchObject({ activeSubscriptions: 2, missingCurrencies: [], monthlyEstimatedBase: 5 })
    expect(provider).not.toHaveBeenCalled()
  })

  it('keeps counts and originals without adding partial totals, then recovers', async () => {
    await add('USD', 3)
    await add('CNY', 5)
    provider.mockRejectedValue(new Error('offline'))
    const overview = await report()
    expect(overview).toMatchObject({
      activeSubscriptions: 2, upcoming7Days: 2, upcoming30Days: 2, baseCurrency: 'CNY',
      monthlyEstimatedBase: null, yearlyEstimatedBase: null, monthlyBudgetUsageRatio: null,
      budgetSummary: null, topSubscriptionsByMonthlyCost: [], tagSpend: [],
      missingCurrencies: ['USD'], rateIsStale: false,
      renewalModeDistribution: [{ count: 1, amount: 5 }, { count: 1, amount: null }]
    })
    expect(overview.upcomingRenewals).toContainEqual(expect.objectContaining({ currency: 'USD', amount: 3, convertedAmount: null }))
    expect(overview.currencyDistribution).toContainEqual({ currency: 'CNY', amount: 5 })
    expect(overview.upcomingByDay[0]).toEqual({ date: today, count: 2, amount: null })
    expect(overview.upcomingByDay[1]).toMatchObject({ count: 0, amount: 0 })
    expect(overview.monthlyTrend[0].amount).toBeNull()
    expect(provider).toHaveBeenCalledOnce()
    expect(await report('budgets')).toMatchObject({ budgetSummary: null, missingCurrencies: ['USD'] })
    provider.mockResolvedValueOnce(Response.json({ rates: { USD: 0.125 } }))
    await refresh()
    expect(await report()).toMatchObject({
      monthlyEstimatedBase: 29, yearlyEstimatedBase: 348, missingCurrencies: [], rateIsStale: false
    })
    expect(await db.paymentRecord.count()).toBe(0)
  })

  it('isolates projection gaps from active budgets and identifies stale estimates', async () => {
    await add('USD', 14, 'expired')
    await add('CNY', 5)
    provider.mockRejectedValue(new Error('offline'))
    expect(await report('budgets')).toMatchObject({
      budgetSummary: { monthly: { spent: 5 } }, missingCurrencies: [], rateIsStale: false
    })
    expect(provider).not.toHaveBeenCalled()
    const incomplete = await report()
    expect(incomplete).toMatchObject({
      monthlyEstimatedBase: 5, budgetSummary: { monthly: { spent: 5 } }, missingCurrencies: ['USD']
    })
    expect(incomplete.upcomingByDay[0]).toMatchObject({ count: 2, amount: null })
    await db.exchangeRateSnapshot.create({ data: previous })
    const stale = await report()
    expect(stale).toMatchObject({ monthlyEstimatedBase: 5, missingCurrencies: [], rateIsStale: true })
    expect(stale.upcomingByDay[0]).toMatchObject({ count: 2, amount: 105 })
    expect(provider).toHaveBeenCalledTimes(2)
  })
})

describe('exchange-rate snapshots and refreshes', () => {
  it.each([
    { base_code: 'USD', rates: { USD: 1, CNY: 7 } },
    { base: 'EUR', rates: { USD: 1.1 } },
    { result: 'error', rates: { USD: 1 } },
    { base: 'CNY', rates: { CNY: 1 } },
    { rates: { CNY: 7, USD: 1 } },
    { rates: { USD: '0.14' } },
    { rates: { USD: -1 } },
    { rates: { USD: 0 } },
    { rates: [1, 2] }
  ])('rejects a mismatched or invalid payload without replacing usable quotes %j', async payload => {
    await db.exchangeRateSnapshot.create({ data: previous })
    provider.mockImplementation(async () => Response.json(payload))
    const response = await refresh()
    expect(response.statusCode).toBe(200)
    expect(response.json().data).toMatchObject({
      isStale: true, rates: previous.ratesJson, fetchedAt: old.toISOString(), provider: 'fixture'
    })
    expect(provider).toHaveBeenCalledOnce()
    expect(await db.exchangeRateSnapshot.findFirst()).toMatchObject({ ...previous, isStale: true })
  })

  it('uses stale data once per failed request and allows an immediate explicit retry', async () => {
    await db.exchangeRateSnapshot.create({ data: previous })
    provider.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ result: 'success', base_code: 'CNY', rates: { CNY: 1, USD: 0.15 } }))
    expect((await refresh()).json().data).toMatchObject({ rates: previous.ratesJson, isStale: true })
    expect(provider).toHaveBeenCalledOnce()
    expect((await refresh()).json().data).toMatchObject({ rates: { USD: 0.15 }, isStale: false })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('does not persist unusable data when there is no prior snapshot', async () => {
    provider.mockResolvedValueOnce(Response.json({ base_code: 'EUR', rates: { USD: 1 } }))
    const result = await refresh()
    expect(result.statusCode).toBeGreaterThanOrEqual(500)
    expect(result.json().error.code).toBe('refresh_failed')
    expect(await db.exchangeRateSnapshot.count()).toBe(0)
  })

  it('keeps local renewals and original currencies available during a first-run outage', async () => {
    provider.mockRejectedValue(new Error('provider unreachable'))
    const { autoRenewDueSubscriptions } = await import('../../src/services/subscription.service')
    const due = new Date('2026-11-01T00:00:00Z')
    await db.subscription.createMany({ data: ['USD', 'CNY'].map(currency => ({
      id: currency === 'USD' ? 'a' : 'b', currency, name: currency, amount: 5, autoRenew: true,
      billingIntervalUnit: 'month' as const, startDate: new Date('2026-01-01T00:00:00Z'), nextRenewalDate: due
    })) })
    expect(await autoRenewDueSubscriptions(due)).toBe(1)
    expect(provider).toHaveBeenCalledOnce()
    expect(await db.paymentRecord.findMany()).toMatchObject([
      { subscriptionId: 'b', amount: 5, baseCurrency: 'CNY', convertedAmount: 5 }
    ])
    const original = await app.inject({ method: 'GET', url: '/subscriptions/a' })
    expect(original.statusCode).toBe(200)
    expect(original.json().data.remainingValueCurrency).toBe('USD')
    const renewal = await app.inject({ method: 'POST', url: '/subscriptions/a/renew', payload: {} })
    expect(renewal.statusCode).toBe(422)
    expect(await db.exchangeRateSnapshot.count()).toBe(0)
    provider.mockResolvedValueOnce(Response.json({ base: 'CNY', rates: { USD: 0.125 } }))
    expect(await autoRenewDueSubscriptions(due)).toBe(1)
    expect(await db.paymentRecord.findFirst({ where: { subscriptionId: 'a' } })).toMatchObject({ convertedAmount: 40 })
  })

  it('never contacts the provider for local renewals and only waits once per foreign batch', async () => {
    provider.mockRejectedValue(new Error('timeout'))
    const ids = ['a', 'b', 'c']
    const due = new Date('2026-11-01T00:00:00Z')
    await db.subscription.createMany({ data: ids.map(id => ({
      id, currency: 'CNY', name: id, amount: 5, autoRenew: true, billingIntervalUnit: 'month' as const,
      startDate: new Date('2026-01-01T00:00:00Z'), nextRenewalDate: due
    })) })
    const batch = () => app.inject({ method: 'POST', url: '/subscriptions/batch/renew', payload: { ids } })
    expect((await batch()).json().data).toMatchObject({ successCount: 3, failureCount: 0 })
    expect(await db.paymentRecord.count()).toBe(3)
    const detail = await app.inject({ method: 'GET', url: '/subscriptions/a' })
    expect(detail.json().data.remainingValueCurrency).toBe('CNY')
    expect(provider).not.toHaveBeenCalled()
    await db.subscription.updateMany({ where: { id: { in: ['a', 'c'] } }, data: { currency: 'USD' } })
    expect((await batch()).json().data).toMatchObject({ successCount: 1, failureCount: 2 })
    expect(provider).toHaveBeenCalledOnce()
    expect(await db.paymentRecord.count()).toBe(4)
    provider.mockResolvedValueOnce(Response.json({ rates: { USD: 0.125 } }))
    expect((await batch()).json().data).toMatchObject({ successCount: 3, failureCount: 0 })
    expect(provider).toHaveBeenCalledTimes(2)
    expect(await db.paymentRecord.count({ where: { convertedAmount: 40 } })).toBe(2)
  })

  it('uses the latest matching payment currency when deciding if the detail needs FX', async () => {
    provider.mockResolvedValueOnce(Response.json({ rates: { USD: 0.125 } }))
    const due = new Date('2027-11-01T00:00:00Z')
    await db.subscription.create({ data: {
      id: 'local', name: 'local', amount: 10, currency: 'CNY', billingIntervalUnit: 'month',
      startDate: new Date('2026-01-01T00:00:00Z'), nextRenewalDate: due
    } })
    const response = await app.inject({ method: 'POST', url: '/subscriptions/local/renew', payload: { amount: 2, currency: 'USD' } })
    expect(response.statusCode).toBe(200)
    await db.exchangeRateSnapshot.deleteMany()
    provider.mockRejectedValue(new Error('offline'))
    const detail = await app.inject({ method: 'GET', url: '/subscriptions/local' })
    expect(detail.json().data.remainingValueCurrency).toBe('USD')
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('keeps the quoted exchange rate independent of cent rounding for small payments', async () => {
    provider.mockResolvedValueOnce(Response.json({ rates: { JPY: 20, KRW: 220 } }))
    const due = new Date('2026-11-01T00:00:00Z')
    await db.subscription.createMany({ data: ['KRW', 'JPY'].map(currency => ({
      id: currency, name: currency, amount: 1, currency, autoRenew: true, billingIntervalUnit: 'month' as const,
      startDate: new Date('2026-01-01T00:00:00Z'), nextRenewalDate: due
    })) })
    const manual = await app.inject({ method: 'POST', url: '/subscriptions/JPY/renew', payload: { amount: 0.01 } })
    expect(manual.statusCode).toBe(200)
    const { autoRenewDueSubscriptions } = await import('../../src/services/subscription.service')
    expect(await autoRenewDueSubscriptions(due)).toBe(1)
    expect(await db.paymentRecord.findMany({ orderBy: { subscriptionId: 'asc' } })).toMatchObject([
      { subscriptionId: 'JPY', convertedAmount: 0, exchangeRate: 0.05 },
      { subscriptionId: 'KRW', convertedAmount: 0, exchangeRate: 0.00454545 }
    ])
  })

  it('does not reuse a previously mislabeled table when the provider is offline', async () => {
    await db.exchangeRateSnapshot.create({ data: {
      ...previous, ratesJson: { CNY: 7, USD: 1 }, fetchedAt: new Date()
    } })
    provider.mockRejectedValue(new Error('offline'))
    await expect(service.ensureExchangeRates('CNY')).rejects.toThrow()
    await expect(service.getLatestSnapshot('CNY')).rejects.toThrow()
    expect(await db.exchangeRateSnapshot.count()).toBe(1)
  })

  it('accepts custom positive rate tables without provider-specific metadata', async () => {
    provider.mockResolvedValueOnce(Response.json({ rates: { EUR: 0.13, USDT: 0.14 } }))
    const snapshot = await service.getLatestSnapshot('cny')
    expect(snapshot).toMatchObject({ baseCurrency: 'CNY', isStale: false, rates: { EUR: 0.13, USDT: 0.14 } })
    expect(provider).toHaveBeenCalledOnce()
    expect(provider.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('shares one in-flight refresh per base and keeps distinct currencies separate', async () => {
    const pending: Array<() => void> = []
    provider.mockImplementation(url => new Promise(resolve => {
      const base = String(url).split('/').pop()
      pending.push(() => resolve(Response.json({ base, rates: { EUR: base === 'CNY' ? 0.13 : 0.95 } })))
    }))
    const work = Promise.all(['cny', 'CNY', 'USD'].map(base => service.refreshExchangeRates(base)))
    await vi.waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(2))
    pending.forEach(release => release())
    const [a, b, c] = await work
    expect(a).toEqual(b)
    expect(c.ratesJson).toEqual({ EUR: 0.95 })
    expect(provider).toHaveBeenCalledTimes(2)
    expect(await db.exchangeRateSnapshot.count()).toBe(2)
  })
})
