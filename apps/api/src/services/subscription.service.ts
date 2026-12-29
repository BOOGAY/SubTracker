import { Prisma, type PaymentRecord } from '@prisma/client'
import { prisma } from '../db'
import { nextBillingDate } from '../utils/date'
import { ensureExchangeRates, ExchangeRateProviderUnavailable, getBaseCurrency } from './exchange-rate.service'
import { tryConvertAmount } from '../utils/money'
import { getAppTimezone } from './settings.service'
import { endOfDayDateInTimezone, startOfDayDateInTimezone } from '../utils/timezone'
import { DEFAULT_APP_LOCALE, getMessage, type AppLocale, type RenewSubscriptionInput } from '@subtracker/shared'

const AUTO_RENEW_BATCH_LIMIT = 100
const AUTO_RENEW_MAX_CYCLES_PER_SUBSCRIPTION = 24

type RenewableSubscription = NonNullable<Awaited<ReturnType<typeof prisma.subscription.findUnique>>>

export class RenewalConflict extends Error {}
export class SubscriptionNotFound extends Error {}
export class InvalidBillingInterval extends Error {}
export class RenewalRateUnavailable extends Error {}

async function foreignRates(baseCurrency: string): Promise<Record<string, number>> {
  try {
    return (await ensureExchangeRates(baseCurrency)).rates
  } catch (error) {
    if (!(error instanceof ExchangeRateProviderUnavailable)) throw error
    return {}
  }
}

// Scope both promises to one scan or request. A local payment never needs
// the provider, and a foreign batch must not wait for one timeout per row.
export function createRenewalQuoter() {
  let base: Promise<string> | undefined
  let foreign: Promise<Record<string, number>> | undefined
  return async (amount: number, paidCurrency: string) => {
    const currency = paidCurrency.toUpperCase()
    const baseCurrency = await (base ??= getBaseCurrency())
    const rates: Record<string, number> = currency === baseCurrency ? {} : await (foreign ??= foreignRates(baseCurrency))
    const convertedAmount = tryConvertAmount(amount, currency, baseCurrency, baseCurrency, rates)
    if (convertedAmount === null) return null
    // A sub-cent payment can round to zero without its exchange rate being zero.
    const unitRate = currency === baseCurrency ? 1 : 1 / rates[currency]
    if (!Number.isFinite(unitRate) || unitRate <= 0) return null
    const exchangeRate = Number(unitRate.toFixed(8)) || unitRate
    return { amount, currency, baseCurrency, convertedAmount, exchangeRate }
  }
}

type RenewalQuote = Pick<PaymentRecord, 'amount' | 'currency' | 'baseCurrency' | 'convertedAmount' | 'exchangeRate'>

async function renewSubscriptionFromSnapshot(
  subscription: RenewableSubscription,
  periodEnd: Date,
  quote: RenewalQuote,
  paidAt?: Date
) {
  const periodStart = subscription.nextRenewalDate

  return prisma.$transaction(async (tx) => {
    // Claim this exact cycle before inserting a payment. An automatic run and a
    // manual request can both have read it before either finished fetching rates.
    const updated = await tx.subscription.update({
      where: {
        id: subscription.id,
        updatedAt: subscription.updatedAt,
        nextRenewalDate: periodStart,
        status: subscription.status,
        autoRenew: subscription.autoRenew,
        amount: subscription.amount,
        currency: subscription.currency,
        billingIntervalCount: subscription.billingIntervalCount,
        billingIntervalUnit: subscription.billingIntervalUnit
      },
      data: { nextRenewalDate: periodEnd, status: 'active' }
    }).catch(error => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null
      throw error
    })
    if (!updated) return null
    const payment = await tx.paymentRecord.create({
      data: {
        subscriptionId: subscription.id,
        ...quote,
        paidAt: paidAt ?? new Date(),
        periodStart,
        periodEnd
      }
    })

    return {
      payment,
      subscription: updated
    }
  })
}

type RenewalOptions = Omit<RenewSubscriptionInput, 'paidAt'> & {
  paidAt?: Date
  timezone?: string
  locale?: AppLocale
}

