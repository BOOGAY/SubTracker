import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { BillingIntervalUnitSchema, type BillingIntervalUnit } from '@subtracker/shared'

dayjs.extend(utc)

function checkedDay(value: dayjs.Dayjs) {
  if (!value.isValid() || value.year() < 1 || value.year() > 9999) throw new RangeError('Calendar date out of range')
  return value.format('YYYY-MM-DD')
}

// Only the target day is converted back to a business timezone. Reusing the
// start day's UTC offset can put an autumn renewal on the previous date.
export function shiftCalendarDate(startDay: string, count: number, unit: BillingIntervalUnit) {
  if (!Number.isSafeInteger(count)) throw new RangeError('Invalid calendar interval')
  const start = dayjs.utc(startDay)
  return checkedDay(unit === 'quarter' ? start.add(count * 3, 'month') : start.add(count, unit))
}

// Validate the actual calendar boundary instead of imposing one arbitrary
// maximum on intervals expressed in different units.
export function billingBoundaryDay(
  day: string, count: number, unit: BillingIntervalUnit, direction: 'next' | 'previous' = 'next'
) {
  if (!Number.isSafeInteger(count) || count <= 0 || !BillingIntervalUnitSchema.safeParse(unit).success) return null
  if (dayjs.utc(day).format('YYYY-MM-DD') !== day) return null
  const forward = direction === 'next'
  try {
    const boundary = shiftCalendarDate(day, forward ? count : -count, unit)
    if (forward ? boundary <= day : boundary >= day) return null
    return boundary
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

export function calendarDayDifference(endDay: string, startDay: string) {
  return dayjs.utc(endDay).diff(dayjs.utc(startDay), 'day')
}

// Inputs are calendar days, not instants. Do all arithmetic without a host
// timezone or DST offset. Advance at least once and include the minimum day.
export function nextCalendarDate(startDay: string, count: number, unit: BillingIntervalUnit, minimumDay: string) {
  if (!Number.isSafeInteger(count) || count <= 0) throw new RangeError('Invalid calendar interval')
  const start = dayjs.utc(startDay)
  const minimum = dayjs.utc(minimumDay)
  if (!start.isValid() || !minimum.isValid()) throw new RangeError('Invalid calendar day')
  let next
  if (unit === 'day' || unit === 'week') {
    const days = count * (unit === 'week' ? 7 : 1)
    const periods = Math.max(1, Math.ceil(minimum.diff(start, 'day') / days))
    next = start.add(periods * days, 'day')
  } else {
    const months = count * ({ month: 1, quarter: 3, year: 12 }[unit])
    // Preserve successive month-end clamping (Jan 31 → Feb 28 → Mar 28).
    next = start.add(months, 'month')
    while (next.isValid() && next.isBefore(minimum)) next = next.add(months, 'month')
  }
  return checkedDay(next)
}
