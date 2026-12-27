import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { DEFAULT_TIMEZONE } from '@subtracker/shared'

dayjs.extend(utc)
dayjs.extend(timezone)
dayjs.extend(customParseFormat)

export const DEFAULT_APP_TIMEZONE = DEFAULT_TIMEZONE
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/

const clocks = new Map<string, Intl.DateTimeFormat>()

function clock(zone: string) {
  const cached = clocks.get(zone)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, calendar: 'iso8601', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  })
  if (clocks.size >= 64) clocks.delete(clocks.keys().next().value!)
  clocks.set(zone, formatter)
  return formatter
}

export function buildSupportedTimezones() {
  const supportedValuesOf = (Intl as typeof Intl & {
    supportedValuesOf?: (key: 'timeZone') => string[]
  }).supportedValuesOf
  const timeZones = supportedValuesOf?.('timeZone') ?? []
  return ['UTC', ...timeZones.filter((item) => item !== 'UTC')]
}

export function normalizeAppTimezone(timezoneValue?: string | null) {
  const candidate = String(timezoneValue ?? '').trim()
  if (!candidate) return DEFAULT_APP_TIMEZONE
  try {
    clock(candidate)
    return candidate
  } catch (error) {
    if (error instanceof RangeError) return DEFAULT_APP_TIMEZONE
    throw error
  }
}

export function getNowInTimezone(value: Date | string = new Date(), timezoneValue = DEFAULT_APP_TIMEZONE) {
  return toTimezonedDayjs(value, timezoneValue)
}

export function toTimezonedDayjs(value: Date | string, timezoneValue = DEFAULT_APP_TIMEZONE) {
  const zone = normalizeAppTimezone(timezoneValue)
  if (typeof value === 'string' && CALENDAR_DAY.test(value)) {
    return dayjs.tz(value, 'YYYY-MM-DD', zone)
  }
  return dayjs(value).tz(zone)
}

// Encode the configured clock's fields as a UTC number for calendar arithmetic
// only. Passing a wall time through the host's Date parser loses skipped hours.
function wallTime(instant: number, formatter: Intl.DateTimeFormat) {
  const fields: Record<string, number> = {}
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value)
  }
  const time = new Date(0)
  time.setUTCFullYear(fields.year, fields.month - 1, fields.day)
  time.setUTCHours(fields.hour, fields.minute, fields.second)
  return time.getTime()
}

function calendarTime(value: Date | string, zone: string) {
  if (typeof value === 'string' && CALENDAR_DAY.test(value)) return dayjs.utc(value + 'T00:00:00Z')
  const instant = typeof value === 'string' ? Date.parse(value) : value.getTime()
  return dayjs.utc(wallTime(instant, clock(normalizeAppTimezone(zone))))
}

// Resolve a local day to its first instant. Usually one offset correction
// suffices. At a midnight gap or overlap, check the preceding second as well.
function firstInstant(midnight: number, zone: string) {
  const formatter = clock(normalizeAppTimezone(zone))
  let candidate = midnight
  for (let i = 0; i < 2; i++) {
    candidate += midnight - wallTime(candidate, formatter)
    if (wallTime(candidate, formatter) >= midnight && wallTime(candidate - 1000, formatter) < midnight) {
      return new Date(candidate)
    }
  }
  // No unique zero hour. Find the transition at second precision, including
  // zones that skipped an entire date. IANA offsets are within one day of UTC.
  let lower = midnight / 1000 - 86400
  let upper = midnight / 1000 + 86400
  while (upper - lower > 1) {
    const middle = Math.floor((lower + upper) / 2)
    if (wallTime(middle * 1000, formatter) < midnight) lower = middle
    else upper = middle
  }
  return new Date(upper * 1000)
}

export function parseDateInTimezone(value: string, timezoneValue = DEFAULT_APP_TIMEZONE) {
  return startOfDayDateInTimezone(value, timezoneValue)
}

export function startOfDayDateInTimezone(value: Date | string = new Date(), timezoneValue = DEFAULT_APP_TIMEZONE) {
  return firstInstant(calendarTime(value, timezoneValue).startOf('day').valueOf(), timezoneValue)
}

export function endOfDayDateInTimezone(value: Date | string = new Date(), timezoneValue = DEFAULT_APP_TIMEZONE) {
  const next = calendarTime(value, timezoneValue).endOf('day').valueOf() + 1
  return new Date(firstInstant(next, timezoneValue).getTime() - 1)
}

export function startOfMonthDateInTimezone(value: Date | string = new Date(), timezoneValue = DEFAULT_APP_TIMEZONE) {
  return firstInstant(calendarTime(value, timezoneValue).startOf('month').valueOf(), timezoneValue)
}

export function endOfMonthDateInTimezone(value: Date | string = new Date(), timezoneValue = DEFAULT_APP_TIMEZONE) {
  const next = calendarTime(value, timezoneValue).endOf('month').valueOf() + 1
  return new Date(firstInstant(next, timezoneValue).getTime() - 1)
}

export function formatDateInTimezone(value: Date | string, timezoneValue = DEFAULT_APP_TIMEZONE) {
  if (typeof value === 'string' && CALENDAR_DAY.test(value)) {
    return value
  }
  return calendarTime(value, timezoneValue).format('YYYY-MM-DD')
}

export function formatDateTimeInTimezone(value: Date | string, timezoneValue = DEFAULT_APP_TIMEZONE) {
  return calendarTime(value, timezoneValue).format('YYYY-MM-DD HH:mm:ss')
}

export function monthKeyInTimezone(value: Date | string, timezoneValue = DEFAULT_APP_TIMEZONE) {
  return formatDateInTimezone(value, timezoneValue).slice(0, 7)
}
