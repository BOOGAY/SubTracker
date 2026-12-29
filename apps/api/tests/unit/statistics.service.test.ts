import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RESEND_API_URL } from '@subtracker/shared'

const { findManySubscriptionsMock, findManyTagsMock, statisticsSettings } = vi.hoisted(() => ({
  findManySubscriptionsMock: vi.fn(),
  findManyTagsMock: vi.fn(),
  statisticsSettings: {
    enableTagBudgets: false,
    monthlyBudgetBase: null as number | null,
    yearlyBudgetBase: null as number | null,
    tagBudgets: {} as Record<string, number>
  }
}))

vi.mock('../../src/db', () => ({
  prisma: {
    subscription: {
      findMany: findManySubscriptionsMock
    },
    tag: {
      findMany: findManyTagsMock
    }
  }
}))

vi.mock('../../src/services/exchange-rate.service', () => ({
  ensureExchangeRates: vi.fn(async () => ({
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai',
    rates: {}
  }))
}))

vi.mock('../../src/services/settings.service', () => ({
  getAppSettings: vi.fn(async () => ({
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai',
    defaultNotifyDays: 3,
    rememberSessionDays: 7,
    notifyOnDueDay: true,
    monthlyBudgetBase: statisticsSettings.monthlyBudgetBase,
    yearlyBudgetBase: statisticsSettings.yearlyBudgetBase,
    enableTagBudgets: statisticsSettings.enableTagBudgets,
    overdueReminderDays: [1, 2, 3],
    tagBudgets: statisticsSettings.tagBudgets,
    emailNotificationsEnabled: false,
    emailProvider: 'smtp',
    pushplusNotificationsEnabled: false,
    telegramNotificationsEnabled: false,
    serverchanNotificationsEnabled: false,
    gotifyNotificationsEnabled: false,
    barkNotificationsEnabled: false,
    notifyxNotificationsEnabled: false,
    appriseNotificationsEnabled: false,
    smtpConfig: {
      host: '',
      port: 587,
      secure: false,
      username: '',
      password: '',
      from: '',
      to: ''
    },
    resendConfig: {
      apiBaseUrl: DEFAULT_RESEND_API_URL,
      apiKey: '',
      from: '',
      to: ''
    },
    pushplusConfig: {
      token: '',
      topic: ''
    },
    telegramConfig: {
      botToken: '',
      chatId: ''
    },
    serverchanConfig: {
      sendkey: ''
    },
    gotifyConfig: {
      url: '',
      token: '',
      ignoreSsl: false
    },
    barkConfig: {
      serverUrl: '',
      deviceKey: '',
      isArchive: false
    },
    notifyxConfig: {
      apiKey: '',
      team: ''
    },
    appriseConfig: {
      apiBaseUrl: '',
      key: '',
      ignoreSsl: false,
      targets: [],
      lastSyncStatus: 'idle',
      lastSyncAt: null,
      lastSyncError: null
    },
    aiConfig: {
      enabled: false,
      dashboardSummaryEnabled: false,
      providerPreset: 'custom',
      providerName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      timeoutMs: 30000,
      promptTemplate: '',
      dashboardSummaryPromptTemplate: '',
      capabilities: {
        vision: false,
        structuredOutput: true
      }
    }
  })),
  getResolvedAppLocale: vi.fn(async () => 'zh-CN')
}))

vi.mock('../../src/services/worker-lite-repository.service', () => ({
  listStatisticsSubscriptionsLite: findManySubscriptionsMock,
  listTagsLite: findManyTagsMock
}))

import { getBudgetStatistics, getOverviewStatistics } from '../../src/services/statistics.service'
import * as projections from '../../src/services/projected-renewal.service'

function createSubscription(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `sub-${id}`,
    description: '',
    amount: 10,
    currency: 'CNY',
    billingIntervalCount: 1,
    billingIntervalUnit: 'month',
    autoRenew: true,
    startDate: new Date('2026-01-01'),
    nextRenewalDate: new Date('2026-02-01'),
    notifyDaysBefore: 3,
    webhookEnabled: true,
    notes: '',
    status: 'active',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    tags: [],
    ...overrides
  }
}

