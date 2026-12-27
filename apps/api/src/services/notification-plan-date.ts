import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import type { NotificationPlan } from '@prisma/client'
import { nextCalendarDate } from '../utils/calendar-interval'
import { formatDateInTimezone, formatDateTimeInTimezone, parseDateInTimezone } from '../utils/timezone'

dayjs.extend(utc)

// Arithmetic on calendar dates avoids carrying yesterday's UTC offset across DST.
export function nextPlanDate(
  plan: Pick<NotificationPlan, 'intervalCount' | 'intervalUnit' | 'nextDate' | 'notifyTime'>,
  now: Date,
  timezone: string
) {
  const { intervalCount: count, intervalUnit: unit } = plan
  const local = formatDateTimeInTimezone(now, timezone)
  // A catch-up before today's scheduled time must not consume today's reminder.
  const minimum = dayjs.utc(local.slice(0, 10)).add(local.slice(11, 16) < plan.notifyTime ? 0 : 1, 'day')
  const start = formatDateInTimezone(plan.nextDate, timezone)
  return parseDateInTimezone(nextCalendarDate(start, count, unit, minimum.format('YYYY-MM-DD')), timezone)
}
