import { BillingIntervalUnitSchema, type BillingIntervalUnit } from '@subtracker/shared'
import { shiftCalendarDate } from './calendar-interval'
import { formatDateInTimezone, parseDateInTimezone, startOfDayDateInTimezone, toTimezonedDayjs } from './timezone'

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
  if (!Number.isSafeInteger(count) || count <= 0 || !BillingIntervalUnitSchema.safeParse(unit).success) return null
  try {
    const end = addInterval(start, count, unit, timezone)
    return end > start ? end : null
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

export function isReminderDue(today: Date, nextRenewalDate: Date, notifyDaysBefore: number, timezone = 'Asia/Shanghai'): boolean {
  const reminderDate = toTimezonedDayjs(nextRenewalDate, timezone).subtract(notifyDaysBefore, 'day').startOf('day')
  const now = toTimezonedDayjs(today, timezone)
  return now.isSame(reminderDate) || now.isAfter(reminderDate)
}

export function isOverdue(today: Date, nextRenewalDate: Date, timezone = 'Asia/Shanghai'): boolean {
  return toTimezonedDayjs(today, timezone).isAfter(toTimezonedDayjs(nextRenewalDate, timezone).endOf('day'))
}

export function monthKey(date: Date | string, timezone = 'Asia/Shanghai'): string {
  return toTimezonedDayjs(date, timezone).format('YYYY-MM')
}
