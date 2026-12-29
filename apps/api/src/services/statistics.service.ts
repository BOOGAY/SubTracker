import { getMessage, type ReportPricing } from '@subtracker/shared'
import { Prisma } from '@prisma/client'
import { prisma } from '../db'
import { prepareReportConversion } from './report-conversion.service'
import { roundMoney } from '../utils/money'
import { compareBudgetUsage } from '../utils/budget-priority'
import { getAppSettings, getResolvedAppLocale } from './settings.service'
import { projectRenewalEvents, type ProjectedRenewalEvent } from './projected-renewal.service'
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
  ratio: number | null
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

// Prorate in decimal, accumulating fractional cents until the report
// boundary. A yearly price of 115.02 is exactly 9.585 per month.
// Keep guard digits for recurring fractions, without changing Prisma's
// process-wide precision. Three copies of 0.22 / 12 must sum to 0.055.
const Estimate = Prisma.Decimal.clone({ precision: 40 })
const zero = new Estimate(0)

function roundedCost(amount: Prisma.Decimal) {
  return amount.toSignificantDigits(24).toDecimalPlaces(2, Estimate.ROUND_HALF_UP).toNumber()
}

function hasValidCycle(item: StatisticsSubscription) {
  return Number.isSafeInteger(item.billingIntervalCount) && item.billingIntervalCount > 0
}

function monthlyCost(amount: number, unit: string, count: number) {
  const price = new Estimate(amount)
  switch (unit) {
    case 'day':
      return price.times(30).div(count)
    case 'week':
      return price.times('4.345').div(count)
    case 'month':
      return price.div(count)
    case 'quarter':
      return price.div(count * 3)
    case 'year':
      return price.div(count * 12)
    default:
      return price
  }
}

function resolveBudgetStatus(ratio: number | null): BudgetStatus {
  if (ratio === null) return 'normal'
  if (ratio > 1) return 'over'
  if (ratio >= 0.8) return 'warning'
  return 'normal'
}

function buildBudgetEntry(spent: Prisma.Decimal, budget: number | null | undefined): BudgetEntry {
  // Compare the same monetary amounts users see. Rounding the ratio first
  // can turn 799.99/1000 into a warning or miss an excess of one cent.
  const cost = roundedCost(spent)
  const limit = budget == null ? null : roundedCost(new Estimate(budget))
  const ratio = limit && limit > 0 ? Math.round(cost * 100) / Math.round(limit * 100) : null

  return {
    spent: cost,
    budget: limit,
    ratio,
    overBudget: limit && limit > 0 ? roundMoney(Math.max(cost - limit, 0)) : 0,
    status: resolveBudgetStatus(ratio)
  }
}

function buildProjectedSeries(
  events: ProjectedRenewalEvent<StatisticsSubscription>[],
  prices: Map<StatisticsSubscription, number | null>,
  timezone: string,
  today: string
) {
  const startMonth = today.slice(0, 7) + '-01'
  const monthlyTrendMap = new Map<string, number | null>()
  const upcomingMap = new Map<string, { count: number; amount: number | null }>()

  for (let index = 0; index < 12; index += 1) {
    monthlyTrendMap.set(shiftCalendarDate(startMonth, index, 'month').slice(0, 7), 0)
  }

  for (let index = 0; index < 90; index += 1) {
    upcomingMap.set(shiftCalendarDate(today, index, 'day'), { count: 0, amount: 0 })
  }

  for (const event of events) {
    const convertedAmount = prices.get(event.subscription) ?? null
    const dayKey = formatDateInTimezone(event.date, timezone)
    const key = dayKey.slice(0, 7)
    // Once a period has an unpriced item, later priced items cannot restore its total.
    const amount = monthlyTrendMap.get(key)
    monthlyTrendMap.set(key, amount == null || convertedAmount === null ? null : amount + convertedAmount)

    const current = upcomingMap.get(dayKey)
    if (current) {
      current.count += 1
      current.amount = current.amount === null || convertedAmount === null ? null : current.amount + convertedAmount
    }
  }

  return {
    monthlyTrend: Array.from(monthlyTrendMap.entries()).map(([month, amount]) => ({
      month,
      amount: amount === null ? null : Number(amount.toFixed(2))
    })),
    upcomingByDay: Array.from(upcomingMap.entries()).map(([date, value]) => ({
      date,
      count: value.count,
      amount: value.amount === null ? null : Number(value.amount.toFixed(2))
    }))
  }
}