describe('statistics service', () => {
  beforeEach(() => {
    statisticsSettings.enableTagBudgets = false
    statisticsSettings.monthlyBudgetBase = null
    statisticsSettings.yearlyBudgetBase = null
    statisticsSettings.tagBudgets = {}
    findManyTagsMock.mockReset()
    findManySubscriptionsMock.mockReset()
    findManyTagsMock.mockResolvedValue([])
  })

  it.each([
    { amount: 799.99, status: 'normal', overBudget: 0 },
    { amount: 800, status: 'warning', overBudget: 0 },
    { amount: 1000, status: 'warning', overBudget: 0 },
    { amount: 1000.01, status: 'over', overBudget: 0.01 }
  ])('uses the monetary boundary for monthly, yearly and tag alerts at $amount', async ({ amount, status, overBudget }) => {
    Object.assign(statisticsSettings, {
      enableTagBudgets: true, monthlyBudgetBase: 1000, yearlyBudgetBase: 12000, tagBudgets: { video: 1000 }
    })
    findManySubscriptionsMock.mockResolvedValue([createSubscription('monthly', {
      amount, tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })])
    const result = await getBudgetStatistics()
    expect(result.budgetSummary?.monthly).toMatchObject({ spent: amount, status, overBudget })
    expect(result.budgetSummary?.yearly).toMatchObject({ status, overBudget: overBudget * 12 })
    expect(result.tagBudgetUsage).toMatchObject([{ spent: amount, status, overBudget }])
    expect(result.tagBudgetSummary).toMatchObject({
      warningCount: Number(status === 'warning'), overBudgetCount: Number(status === 'over')
    })
  })

  it('uses the same cent-rounded monthly amount for annual subscriptions and their tags', async () => {
    Object.assign(statisticsSettings, {
      enableTagBudgets: true, monthlyBudgetBase: 0.01, yearlyBudgetBase: 0.13, tagBudgets: { video: 0.01 }
    })
    findManySubscriptionsMock.mockResolvedValue([createSubscription('yearly', {
      amount: 0.13, billingIntervalUnit: 'year', tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })])
    const result = await getOverviewStatistics()
    const expected = { spent: 0.01, ratio: 1, overBudget: 0, status: 'warning' }
    expect(result.budgetSummary?.monthly).toMatchObject(expected)
    expect(result.tagBudgetUsage).toMatchObject([expected])
    expect(result.budgetSummary?.yearly).toMatchObject({ ...expected, spent: 0.13 })
  })

  it('preserves disabled monthly and absent yearly limits', async () => {
    statisticsSettings.monthlyBudgetBase = 0
    findManySubscriptionsMock.mockResolvedValue([createSubscription('monthly')])
    const result = await getBudgetStatistics()
    expect(result.budgetSummary?.monthly).toMatchObject({ budget: 0, ratio: null, overBudget: 0, status: 'normal' })
    expect(result.budgetSummary?.yearly).toMatchObject({ budget: null, ratio: null, overBudget: 0, status: 'normal' })
  })

  it.each([
    { annual: 0.18, expected: 0.02 }, { annual: 115.02, expected: 9.59 },
    { annual: 115.01, expected: 9.58 }, { annual: 115.03, expected: 9.59 }
  ])('rounds an annual price of $annual consistently at the half-cent boundary', async ({ annual, expected }) => {
    Object.assign(statisticsSettings, {
      enableTagBudgets: true, monthlyBudgetBase: 9.58, yearlyBudgetBase: annual, tagBudgets: { video: 9.58 }
    })
    findManySubscriptionsMock.mockResolvedValue([createSubscription('annual', {
      amount: annual, billingIntervalUnit: 'year', tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })])
    const result = await getOverviewStatistics()
    expect(result.monthlyEstimatedBase).toBe(expected)
    expect(result.yearlyEstimatedBase).toBe(annual)
    expect(result.budgetSummary?.monthly.spent).toBe(expected)
    expect(result.tagBudgetUsage[0].spent).toBe(expected)
    expect(result.tagSpend[0].value).toBe(expected)
    expect(result.topSubscriptionsByMonthlyCost[0].monthlyAmountBase).toBe(expected)
    expect(result.renewalModeDistribution[0].amount).toBe(expected)
  })

  it('adds fractions before rounding the monthly total', async () => {
    findManySubscriptionsMock.mockResolvedValue(['a', 'b', 'c'].map(id => createSubscription(id, {
      amount: 0.06, billingIntervalUnit: 'year'
    })))
    const result = await getOverviewStatistics()
    expect(result.monthlyEstimatedBase).toBe(0.02)
    expect(result.yearlyEstimatedBase).toBe(0.18)
  })

  it.each([
    { amount: 0.22, monthly: 0.06, yearly: 0.66, status: 'over' },
    { amount: 0.21, monthly: 0.05, yearly: 0.63, status: 'warning' }
  ])('keeps recurring monthly fractions of $amount on the right side of half a cent', async ({ amount, monthly, yearly, status }) => {
    Object.assign(statisticsSettings, {
      enableTagBudgets: true, monthlyBudgetBase: 0.05, tagBudgets: { video: 0.05 }
    })
    findManySubscriptionsMock.mockResolvedValue(['a', 'b', 'c'].map(id => createSubscription(id, {
      amount, billingIntervalUnit: 'year', tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })))
    const result = await getOverviewStatistics()
    expect(result.monthlyEstimatedBase).toBe(monthly)
    expect(result.yearlyEstimatedBase).toBe(yearly)
    expect(result.budgetSummary?.monthly).toMatchObject({ spent: monthly, status })
    expect(result.tagBudgetUsage[0]).toMatchObject({ spent: monthly, status })
    expect(result.renewalModeDistribution[0].amount).toBe(monthly)
  })

  it('reports spending against an explicit zero tag limit without inventing a percentage', async () => {
    statisticsSettings.enableTagBudgets = true
    statisticsSettings.tagBudgets = { video: 0 }
    findManySubscriptionsMock.mockResolvedValue([createSubscription('monthly', {
      amount: 10, tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })])
    const result = await getBudgetStatistics()
    expect(result.tagBudgetSummary).toMatchObject({ configuredCount: 1, overBudgetCount: 1 })
    expect(result.tagBudgetUsage).toMatchObject([{ budget: 0, spent: 10, ratio: null, overBudget: 10, status: 'over' }])
  })

  it('lists a breached zero limit ahead of unused limits without assigning a ratio', async () => {
    statisticsSettings.enableTagBudgets = true
    statisticsSettings.tagBudgets = { video: 0, idle: 100 }
    findManyTagsMock.mockResolvedValue([{ id: 'idle', name: 'Idle' }])
    findManySubscriptionsMock.mockResolvedValue([createSubscription('video', {
      tags: [{ tag: { id: 'video', name: 'Video', sortOrder: 0 } }]
    })])
    const result = await getBudgetStatistics()
    expect(result.tagBudgetUsage.map(item => item.tagId)).toEqual(['video', 'idle'])
    expect(result.tagBudgetSummary?.topTags.map(item => item.tagId)).toEqual(['idle'])
  })

  it('counts exactly seven and thirty local dates including today, independent of the hour', async () => {
    vi.useFakeTimers()
    try {
      const midnight = Date.parse('2026-02-01T00:00:00+08:00')
      findManySubscriptionsMock.mockResolvedValue([-1, 0, 6, 7, 29, 30].map(offset => createSubscription(String(offset), {
        nextRenewalDate: new Date(midnight + offset * 86400000), billingIntervalUnit: 'year'
      })))
      for (const hour of [0, 12, 23]) {
        vi.setSystemTime(midnight + hour * 3600000)
        const result = await getOverviewStatistics()
        expect(result.upcoming7Days).toBe(2)
        expect(result.upcoming30Days).toBe(4)
        expect(result.upcomingRenewals.map(item => item.id)).toEqual(['0', '6', '7', '29'])
        expect(result.upcomingByDay).toHaveLength(90)
        expect(result.upcomingByDay[0]).toMatchObject({ date: '2026-02-01', count: 1 })
        expect(result.upcomingByDay.at(-1)?.date).toBe('2026-05-01')
        expect(result.monthlyTrend).toHaveLength(12)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses identical budget totals without projecting a year of events for a budget request', async () => {
    findManySubscriptionsMock.mockResolvedValue([createSubscription('daily', { billingIntervalUnit: 'day' })])
    const overview = await getOverviewStatistics()
    const project = vi.spyOn(projections, 'projectRenewalEvents')
    try {
      const budgets = await getBudgetStatistics()
      expect(budgets.budgetSummary).toEqual(overview.budgetSummary)
      expect(budgets.tagBudgetUsage).toEqual(overview.tagBudgetUsage)
      expect(project).not.toHaveBeenCalled()
    } finally {
      project.mockRestore()
    }
  })

  it('keeps legacy zero and reversed intervals out of monthly estimates', async () => {
    findManySubscriptionsMock.mockResolvedValue([
      createSubscription('good'), createSubscription('zero', { billingIntervalCount: 0 }),
      createSubscription('reverse', { billingIntervalCount: -2 })
    ])
    const result = await getOverviewStatistics()
    expect(result).toMatchObject({ monthlyEstimatedBase: 10, yearlyEstimatedBase: 120, activeSubscriptions: 3 })
    expect(result.topSubscriptionsByMonthlyCost.every(item => Number.isFinite(item.monthlyAmountBase))).toBe(true)
  })

  it('returns top subscriptions sorted by monthly normalized cost and limited to 10', async () => {
    findManySubscriptionsMock.mockResolvedValue([
      createSubscription('yearly', { name: 'Yearly', amount: 1200, billingIntervalUnit: 'year' }),
      createSubscription('monthly', { name: 'Monthly', amount: 50, billingIntervalUnit: 'month' }),
      createSubscription('paused', { name: 'Paused', amount: 999, status: 'paused' }),
      ...Array.from({ length: 12 }, (_, index) =>
        createSubscription(`extra-${index}`, { name: `Extra ${index}`, amount: index + 1, billingIntervalUnit: 'month' })
      )
    ])

    const result = await getOverviewStatistics()

    expect(result.topSubscriptionsByMonthlyCost).toHaveLength(10)
    expect(result.topSubscriptionsByMonthlyCost[0]).toMatchObject({
      id: 'yearly',
      name: 'Yearly',
      monthlyAmountBase: 100,
      baseCurrency: 'CNY'
    })
    expect(result.topSubscriptionsByMonthlyCost.some((item) => item.id === 'paused')).toBe(false)
  })

  it('does not load tag budgets when tag budgets are disabled', async () => {
    findManySubscriptionsMock.mockResolvedValue([createSubscription('monthly')])

    await getOverviewStatistics()

    expect(findManyTagsMock).not.toHaveBeenCalled()
  })

  it('preserves unaffected tag budgets without ranking partially priced categories', async () => {
    statisticsSettings.enableTagBudgets = true
    statisticsSettings.tagBudgets = { video: 12, work: 8 }
    const video = { tag: { id: 'video', name: 'Video', sortOrder: 0 } }
    const work = { tag: { id: 'work', name: 'Work', sortOrder: 1 } }
    findManySubscriptionsMock.mockResolvedValue([
      createSubscription('shared', { tags: [video, work] }),
      createSubscription('missing', { tags: [video], currency: 'USD' })
    ])
    const result = await getBudgetStatistics()
    expect(result.budgetSummary).toBeNull()
    expect(result.tagBudgetUsage).toMatchObject([{ name: 'Work', spent: 5, budget: 8 }])
    expect(result.unpricedTagBudgets).toEqual([{ tagId: 'video', name: 'Video', budget: 12 }])
    expect(result.tagBudgetSummary).toMatchObject({
      configuredCount: 2, warningCount: null, overBudgetCount: null, topTags: []
    })
  })

  it('excludes paused subscriptions from tag budget spend', async () => {
    statisticsSettings.enableTagBudgets = true
    statisticsSettings.tagBudgets = { tag_video: 100 }
    findManyTagsMock.mockResolvedValue([{ id: 'tag_video', name: 'Video' }])
    findManySubscriptionsMock.mockResolvedValue([
      createSubscription('active-video', {
        amount: 40,
        tags: [{ tag: { id: 'tag_video', name: 'Video', color: '#3b82f6', icon: 'apps-outline', sortOrder: 0 } }]
      }),
      createSubscription('paused-video', {
        amount: 90,
        status: 'paused',
        tags: [{ tag: { id: 'tag_video', name: 'Video', color: '#3b82f6', icon: 'apps-outline', sortOrder: 0 } }]
      })
    ])

    const result = await getOverviewStatistics()

    expect(result.tagBudgetUsage).toEqual([
      expect.objectContaining({
        tagId: 'tag_video',
        spent: 40,
        budget: 100
      })
    ])
  })

  it('keeps overview dto fields for dashboard and statistics pages', async () => {
    statisticsSettings.enableTagBudgets = true
    statisticsSettings.tagBudgets = { tag_video: 100 }
    findManyTagsMock.mockResolvedValue([{ id: 'tag_video', name: 'Video' }])
    findManySubscriptionsMock.mockResolvedValue([
      createSubscription('active-video', {
        amount: 40,
        tags: [{ tag: { id: 'tag_video', name: 'Video', color: '#3b82f6', icon: 'apps-outline', sortOrder: 0 } }]
      })
    ])

    const result = await getOverviewStatistics()

    expect(result).toMatchObject({
      activeSubscriptions: expect.any(Number),
      upcoming7Days: expect.any(Number),
      upcoming30Days: expect.any(Number),
      monthlyEstimatedBase: expect.any(Number),
      yearlyEstimatedBase: expect.any(Number),
      budgetSummary: {
        monthly: expect.any(Object),
        yearly: expect.any(Object)
      },
      statusDistribution: expect.any(Array),
      renewalModeDistribution: expect.any(Array),
      currencyDistribution: expect.any(Array),
      topSubscriptionsByMonthlyCost: expect.any(Array),
      upcomingRenewals: expect.any(Array)
    })
    expect(Array.isArray(result.monthlyTrend)).toBe(true)
    expect(Array.isArray(result.upcomingByDay)).toBe(true)
    expect(result.monthlyTrendMeta).toEqual({
      mode: 'projected',
      months: 12
    })
    expect(result.tagBudgetSummary).not.toBeNull()
    expect(result.tagBudgetUsage).toEqual([
      expect.objectContaining({
        tagId: 'tag_video',
        budget: 100
      })
    ])
  })
})
