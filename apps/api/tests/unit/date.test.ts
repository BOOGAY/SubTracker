import { describe, expect, it } from 'vitest'
import { addInterval, isOverdue, isReminderDue, toIsoDate } from '../../src/utils/date'

describe('date utils', () => {
  it.each([
    ['2026-03-08T05:00:00Z', 1, 'day', '2026-03-09T04:00:00Z'],
    ['2026-11-01T04:00:00Z', 1, 'day', '2026-11-02T05:00:00Z'],
    ['2026-11-02T05:00:00Z', -1, 'day', '2026-11-01T04:00:00Z'],
    ['2026-03-02', 1, 'week', '2026-03-09T04:00:00Z'],
    ['2026-10-15', 1, 'month', '2026-11-15T05:00:00Z'],
    ['2026-01-31', 1, 'quarter', '2026-04-30T04:00:00Z'],
    ['2024-02-29', 1, 'year', '2025-02-28T05:00:00Z']
  ] as const)('keeps local midnight from %s plus %i %s', (start, count, unit, expected) => {
    expect(addInterval(start, count, unit, 'America/New_York')).toEqual(new Date(expected))
  })

  it('should add month interval correctly', () => {
    const next = addInterval('2026-04-10', 1, 'month')
    expect(toIsoDate(next)).toBe('2026-05-10')
  })

  it('should detect reminder due', () => {
    const today = new Date('2026-04-07')
    const renewal = new Date('2026-04-10')
    expect(isReminderDue(today, renewal, 3)).toBe(true)
  })

  it('should detect overdue', () => {
    const today = new Date('2026-04-12')
    const renewal = new Date('2026-04-10')
    expect(isOverdue(today, renewal)).toBe(true)
  })
})
