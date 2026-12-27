import { describe, expect, it } from 'vitest'
import {
  DEFAULT_APP_TIMEZONE,
  buildSupportedTimezones,
  endOfDayDateInTimezone,
  endOfMonthDateInTimezone,
  formatDateInTimezone,
  formatDateTimeInTimezone,
  getNowInTimezone,
  normalizeAppTimezone,
  parseDateInTimezone,
  startOfDayDateInTimezone,
  startOfMonthDateInTimezone
} from '../../src/utils/timezone'

describe('timezone utils', () => {
  it.each([
    ['America/Los_Angeles', '2026-03-08', '2026-03-08T08:00:00Z', '2026-03-09T06:59:59.999Z'],
    ['America/Santiago', '2026-04-05', '2026-04-05T04:00:00Z', '2026-04-06T03:59:59.999Z'],
    ['America/Santiago', '2026-09-06', '2026-09-06T04:00:00Z', '2026-09-07T02:59:59.999Z'],
    ['America/Havana', '2026-11-01', '2026-11-01T04:00:00Z', '2026-11-02T04:59:59.999Z'],
    ['Australia/Lord_Howe', '2026-10-04', '2026-10-03T13:30:00Z', '2026-10-04T12:59:59.999Z']
  ])('resolves the complete local day in %s on %s, including midnight changes', (zone, day, start, end) => {
    expect(parseDateInTimezone(day, zone)).toEqual(new Date(start))
    expect(startOfDayDateInTimezone(new Date(end), zone)).toEqual(new Date(start))
    expect(endOfDayDateInTimezone(day, zone)).toEqual(new Date(end))
    expect(formatDateInTimezone(new Date(Date.parse(start) - 1), zone) < day).toBe(true)
    expect(formatDateInTimezone(new Date(Date.parse(end) + 1), zone) > day).toBe(true)
  })

  it('keeps UTC wall time intact even during a gap in the host clock', () => {
    expect(formatDateTimeInTimezone('2026-03-29T01:30:00Z', 'UTC')).toBe('2026-03-29 01:30:00')
    expect(formatDateTimeInTimezone('2026-03-08T02:30:00Z', 'UTC')).toBe('2026-03-08 02:30:00')
    expect(startOfMonthDateInTimezone('2026-11-20', 'America/Havana')).toEqual(new Date('2026-11-01T04:00:00Z'))
    expect(endOfMonthDateInTimezone('2026-10-21', 'America/Havana')).toEqual(new Date('2026-11-01T03:59:59.999Z'))
  })

  it('treats a calendar filter as a local day during the repeated hour', () => {
    expect(startOfDayDateInTimezone('2026-11-01', 'America/New_York')).toEqual(new Date('2026-11-01T04:00:00Z'))
    expect(endOfDayDateInTimezone('2026-11-01', 'America/New_York')).toEqual(new Date('2026-11-02T04:59:59.999Z'))
  })

  it('normalizes invalid timezones and keeps valid ones', () => {
    expect(normalizeAppTimezone('Asia/Shanghai')).toBe('Asia/Shanghai')
    expect(normalizeAppTimezone('Mars/Olympus')).toBe(DEFAULT_APP_TIMEZONE)
    expect(normalizeAppTimezone('UTC')).toBe('UTC')
  })

  it('formats date-only and date-time values in the configured timezone', () => {
    const source = new Date('2026-04-24T16:00:00.000Z')

    expect(formatDateInTimezone(source, 'Asia/Shanghai')).toBe('2026-04-25')
    expect(formatDateInTimezone(source, 'UTC')).toBe('2026-04-24')
    expect(formatDateTimeInTimezone(source, 'Asia/Shanghai')).toBe('2026-04-25 00:00:00')
  })

  it('parses business dates into timezone-aware utc dates', () => {
    expect(parseDateInTimezone('2026-04-25', 'Asia/Shanghai').toISOString()).toBe('2026-04-24T16:00:00.000Z')
    expect(parseDateInTimezone('2026-04-25', 'UTC').toISOString()).toBe('2026-04-25T00:00:00.000Z')
  })

  it('builds day boundaries and current time in the configured timezone', () => {
    expect(startOfDayDateInTimezone('2026-04-25T15:00:00.000Z', 'Asia/Shanghai').toISOString()).toBe(
      '2026-04-24T16:00:00.000Z'
    )
    expect(endOfDayDateInTimezone('2026-04-25T15:00:00.000Z', 'Asia/Shanghai').toISOString()).toBe(
      '2026-04-25T15:59:59.999Z'
    )
    expect(getNowInTimezone('2026-04-24T16:30:00.000Z', 'Asia/Shanghai').format('YYYY-MM-DD HH:mm')).toBe(
      '2026-04-25 00:30'
    )
  })

  it('returns a full timezone list with UTC included', () => {
    const list = buildSupportedTimezones()
    expect(list[0]).toBe('UTC')
    expect(list).toContain('Asia/Shanghai')
    expect(list).toContain('America/Los_Angeles')
  })
})