export async function renewSubscription(subscriptionId: string, options: RenewalOptions = {}, quoteRenewal = createRenewalQuoter()) {
  const { expected, paidAt, amount, currency, timezone, locale = DEFAULT_APP_LOCALE } = options
  const subscription = await prisma.subscription.findUnique({ where: { id: subscriptionId } })
  if (!subscription) {
    throw new SubscriptionNotFound(getMessage(locale, 'api.errors.subscriptions.notFound'))
  }
  if (expected && (
    subscription.nextRenewalDate.getTime() !== Date.parse(expected.nextRenewalDate) ||
    subscription.updatedAt.getTime() !== Date.parse(expected.updatedAt)
  )) {
    throw new RenewalConflict(getMessage(locale, 'api.errors.subscriptions.renewalConflict'))
  }

  const periodEnd = nextBillingDate(subscription, timezone ?? (await getAppTimezone()))
  if (!periodEnd) throw new InvalidBillingInterval(getMessage(locale, 'api.errors.subscriptions.invalidBillingInterval'))
  const quote = await quoteRenewal(amount ?? subscription.amount, currency ?? subscription.currency)
  if (!quote) throw new RenewalRateUnavailable(getMessage(locale, 'api.errors.subscriptions.exchangeRateUnavailable'))

  const result = await renewSubscriptionFromSnapshot(subscription, periodEnd, quote, paidAt)
  if (!result) throw new RenewalConflict(getMessage(locale, 'api.errors.subscriptions.renewalConflict'))
  return result
}

async function findRenewableCycles(todayEnd: Date, timezone: string) {
  const cycles: { subscription: RenewableSubscription; periodEnd: Date; quote: RenewalQuote }[] = []
  const quoteRenewal = createRenewalQuoter()
  let after: Prisma.SubscriptionWhereInput | undefined
  // An invalid page must not starve later rows. Seek by both columns so that
  // identical due dates are stable, and finish selection before updating dates.
  while (cycles.length < AUTO_RENEW_BATCH_LIMIT) {
    const rows = await prisma.subscription.findMany({
      where: {
        autoRenew: true,
        status: { in: ['active', 'expired'] },
        nextRenewalDate: { lte: todayEnd },
        billingIntervalCount: { gt: 0 },
        AND: after
      },
      orderBy: [{ nextRenewalDate: 'asc' }, { id: 'asc' }],
      take: AUTO_RENEW_BATCH_LIMIT
    })
    for (const subscription of rows) {
      const periodEnd = nextBillingDate(subscription, timezone)
      if (!periodEnd) continue
      // Keep a single snapshot for the scan. Unpriced rows must not consume
      // a batch slot, even when an entire page uses unsupported currencies.
      const quote = await quoteRenewal(subscription.amount, subscription.currency)
      if (quote) cycles.push({ subscription, periodEnd, quote })
      if (cycles.length === AUTO_RENEW_BATCH_LIMIT) break
    }
    if (rows.length < AUTO_RENEW_BATCH_LIMIT) break
    const { nextRenewalDate, id } = rows[rows.length - 1]
    after = { OR: [{ nextRenewalDate: { gt: nextRenewalDate } }, { nextRenewalDate, id: { gt: id } }] }
  }
  return cycles
}

export async function autoRenewDueSubscriptions(today = new Date()) {
  const timezone = await getAppTimezone()
  const todayEnd = endOfDayDateInTimezone(today, timezone)
  const dueSubscriptions = await findRenewableCycles(todayEnd, timezone)

  let renewedCount = 0

  for (const cycle of dueSubscriptions) {
    let currentSubscription = cycle.subscription
    let periodEnd: Date | null = cycle.periodEnd
    let guard = 0

    while (
      periodEnd &&
      guard < AUTO_RENEW_MAX_CYCLES_PER_SUBSCRIPTION
    ) {
      const result = await renewSubscriptionFromSnapshot(currentSubscription, periodEnd, cycle.quote)
      if (!result) break
      renewedCount += 1
      currentSubscription = result.subscription
      guard += 1
      if (currentSubscription.nextRenewalDate > todayEnd) break
      periodEnd = nextBillingDate(currentSubscription, timezone)
    }
  }

  return renewedCount
}

export async function reconcileExpiredSubscriptions(today = new Date(), options: { skipDueAutoRenew?: boolean } = {}) {
  const timezone = await getAppTimezone()
  const cutoff = startOfDayDateInTimezone(today, timezone)
  const result = await prisma.subscription.updateMany({
    where: {
      status: 'active',
      ...(options.skipDueAutoRenew ? { autoRenew: false } : {}),
      nextRenewalDate: {
        lt: cutoff
      }
    },
    data: { status: 'expired' }
  })
  return result.count
}
