import { billingBoundaryDay, calendarDayDifference } from '../utils/calendar-interval'
import { tryConvertAmount } from '../utils/money'
import { formatDateInTimezone, parseDateInTimezone } from '../utils/timezone'

type PaymentRecordLike = {
  amount: number
  currency: string
  periodStart: Date
  periodEnd: Date
  paidAt?: Date
}

type SubscriptionLike = {
  amount: number
  currency: string
  billingIntervalCount: number
  billingIntervalUnit: 'day' | 'week' | 'month' | 'quarter' | 'year'
  startDate: Date
  nextRenewalDate: Date
}

export type SubscriptionRemainingValueSummary = {
  currentCycleStartDate: string
  currentCycleEndDate: string
  remainingDays: number
  remainingRatio: number
  remainingValue: number
  remainingValueCurrency: string
}

function selectAlignedPaymentRecord(subscription: SubscriptionLike, paymentRecords: PaymentRecordLike[]) {
  const targetTime = subscription.nextRenewalDate.getTime()

  return [...paymentRecords]
    .filter((record) => record.periodEnd.getTime() === targetTime)
    .sort((a, b) => {
      const paidAtDelta = (b.paidAt?.getTime() ?? 0) - (a.paidAt?.getTime() ?? 0)
      if (paidAtDelta !== 0) return paidAtDelta
      return b.periodStart.getTime() - a.periodStart.getTime()
    })[0]
}

function resolveFallbackCycleStart(subscription: SubscriptionLike, timezone: string) {
  const previousDay = billingBoundaryDay(
    formatDateInTimezone(subscription.nextRenewalDate, timezone),
    subscription.billingIntervalCount,
    subscription.billingIntervalUnit,
    'previous'
  )
  if (!previousDay) return subscription.startDate
  const derivedStart = parseDateInTimezone(previousDay, timezone)
  const startAt = Math.max(derivedStart.getTime(), subscription.startDate.getTime())
  return new Date(startAt)
}

function resolveCycleBoundaries(subscription: SubscriptionLike, paymentRecords: PaymentRecordLike[], timezone: string) {
  const alignedPayment = selectAlignedPaymentRecord(subscription, paymentRecords)
  const currentCycleEnd = subscription.nextRenewalDate

  if (alignedPayment) {
    return {
      currentCycleStart: alignedPayment.periodStart,
      currentCycleEnd,
      cycleAmount: alignedPayment.amount,
      cycleCurrency: alignedPayment.currency
    }
  }

  return {
    currentCycleStart: resolveFallbackCycleStart(subscription, timezone),
    currentCycleEnd,
    cycleAmount: subscription.amount,
    cycleCurrency: subscription.currency
  }
}

export function calculateSubscriptionRemainingValue(
  subscription: SubscriptionLike,
  paymentRecords: PaymentRecordLike[],
  now: Date,
  timezone: string,
  options?: {
    baseCurrency?: string
    exchangeRatesBaseCurrency?: string
    exchangeRates?: Record<string, number>
  }
): SubscriptionRemainingValueSummary {
  const { currentCycleStart, currentCycleEnd, cycleAmount, cycleCurrency } = resolveCycleBoundaries(
    subscription,
    paymentRecords,
    timezone
  )

  const cycleStartDay = formatDateInTimezone(currentCycleStart, timezone)
  const actualEndDay = formatDateInTimezone(currentCycleEnd, timezone)
  // Legacy rows with an unusable interval can still be viewed and corrected.
  // Use the recorded boundaries if no nominal package duration is available.
  const packageEndDay = billingBoundaryDay(cycleStartDay, subscription.billingIntervalCount, subscription.billingIntervalUnit) ?? actualEndDay
  // The package includes both endpoints. Remaining days exclude today.
  const totalCycleDays = Math.max(calendarDayDifference(packageEndDay, cycleStartDay) + 1, 1)
  const normalizedRemainingDays = Math.max(calendarDayDifference(actualEndDay, formatDateInTimezone(now, timezone)), 0)
  const remainingRatio = Number((normalizedRemainingDays / totalCycleDays).toFixed(4))
  const rawRemainingValue = Number(Math.max(cycleAmount * remainingRatio, 0).toFixed(2))
  // Without a quote the subscription must still open so the user can fix it.
  // Keep both the amount and its unit in the original currency.
  const baseCurrency = options?.baseCurrency?.toUpperCase()
  const converted =
    baseCurrency && options?.exchangeRatesBaseCurrency && options.exchangeRates
      ? tryConvertAmount(
          rawRemainingValue,
          cycleCurrency,
          baseCurrency,
          options.exchangeRatesBaseCurrency,
          options.exchangeRates
        )
      : null

  return {
    currentCycleStartDate: cycleStartDay,
    currentCycleEndDate: actualEndDay,
    remainingDays: normalizedRemainingDays,
    remainingRatio,
    remainingValue: converted ?? rawRemainingValue,
    remainingValueCurrency: converted === null ? cycleCurrency : baseCurrency ?? cycleCurrency
  }
}
