import { getMessage } from '@subtracker/shared'
import { prisma } from '../db'
import { ensureExchangeRates } from './exchange-rate.service'
import { convertAmount } from '../utils/money'
import { getAppSettings, getResolvedAppLocale } from './settings.service'
import { projectRenewalEvents } from './projected-renewal.service'
import { formatDateInTimezone } from '../utils/timezone'
import { shiftCalendarDate } from '../utils/calendar-interval'

type BudgetStatus = 'normal' | 'warning' | 'over'

type StatisticsSubscription = Awaited<ReturnType<typeof fetchStatisticsSubscriptions>>[number]
type StatisticsTag = NonNullable<StatisticsSubscription['tags'][number]['tag']>

interface BudgetEntry {
  spent: number
  budget: number | null
  ratio: number | null
  overBudget: number
  status: BudgetStatus
}

interface TagBudgetUsageEntry {
  tagId: string
  name: string
  budget: number
  spent: number
  ratio: number
  remaining: number
  overBudget: number
  status: BudgetStatus
}

interface TopSubscriptionEntry {
  id: string
  name: string
  amount: number
  currency: string
  monthlyAmountBase: number
  baseCurrency: string
}

async function fetchStatisticsSubscriptions() {
  return prisma.subscription.findMany({
    select: {
      id: true,
      name: true,
      amount: true,
      currency: true,
      billingIntervalCount: true,
      billingIntervalUnit: true,
      autoRenew: true,
      nextRenewalDate: true,
      status: true,
      tags: {
        select: {
          tag: {
            select: {
              id: true,
              name: true,
              sortOrder: true
            }
          }
        }
      }
    }
  })
}

function monthlyFactor(unit: string, count: number) {
  if (!Number.isSafeInteger(count) || count <= 0) return 0
  switch (unit) {
    case 'day':
      return 30 / count
    case 'week':
      return 4.345 / count
    case 'month':
      return 1 / count
    case 'quarter':
      return 1 / (count * 3)
    case 'year':
      return 1 / (count * 12)
    default:
      return 1
  }
}

function resolveBudgetStatus(ratio: number | null): BudgetStatus {
  if (ratio === null) return 'normal'
  if (ratio > 1) return 'over'
  if (ratio >= 0.8) return 'warning'
  return 'normal'
}

function buildBudgetEntry(spent: number, budget: number | null | undefined): BudgetEntry {
  const normalizedBudget = budget ?? null
  const ratio = normalizedBudget && normalizedBudget > 0 ? Number((spent / normalizedBudget).toFixed(4)) : null
  const overBudget =
    normalizedBudget && normalizedBudget > 0 ? Number(Math.max(spent - normalizedBudget, 0).toFixed(2)) : 0

  return {
    spent: Number(spent.toFixed(2)),
    budget: normalizedBudget === null ? null : Number(normalizedBudget.toFixed(2)),
    ratio,
    overBudget,
    status: resolveBudgetStatus(ratio)
  }
}

function buildProjectedSeries(
  subscriptions: StatisticsSubscription[],
  baseCurrency: string,
  rates: Awaited<ReturnType<typeof ensureExchangeRates>>,
  timezone: string,
  today: string
) {
  const startMonth = today.slice(0, 7) + '-01'
  const endMonth = shiftCalendarDate(shiftCalendarDate(startMonth, 12, 'month'), -1, 'day')
  const monthlyTrendMap = new Map<string, number>()
  const upcomingMap = new Map<string, { count: number; amount: number }>()

  for (let index = 0; index < 12; index += 1) {
    monthlyTrendMap.set(shiftCalendarDate(startMonth, index, 'month').slice(0, 7), 0)
  }

  for (let index = 0; index < 90; index += 1) {
    upcomingMap.set(shiftCalendarDate(today, index, 'day'), { count: 0, amount: 0 })
  }

  const projectedEvents = projectRenewalEvents(subscriptions, {
    start: startMonth,
    end: endMonth,
    statuses: ['active', 'expired'],
    timezone
  })

  for (const event of projectedEvents) {
    const convertedAmount = convertAmount(event.amount, event.currency, baseCurrency, rates.baseCurrency, rates.rates)
    const dayKey = formatDateInTimezone(event.date, timezone)
    const key = dayKey.slice(0, 7)
    monthlyTrendMap.set(key, (monthlyTrendMap.get(key) ?? 0) + convertedAmount)

    const current = upcomingMap.get(dayKey)
    if (current) {
      current.count += 1
      current.amount += convertedAmount
    }
  }

  return {
    monthlyTrend: Array.from(monthlyTrendMap.entries()).map(([month, amount]) => ({
      month,
      amount: Number(amount.toFixed(2))
    })),
    upcomingByDay: Array.from(upcomingMap.entries()).map(([date, value]) => ({
      date,
      count: value.count,
      amount: Number(value.amount.toFixed(2))
    }))
  }
}

