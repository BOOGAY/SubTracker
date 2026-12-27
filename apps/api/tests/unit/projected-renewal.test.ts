import { describe, expect, it } from 'vitest'
import { projectRenewalEvents } from '../../src/services/projected-renewal.service'

describe('projectRenewalEvents', () => {
  const daily = {
    id: 'daily', name: 'Daily', amount: 1, currency: 'USD', status: 'active',
    billingIntervalCount: 1, billingIntervalUnit: 'day', nextRenewalDate: new Date('2026-10-31T04:00:00Z')
  } as const

  it('emits one event per local day even across a 25-hour day', () => {
    const events = projectRenewalEvents([daily], {
      start: '2026-11-01', end: '2026-11-03', timezone: 'America/New_York', maxOccurrencesPerSubscription: 8
    })
    expect(events.map(event => event.id)).toEqual(['daily:2026-11-01', 'daily:2026-11-02', 'daily:2026-11-03'])
    expect(events.map(event => event.date.toISOString())).toEqual([
      '2026-11-01T04:00:00.000Z','2026-11-02T05:00:00.000Z','2026-11-03T05:00:00.000Z'
    ])
  })

  it('only applies the output cap to occurrences within the range', () => {
    const events = projectRenewalEvents([{ ...daily, nextRenewalDate: new Date('2016-01-01') }], {
      start: '2026-04-01', end: '2026-04-03', timezone: 'UTC', maxOccurrencesPerSubscription: 2
    })
    expect(events.map(event => event.id)).toEqual(['daily:2026-04-01','daily:2026-04-02'])
  })

  it('preserves successive clamping when skipping old monthly renewals', () => {
    const events = projectRenewalEvents([{
      ...daily, billingIntervalUnit: 'month', nextRenewalDate: new Date('2025-01-31')
    }], { start: '2026-03-01', end: '2026-03-31', timezone: 'UTC', maxOccurrencesPerSubscription: 1 })
    expect(events.map(event => event.id)).toEqual(['daily:2026-03-28'])
  })

  it('retains in-range events if another cycle would exceed year 9999', () => {
    const events = projectRenewalEvents([
      { ...daily, id: 'old', nextRenewalDate: new Date('2020-01-01'), billingIntervalCount: 10000, billingIntervalUnit: 'year' },
      { ...daily, id: 'long', billingIntervalCount: 10000, billingIntervalUnit: 'year' },
      { ...daily, id: 'normal' }
    ], { start: '2026-10-31', end: '2026-11-01', timezone: 'UTC' })
    expect(events.map(event => event.id)).toEqual(['long:2026-10-31','normal:2026-10-31','normal:2026-11-01'])
    expect(events[0].date).not.toBe(events[1].date)
  })

  it('should generate one event for a monthly subscription in a single month range', () => {
    const events = projectRenewalEvents(
      [
        {
          id: 'sub_monthly',
          name: 'Monthly Service',
          amount: 30,
          currency: 'CNY',
          status: 'active' as const,
          billingIntervalCount: 1,
          billingIntervalUnit: 'month' as const,
          nextRenewalDate: new Date('2026-04-10T00:00:00.000Z')
        }
      ],
      {
        start: '2026-04-01',
        end: '2026-04-30'
      }
    )

    expect(events).toHaveLength(1)
    expect(events[0]?.id).toBe('sub_monthly:2026-04-10')
  })

  it('should generate multiple weekly events in the same month', () => {
    const events = projectRenewalEvents(
      [
        {
          id: 'sub_weekly',
          name: 'Weekly Service',
          amount: 5,
          currency: 'USD',
          status: 'active' as const,
          billingIntervalCount: 1,
          billingIntervalUnit: 'week' as const,
          nextRenewalDate: new Date('2026-04-05T00:00:00.000Z')
        }
      ],
      {
        start: '2026-04-01',
        end: '2026-04-30'
      }
    )

    expect(events.map((item) => item.id)).toEqual([
      'sub_weekly:2026-04-05',
      'sub_weekly:2026-04-12',
      'sub_weekly:2026-04-19',
      'sub_weekly:2026-04-26'
    ])
  })

  it('should include expired subscriptions when status is allowed', () => {
    const events = projectRenewalEvents(
      [
        {
          id: 'sub_expired',
          name: 'Expired Service',
          amount: 12,
          currency: 'EUR',
          status: 'expired' as const,
          billingIntervalCount: 1,
          billingIntervalUnit: 'month' as const,
          nextRenewalDate: new Date('2026-03-15T00:00:00.000Z')
        }
      ],
      {
        start: '2026-04-01',
        end: '2026-04-30',
        statuses: ['active', 'expired']
      }
    )

    expect(events).toHaveLength(1)
    expect(events[0]?.status).toBe('expired')
    expect(events[0]?.id).toBe('sub_expired:2026-04-15')
  })

  it('should exclude paused and cancelled subscriptions from projected events', () => {
    const events = projectRenewalEvents(
      [
        {
          id: 'sub_paused',
          name: 'Paused Service',
          amount: 10,
          currency: 'USD',
          status: 'paused' as const,
          billingIntervalCount: 1,
          billingIntervalUnit: 'month' as const,
          nextRenewalDate: new Date('2026-04-10T00:00:00.000Z')
        },
        {
          id: 'sub_cancelled',
          name: 'Cancelled Service',
          amount: 20,
          currency: 'USD',
          status: 'cancelled' as const,
          billingIntervalCount: 1,
          billingIntervalUnit: 'month' as const,
          nextRenewalDate: new Date('2026-04-11T00:00:00.000Z')
        }
      ],
      {
        start: '2026-04-01',
        end: '2026-04-30',
        statuses: ['active', 'expired']
      }
    )

    expect(events).toHaveLength(0)
  })
})