async function buildStatisticsState(includeProjection: boolean) {
  const [subscriptions, appSettings, locale] = await Promise.all([
    fetchStatisticsSubscriptions(),
    getAppSettings(),
    getResolvedAppLocale()
  ])
  const tags = appSettings.enableTagBudgets ? await prisma.tag.findMany() : []

  const baseCurrency = appSettings.baseCurrency

  let monthlyEstimatedBase = zero

  const tagSpendMap = new Map<string, Prisma.Decimal>()
  const tagBudgetMap = new Map<string, { name: string; spent: Prisma.Decimal }>()
  const missingTags = new Map<string, string>()
  const unpricedTagBudgets: ReportPricing['unpricedTagBudgets'] = []
  const statusDistributionMap = new Map<string, number>()
  const renewalModes = {
    auto: { count: 0, amount: zero, complete: true },
    manual: { count: 0, amount: zero, complete: true }
  }
  const currencyDistributionMap = new Map<string, number>()
  const topSubscriptionsByMonthlyCost: TopSubscriptionEntry[] = []

  for (const subscription of subscriptions) {
    statusDistributionMap.set(subscription.status, (statusDistributionMap.get(subscription.status) ?? 0) + 1)
  }

  const activeSubscriptions = subscriptions.filter((item: StatisticsSubscription) => item.status === 'active')
  const timezone = appSettings.timezone
  const today = formatDateInTimezone(new Date(), timezone)
  const start = today.slice(0, 7) + '-01'
  const next30 = shiftCalendarDate(today, 30, 'day')
  const projectedEvents = includeProjection ? projectRenewalEvents(subscriptions, {
    start, end: shiftCalendarDate(shiftCalendarDate(start, 12, 'month'), -1, 'day'), timezone
  }) : []
  const upcoming = includeProjection ? subscriptions
    .filter(item => item.status === 'active' || item.status === 'expired')
    .map(item => ({ item, day: formatDateInTimezone(item.nextRenewalDate, timezone) }))
    .filter(({ day }) => day >= today && day < next30)
    .sort((a, b) => a.item.nextRenewalDate.getTime() - b.item.nextRenewalDate.getTime()) : []

  // Price each subscription only once, even when it occurs every day.
  // An expired item outside both windows has no bearing on the report.
  const needed = new Set(activeSubscriptions.filter(hasValidCycle))
  for (const event of projectedEvents) needed.add(event.subscription)
  for (const { item } of upcoming) needed.add(item)
  const conversion = await prepareReportConversion(baseCurrency, Array.from(needed))
  const prices = new Map<StatisticsSubscription, number | null>()
  const missing = new Set<string>()
  let rateIsStale = false
  for (const item of needed) {
    const amount = conversion.convert(item)
    prices.set(item, amount)
    if (amount === null) missing.add(item.currency)
    else if (conversion.usesStaleRate(item)) rateIsStale = true
  }

  for (const subscription of activeSubscriptions) {
    const currentMode = subscription.autoRenew ? renewalModes.auto : renewalModes.manual
    currentMode.count += 1
    currencyDistributionMap.set(
      subscription.currency,
      (currencyDistributionMap.get(subscription.currency) ?? 0) + subscription.amount
    )
    // Legacy invalid cycles still count, but contribute no estimated spend.
    const validCycle = hasValidCycle(subscription)
    const baseAmount = validCycle ? prices.get(subscription) : 0
    if (baseAmount == null) {
      currentMode.complete = false
      for (const { tag } of subscription.tags) if (tag) missingTags.set(tag.id, tag.name)
      continue
    }
    const monthly = validCycle ? monthlyCost(baseAmount, subscription.billingIntervalUnit, subscription.billingIntervalCount) : zero
    monthlyEstimatedBase = monthlyEstimatedBase.plus(monthly)
    topSubscriptionsByMonthlyCost.push({
      id: subscription.id,
      name: subscription.name,
      amount: subscription.amount,
      currency: subscription.currency,
      monthlyAmountBase: roundedCost(monthly),
      baseCurrency
    })

    currentMode.amount = currentMode.amount.plus(monthly)

    const tags =
      subscription.tags
        .map((item: StatisticsSubscription['tags'][number]) => item.tag)
        .filter((item: StatisticsSubscription['tags'][number]['tag']): item is StatisticsTag => Boolean(item))
        .sort((a: StatisticsTag, b: StatisticsTag) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN')) ?? []

    if (!tags.length) {
      const untaggedLabel = getMessage(locale, 'common.empty.noTags')
      tagSpendMap.set(untaggedLabel, (tagSpendMap.get(untaggedLabel) ?? zero).plus(monthly))
      continue
    }

    const splitMonthly = monthly.div(tags.length)
    for (const tag of tags) {
      tagSpendMap.set(tag.name, (tagSpendMap.get(tag.name) ?? zero).plus(splitMonthly))

      if (appSettings.enableTagBudgets) {
        const current = tagBudgetMap.get(tag.id) ?? {
          name: tag.name,
          spent: zero
        }
        current.spent = current.spent.plus(splitMonthly)
        tagBudgetMap.set(tag.id, current)
      }
    }
  }

  const tagBudgetUsage = appSettings.enableTagBudgets
    ? Object.entries(appSettings.tagBudgets)
        .flatMap<TagBudgetUsageEntry>(([tagId, budget]) => {
          const unpricedName = missingTags.get(tagId)
          if (unpricedName !== undefined) {
            unpricedTagBudgets.push({ tagId, name: unpricedName, budget })
            return []
          }
          const item = tagBudgetMap.get(tagId)
          const name = item?.name ?? tags.find((tag: { id: string; name: string }) => tag.id === tagId)?.name
          if (!name) return []

          const entry = buildBudgetEntry(item?.spent ?? zero, budget)
          const limit = entry.budget ?? 0
          const remaining = roundMoney(Math.max(limit - entry.spent, 0))
          const overBudget = roundMoney(Math.max(entry.spent - limit, 0))

          return [
            {
              tagId,
              name,
              budget: limit,
              spent: entry.spent,
              ratio: entry.ratio,
              remaining,
              overBudget,
              status: overBudget > 0 ? 'over' : entry.status
            }
          ]
        })
        .sort(compareBudgetUsage)
    : []

  const activeComplete = renewalModes.auto.complete && renewalModes.manual.complete
  const budgetSummary = activeComplete ? {
    monthly: buildBudgetEntry(monthlyEstimatedBase, appSettings.monthlyBudgetBase),
    yearly: buildBudgetEntry(monthlyEstimatedBase.times(12), appSettings.yearlyBudgetBase)
  } : null

  const tagsComplete = !unpricedTagBudgets.length
  const tagBudgetSummary = appSettings.enableTagBudgets
    ? {
        configuredCount: tagBudgetUsage.length + unpricedTagBudgets.length,
        warningCount: tagsComplete ? tagBudgetUsage.filter((item) => item.status === 'warning').length : null,
        overBudgetCount: tagsComplete ? tagBudgetUsage.filter((item) => item.status === 'over').length : null,
        topTags: tagsComplete ? tagBudgetUsage.filter(item => item.ratio !== null).slice(0, 3) : []
      }
    : null

  return {
    appSettings,
    pricing: { baseCurrency, missingCurrencies: Array.from(missing).sort(), rateIsStale, unpricedTagBudgets },
    today,
    upcoming,
    projectedEvents,
    prices,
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
        count: renewalModes.auto.count,
        amount: renewalModes.auto.complete ? roundedCost(renewalModes.auto.amount) : null
      },
      {
        autoRenew: false,
        count: renewalModes.manual.count,
        amount: renewalModes.manual.complete ? roundedCost(renewalModes.manual.amount) : null
      }
    ],
    tagSpend: activeComplete ? Array.from(tagSpendMap.entries()).map(([name, value]) => ({
      name,
      value: roundedCost(value)
    })) : [],
    currencyDistribution: Array.from(currencyDistributionMap.entries()).map(([currency, amount]) => ({
      currency,
      amount: Number(amount.toFixed(2))
    })),
    topSubscriptionsByMonthlyCost: activeComplete ? topSubscriptionsByMonthlyCost
      .sort((a, b) => b.monthlyAmountBase - a.monthlyAmountBase || a.name.localeCompare(b.name, 'zh-CN'))
      .slice(0, 10) : [],
    activeSubscriptionCount: activeSubscriptions.length
  }
}

