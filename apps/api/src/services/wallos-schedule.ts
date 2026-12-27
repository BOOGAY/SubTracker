import type { BillingIntervalUnit, SubscriptionStatus } from '@subtracker/shared'
import { nextCalendarDate } from '../utils/calendar-interval'
import { formatDateInTimezone, normalizeAppTimezone } from '../utils/timezone'

const dateAndTime = /^([1-9]\d{3}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i

function localDay(instant: Date, zone: string) {
  if (!Number.isFinite(instant.getTime()) || instant.getUTCFullYear() < 999 || instant.getUTCFullYear() > 10000) return null
  const local = formatDateInTimezone(instant, zone)
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(local) ? local : null
}

// Wallos stores calendar days and also Unix start times. Only actual instants
// (Unix time or a timestamp with an explicit offset) change day with the zone.
export function parseWallosDate(value: unknown, sourceTimezone: string): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  let text = String(value).trim()
  const civil = /^([1-9]\d{3})([-/])(\d{1,2})\2(\d{1,2})$/.exec(text)
  if (civil) text = [civil[1], civil[3].padStart(2, '0'), civil[4].padStart(2, '0')].join('-')
  if (typeof value === 'number' || /^-?\d{5,12}$/.test(text)) {
    const seconds = Number(value)
    if (!seconds || !Number.isSafeInteger(seconds)) return null
    return localDay(new Date(seconds * 1000), sourceTimezone)
  }
  const match = dateAndTime.exec(text)
  if (!match) return null
  const [, day, offset] = match
  // JavaScript accepts Feb 30 and rolls it into March. Verify the original
  // calendar day before parsing any offset.
  const midnight = new Date(day + 'T00:00:00Z')
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return null
  return offset ? localDay(new Date(text.replace(' ', 'T')), sourceTimezone) : day
}

type WallosScheduleInput = {
  nextPayment?: unknown
  autoRenew?: boolean | null
  billingIntervalCount?: number | null
  billingIntervalUnit?: BillingIntervalUnit | null
  inactive?: number | boolean | null
  cancellationDate?: unknown
  today?: Date | string
  sourceTimezone?: string
}

export function wallosSchedule(input: WallosScheduleInput) {
  const zone = input.sourceTimezone ?? normalizeAppTimezone()
  const original = parseWallosDate(input.nextPayment, zone)
  const today = formatDateInTimezone(input.today ?? new Date(), zone)
  let status: SubscriptionStatus = 'active'
  let next = original
  if (input.inactive) status = 'paused'
  else if (parseWallosDate(input.cancellationDate, zone)) status = 'cancelled'
  else if (original && original < today) {
    const { billingIntervalCount: count, billingIntervalUnit: unit } = input
    if (input.autoRenew && count && count > 0 && unit) {
      try {
        next = nextCalendarDate(original, count, unit, today)
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        next = null
      }
    } else status = 'expired'
  }
  return { original, next, status }
}

export function resolveWallosEffectiveNextPayment(input: WallosScheduleInput) {
  return wallosSchedule(input).next
}

export function mapWallosSubscriptionStatus(input: WallosScheduleInput) {
  return wallosSchedule(input).status
}
