import type { BillingIntervalUnit, SubscriptionStatus } from '@subtracker/shared'
import { nextCalendarDate, shiftCalendarDate } from '../utils/calendar-interval'
import { DEFAULT_APP_TIMEZONE, formatDateInTimezone, parseDateInTimezone } from '../utils/timezone'

type ProjectableSubscription = {
  id: string
  name: string
  amount: number
  currency: string
  status: SubscriptionStatus
  billingIntervalCount: number
  billingIntervalUnit: BillingIntervalUnit
  nextRenewalDate: Date
}

export interface ProjectedRenewalEvent<T extends ProjectableSubscription = ProjectableSubscription> {
  id: string
  subscriptionId: string
  title: string
  date: Date
  amount: number
  currency: string
  status: SubscriptionStatus
  subscription: T
}

const DEFAULT_MAX_OCCURRENCES_PER_SUBSCRIPTION = 480

function advance(day: string, count: number, unit: BillingIntervalUnit, minimum?: string) {
  try {
    return minimum ? nextCalendarDate(day, count, unit, minimum) : shiftCalendarDate(day, count, unit)
  } catch (error) {
    // An interval beyond the supported calendar ends only this subscription's series.
    if (error instanceof RangeError) return null
    throw error
  }
}

export function projectRenewalEvents<T extends ProjectableSubscription>(
  subscriptions: T[],
  options: {
    start: Date | string
    end: Date | string
    statuses?: SubscriptionStatus[]
    maxOccurrencesPerSubscription?: number
    timezone?: string
  }
) {
  const timezone = options.timezone ?? DEFAULT_APP_TIMEZONE
  const rangeStart = formatDateInTimezone(options.start, timezone)
  const rangeEnd = formatDateInTimezone(options.end, timezone)

  if (rangeStart > rangeEnd) {
    return [] as ProjectedRenewalEvent<T>[]
  }

  const allowedStatuses = new Set<SubscriptionStatus>(options.statuses ?? ['active', 'expired'])
  const maxOccurrencesPerSubscription = options.maxOccurrencesPerSubscription ?? DEFAULT_MAX_OCCURRENCES_PER_SUBSCRIPTION
  const events: ProjectedRenewalEvent<T>[] = []
  // Several subscriptions can fall on the same day. Cache timestamps only
  // for this request, and give every caller an independent mutable Date.
  const midnights = new Map<string, number>()

  for (const subscription of subscriptions) {
    if (!allowedStatuses.has(subscription.status)) {
      continue
    }

    const { billingIntervalCount: count, billingIntervalUnit: unit } = subscription
    if (!Number.isSafeInteger(count) || count <= 0) continue
    const first = formatDateInTimezone(subscription.nextRenewalDate, timezone)
    // A long history must not consume the output limit for the requested range.
    let eventDate = first < rangeStart ? advance(first, count, unit, rangeStart) : first
    for (let n = 0; eventDate && eventDate <= rangeEnd && n < maxOccurrencesPerSubscription; n++) {
      let timestamp = midnights.get(eventDate)
      if (timestamp === undefined) {
        timestamp = parseDateInTimezone(eventDate, timezone).getTime()
        midnights.set(eventDate, timestamp)
      }
      events.push({
        id: `${subscription.id}:${eventDate}`,
        subscriptionId: subscription.id,
        title: subscription.name,
        date: new Date(timestamp),
        amount: subscription.amount,
        currency: subscription.currency,
        status: subscription.status,
        subscription
      })

      if (eventDate === rangeEnd || n + 1 >= maxOccurrencesPerSubscription) break
      eventDate = advance(eventDate, count, unit)
    }
  }

  return events.sort((a, b) => {
    const dateDiff = a.date.getTime() - b.date.getTime()
    if (dateDiff !== 0) return dateDiff
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}