async function buildStatisticsState() {
  const [subscriptions, appSettings, locale] = await Promise.all([
    fetchStatisticsSubscriptions(),
    getAppSettings(),
    getResolvedAppLocale()
  ])
  const tags = appSettings.enableTagBudgets ? await prisma.tag.findMany() : []

  const baseCurrency = appSettings.baseCurrency
  const rates = await ensureExchangeRates(baseCurrency)

  let monthlyEstimatedBase = 0
  let yearlyEstimatedBase = 0

  const tagSpendMap = new Map<string, number>()
  const tagBudgetMap = new Map<string, { name: string; spent: number }>()
  const statusDistributionMap = new Map<string, number>()
  const renewalModeMap = new Map<'auto' | 'manual', { count: number; amount: number }>([
    ['auto', { count: 0, amount: 0 }],
    ['manual', { count: 0, amount: 0 }]
  ])
  const currencyDistributionMap = new Map<string, number>()
  const topSubscriptionsByMonthlyCost: TopSubscriptionEntry[] = []

  for (const subscription of subscriptions) {
    statusDistributionMap.set(subscription.status, (statusDistributionMap.get(subscription.status) ?? 0) + 1)
  }

  const activeSubscriptions = subscriptions.filter((item: StatisticsSubscription) => item.status === 'active')
  const projectedSubscriptions = subscriptions.filter((item: StatisticsSubscription) => ['active', 'expired'].includes(item.status))

  for (const subscription of activeSubscriptions) {
    const baseAmount = convertAmount(
      subscription.amount,
      subscription.currency,
      baseCurrency,
      rates.baseCurrency,
      rates.rates
    )
    const monthly = baseAmount * monthlyFactor(subscription.billingIntervalUnit, subscription.billingIntervalCount)
    monthlyEstimatedBase += monthly
    yearlyEstimatedBase += monthly * 12
    topSubscriptionsByMonthlyCost.push({
      id: subscription.id,
      name: subscription.name,
      amount: subscription.amount,
      currency: subscription.currency,
      monthlyAmountBase: Number(monthly.toFixed(2)),
      baseCurrency
    })

    const modeKey = subscription.autoRenew ? 'auto' : 'manual'
    const currentMode = renewalModeMap.get(modeKey) ?? { count: 0, amount: 0 }
    currentMode.count += 1
    currentMode.amount += monthly
    renewalModeMap.set(modeKey, currentMode)

    currencyDistributionMap.set(
      subscription.currency,
      (currencyDistributionMap.get(subscription.currency) ?? 0) + subscription.amount
    )

    const tags =
      subscription.tags
        .map((item: StatisticsSubscription['tags'][number]) => item.tag)
        .filter((item: StatisticsSubscription['tags'][number]['tag']): item is StatisticsTag => Boolean(item))
        .sort((a: StatisticsTag, b: StatisticsTag) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN')) ?? []

    if (!tags.length) {
      const untaggedLabel = getMessage(locale, 'common.empty.noTags')
      tagSpendMap.set(untaggedLabel, (tagSpendMap.get(untaggedLabel) ?? 0) + monthly)
      continue
    }

    const splitMonthly = monthly / tags.length
    for (const tag of tags) {
      tagSpendMap.set(tag.name, (tagSpendMap.get(tag.name) ?? 0) + splitMonthly)

      if (appSettings.enableTagBudgets) {
        const current = tagBudgetMap.get(tag.id) ?? {
          name: tag.name,
          spent: 0
        }
        current.spent += splitMonthly
        tagBudgetMap.set(tag.id, current)
      }
    }
  }

  const tagBudgetUsage = appSettings.enableTagBudgets
    ? Object.entries(appSettings.tagBudgets)
        .flatMap<TagBudgetUsageEntry>(([tagId, budget]) => {
          const item = tagBudgetMap.get(tagId)
          const name = item?.name ?? tags.find((tag: { id: string; name: string }) => tag.id === tagId)?.name
          if (!name) return []

          const spent = Number((item?.spent ?? 0).toFixed(2))
          const ratio = budget > 0 ? Number((spent / budget).toFixed(4)) : 0
          const remaining = Number(Math.max(budget - spent, 0).toFixed(2))
          const overBudget = Number(Math.max(spent - budget, 0).toFixed(2))

          return [
            {
              tagId,
              name,
              budget: Number(budget.toFixed(2)),
              spent,
              ratio,
              remaining,
              overBudget,
              status: resolveBudgetStatus(ratio)
            }
          ]
        })
        .sort((a, b) => b.ratio - a.ratio || b.spent - a.spent || a.name.localeCompare(b.name, 'zh-CN'))
    : []

  const budgetSummary = {
    monthly: buildBudgetEntry(monthlyEstimatedBase, appSettings.monthlyBudgetBase),
    yearly: buildBudgetEntry(yearlyEstimatedBase, appSettings.yearlyBudgetBase)
  }

  const tagBudgetSummary = appSettings.enableTagBudgets
    ? {
        configuredCount: tagBudgetUsage.length,
        warningCount: tagBudgetUsage.filter((item) => item.status === 'warning').length,
        overBudgetCount: tagBudgetUsage.filter((item) => item.status === 'over').length,
        topTags: tagBudgetUsage.slice(0, 3).map((item) => ({
          tagId: item.tagId,
          name: item.name,
          budget: item.budget,
          spent: item.spent,
          ratio: item.ratio,
          remaining: item.remaining,
          overBudget: item.overBudget,
          status: item.status
        }))
      }
    : null

  return {
    appSettings,
    baseCurrency,
    monthlyEstimatedBase: Number(monthlyEstimatedBase.toFixed(2)),
    yearlyEstimatedBase: Number(yearlyEstimatedBase.toFixed(2)),
    projectedSubscriptions,
    rates,
    budgetSummary,
    tagBudgetUsage,
    tagBudgetSummary,
    statusDistribution: (['active', 'paused', 'cancelled', 'expired'] as const).map((status) => ({
      status,
      count: statusDistributionMap.get(status) ?? 0
    })),
    renewalModeDistribution: [
      {
        autoRenew: true,
        count: renewalModeMap.get('auto')?.count ?? 0,
        amount: Number((renewalModeMap.get('auto')?.amount ?? 0).toFixed(2))
      },
      {
        autoRenew: false,
        count: renewalModeMap.get('manual')?.count ?? 0,
        amount: Number((renewalModeMap.get('manual')?.amount ?? 0).toFixed(2))
      }
    ],
    tagSpend: Array.from(tagSpendMap.entries()).map(([name, value]) => ({
      name,
      value: Number(value.toFixed(2))
    })),
    currencyDistribution: Array.from(currencyDistributionMap.entries()).map(([currency, amount]) => ({
      currency,
      amount: Number(amount.toFixed(2))
    })),
    topSubscriptionsByMonthlyCost: topSubscriptionsByMonthlyCost
      .sort((a, b) => b.monthlyAmountBase - a.monthlyAmountBase || a.name.localeCompare(b.name, 'zh-CN'))
      .slice(0, 10),
    activeSubscriptionCount: activeSubscriptions.length
  }
}

export async function getOverviewStatistics() {
  const state = await buildStatisticsState()
  const { projectedSubscriptions, baseCurrency, rates } = state
  const timezone = state.appSettings.timezone
  const today = formatDateInTimezone(new Date(), timezone)
  const { monthlyTrend, upcomingByDay } = buildProjectedSeries(projectedSubscriptions, baseCurrency, rates, timezone, today)
  // Both windows include today and end at the start of the next local day
  // after the last included date, regardless of when the dashboard was opened.
  const next7 = shiftCalendarDate(today, 7, 'day')
  const next30 = shiftCalendarDate(today, 30, 'day')
  const upcomingRenewals = projectedSubscriptions
    .map(item => ({ item, day: formatDateInTimezone(item.nextRenewalDate, timezone) }))
    .filter(({ day }) => day >= today && day < next30)
    .sort((a, b) => a.item.nextRenewalDate.getTime() - b.item.nextRenewalDate.getTime())
    .map(({ item, day }) => ({
      id: item.id,
      name: item.name,
      nextRenewalDate: day,
      amount: item.amount,
      currency: item.currency,
      convertedAmount: convertAmount(item.amount, item.currency, baseCurrency, rates.baseCurrency, rates.rates),
      status: item.status
    }))

  return {
    activeSubscriptions: state.activeSubscriptionCount,
    upcoming7Days: upcomingRenewals.filter(item => item.nextRenewalDate < next7).length,
    upcoming30Days: upcomingRenewals.length,
    monthlyEstimatedBase: state.monthlyEstimatedBase,
    yearlyEstimatedBase: state.yearlyEstimatedBase,
    monthlyBudgetBase: state.appSettings.monthlyBudgetBase,
    yearlyBudgetBase: state.appSettings.yearlyBudgetBase,
    monthlyBudgetUsageRatio: state.budgetSummary.monthly.ratio,
    yearlyBudgetUsageRatio: state.budgetSummary.yearly.ratio,
    budgetSummary: state.budgetSummary,
    tagBudgetSummary: state.appSettings.enableTagBudgets ? state.tagBudgetSummary : null,
    tagSpend: state.tagSpend,
    monthlyTrend,
    monthlyTrendMeta: {
      mode: 'projected' as const,
      months: 12
    },
    statusDistribution: state.statusDistribution,
    renewalModeDistribution: state.renewalModeDistribution,
    upcomingByDay,
    currencyDistribution: state.currencyDistribution,
    topSubscriptionsByMonthlyCost: state.topSubscriptionsByMonthlyCost,
    tagBudgetUsage: state.appSettings.enableTagBudgets ? state.tagBudgetUsage : [],
    upcomingRenewals
  }
}

export async function getBudgetStatistics() {
  const state = await buildStatisticsState()

  return {
    enabledTagBudgets: state.appSettings.enableTagBudgets,
    budgetSummary: state.budgetSummary,
    tagBudgetSummary: state.appSettings.enableTagBudgets ? state.tagBudgetSummary : null,
    tagBudgetUsage: state.appSettings.enableTagBudgets ? state.tagBudgetUsage : []
  }
}
