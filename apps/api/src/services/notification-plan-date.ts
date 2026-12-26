import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import type { NotificationPlan } from '@prisma/client'
import { formatDateInTimezone, formatDateTimeInTimezone, parseDateInTimezone } from '../utils/timezone'

dayjs.extend(utc)

// Arithmetic on calendar dates avoids carrying yesterday's UTC offset across DST.
export function nextPlanDate(
  plan: Pick<NotificationPlan, 'intervalCount' | 'intervalUnit' | 'nextDate' | 'notifyTime'>,
  now: Date,
  timezone: string
) {
  const { intervalCount: count, intervalUnit: unit } = plan
  if (!Number.isSafeInteger(count) || count <= 0) throw new RangeError('Invalid notification interval')
  const local = formatDateTimeInTimezone(now, timezone)
  // A catch-up before today's scheduled time must not consume today's reminder.
  const cutoff = dayjs.utc(local.slice(0, 10)).subtract(local.slice(11, 16) < plan.notifyTime ? 1 : 0, 'day')
  const start = dayjs.utc(formatDateInTimezone(plan.nextDate, timezone))
  let next
  if (unit === 'day' || unit === 'week') {
    const days = count * (unit === 'week' ? 7 : 1)
    const periods = Math.max(1, Math.floor(cutoff.diff(start, 'day') / days) + 1)
    next = start.add(periods * days, 'day')
  } else {
    const months = count * ({ month: 1, quarter: 3, year: 12 }[unit])
    // Preserve month-end clamping (Jan 31 → Feb 28 → Mar 28) on catch-up.
    next = start.add(months, 'month')
    while (next.isValid() && !next.isAfter(cutoff)) next = next.add(months, 'month')
  }
  if (!next.isValid() || next.year() > 9999) throw new RangeError('Notification date out of range')
  return parseDateInTimezone(next.format('YYYY-MM-DD'), timezone)
}
