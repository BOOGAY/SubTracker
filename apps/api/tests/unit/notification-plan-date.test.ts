import { describe, expect, it } from 'vitest'
import { nextPlanDate } from '../../src/services/notification-plan-date'
import { parseDateInTimezone } from '../../src/utils/timezone'

describe('notification calendar arithmetic', () => {
  it.each([
    ['day', 1, '2020-01-01', '2026-01-01', '2026-01-02'],
    ['week', 2, '2026-01-01', '2026-01-14', '2026-01-15'],
    ['month', 1, '2025-01-31', '2025-02-28', '2025-03-28'],
    ['quarter', 1, '2026-01-31', '2026-02-01', '2026-04-30'],
    ['year', 1, '2024-02-29', '2025-02-27', '2025-02-28']
  ] as const)('advances the %s interval strictly past today', (intervalUnit, intervalCount, start, today, expected) => {
    const local = (value: string) => parseDateInTimezone(value, 'Asia/Shanghai')
    const plan = { nextDate: local(start), intervalCount, intervalUnit, notifyTime: '00:00' }
    expect(nextPlanDate(plan, local(today), 'Asia/Shanghai')).toEqual(local(expected))
  })

  it.each([
    ['2026-03-08', '2026-03-09T00:00:00-04:00'],
    ['2026-11-01', '2026-11-02T00:00:00-05:00']
  ])('preserves local midnight over the New York offset change on %s', (start, expected) => {
    const timezone = 'America/New_York'
    const nextDate = parseDateInTimezone(start, timezone)
    expect(nextPlanDate({ nextDate, intervalCount: 1, intervalUnit: 'day', notifyTime: '00:00' }, nextDate, timezone)).toEqual(new Date(expected))
  })
})
