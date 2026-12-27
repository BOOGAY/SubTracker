import type { BillingIntervalUnit } from '@subtracker/shared'
import { billingBoundaryDay, calendarDayDifference, shiftCalendarDate } from './calendar-interval'
import { formatDateInTimezone, monthKeyInTimezone, parseDateInTimezone, startOfDayDateInTimezone } from './timezone'

export function toIsoDate(date: Date | string, timezone = 'Asia/Shanghai'): string {
  return formatDateInTimezone(date, timezone)
}

export function toDate(date: Date | string, timezone = 'Asia/Shanghai'): Date {
  return startOfDayDateInTimezone(date, timezone)
}

export function addInterval(date: Date | string, count: number, unit: BillingIntervalUnit, timezone = 'Asia/Shanghai'): Date {
  const day = shiftCalendarDate(formatDateInTimezone(date, timezone), count, unit)
  return parseDateInTimezone(day, timezone)
}

type BillingSchedule = {
  nextRenewalDate: Date
  billingIntervalCount: number
  billingIntervalUnit: BillingIntervalUnit
}

// Historical rows and imported backups can predate validation. Never claim a
// payment period unless its end is representable and strictly after its start.
export function nextBillingDate(schedule: BillingSchedule, timezone: string): Date | null {
  const { nextRenewalDate: start, billingIntervalCount: count, billingIntervalUnit: unit } = schedule
  try {
    const day = billingBoundaryDay(formatDateInTimezone(start, timezone), count, unit)
    if (!day) return null
    const end = parseDateInTimezone(day, timezone)
    return end > start ? end : null
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

export function isReminderDue(today: Date, nextRenewalDate: Date, notifyDaysBefore: number, timezone = 'Asia/Shanghai'): boolean {
  return calendarDayDifference(formatDateInTimezone(nextRenewalDate, timezone), formatDateInTimezone(today, timezone)) <= notifyDaysBefore
}

export function isOverdue(today: Date, nextRenewalDate: Date, timezone = 'Asia/Shanghai'): boolean {
  return formatDateInTimezone(today, timezone) > formatDateInTimezone(nextRenewalDate, timezone)
}

export function monthKey(date: Date | string, timezone = 'Asia/Shanghai'): string {
  return monthKeyInTimezone(date, timezone)
}