export async function getOverviewStatistics() {
  const state = await buildStatisticsState(true)
  const { today, prices } = state
  const { monthlyTrend, upcomingByDay } = buildProjectedSeries(state.projectedEvents, prices, state.appSettings.timezone, today)
  // Both windows include today and end at the start of the next local day
  // after the last included date, regardless of when the dashboard was opened.
  const next7 = shiftCalendarDate(today, 7, 'day')
  const upcomingRenewals = state.upcoming
    .map(({ item, day }) => ({
      id: item.id,
      name: item.name,
      nextRenewalDate: day,
      amount: item.amount,
      currency: item.currency,
      convertedAmount: prices.get(item) ?? null,
      status: item.status
    }))

  return {
    ...state.pricing,
    activeSubscriptions: state.activeSubscriptionCount,
    upcoming7Days: upcomingRenewals.filter(item => item.nextRenewalDate < next7).length,
    upcoming30Days: upcomingRenewals.length,
    monthlyEstimatedBase: state.budgetSummary?.monthly.spent ?? null,
    yearlyEstimatedBase: state.budgetSummary?.yearly.spent ?? null,
    monthlyBudgetBase: state.appSettings.monthlyBudgetBase,
    yearlyBudgetBase: state.appSettings.yearlyBudgetBase,
    monthlyBudgetUsageRatio: state.budgetSummary?.monthly.ratio ?? null,
    yearlyBudgetUsageRatio: state.budgetSummary?.yearly.ratio ?? null,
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
  const state = await buildStatisticsState(false)

  return {
    ...state.pricing,
    enabledTagBudgets: state.appSettings.enableTagBudgets,
    monthlyBudgetBase: state.appSettings.monthlyBudgetBase,
    yearlyBudgetBase: state.appSettings.yearlyBudgetBase,
    budgetSummary: state.budgetSummary,
    tagBudgetSummary: state.appSettings.enableTagBudgets ? state.tagBudgetSummary : null,
    tagBudgetUsage: state.appSettings.enableTagBudgets ? state.tagBudgetUsage : []
  }
}
