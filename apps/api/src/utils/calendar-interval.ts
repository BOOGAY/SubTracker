import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import type { BillingIntervalUnit } from '@subtracker/shared'

dayjs.extend(utc)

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
  if (!next.isValid() || next.year() > 9999) throw new RangeError('Calendar date out of range')
  return next.format('YYYY-MM-DD')
}
