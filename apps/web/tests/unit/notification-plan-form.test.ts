import { describe, expect, it } from 'vitest'
import { editPlan, refreshPlanDates, validatePlans, snapshotPlans } from '@/utils/notification-plan-form'
import { businessDateToPickerTs } from '@/utils/timezone'

const plan = {
  id: 'one', name: 'Rent', currency: 'CNY', amount: 5, enabled: true, autoAdvance: true,
  notifyTime: '09:30', intervalCount: 1, intervalUnit: 'day' as const,
  nextDate: '2026-04-30T16:00:00Z', titleTemplate: '', bodyTemplate: '', notes: '',
  updatedAt: '2026-04-01T00:00:00.000Z'
}

describe('notification plan form data', () => {
  it('updates only untouched dates when business timezone settings arrive late', () => {
    const originals = [plan, { ...plan, id: 'two' }]
    const [one, two] = originals.map((item, index) => editPlan(item, index, 'UTC'))
    two.nextDateTs = businessDateToPickerTs('2026-05-10')
    const added = editPlan({ ...plan, id: undefined }, 2, 'UTC')
    refreshPlanDates([two, added, one], originals, 'Asia/Shanghai', 'UTC')
    const result = validatePlans([one, two, added])
    if (!result.success) throw result.error
    expect(result.data.map(row => row.nextDate)).toEqual(['2026-05-01', '2026-05-10', '2026-04-30'])
    expect(result.data[2]).not.toHaveProperty('id')
    expect(result.data[0]).not.toHaveProperty('localId')
    expect(result.data[0]).not.toHaveProperty('updatedAt')
  })

  it('accepts twenty valid plans and blocks the next one', () => {
    const rows = Array.from({ length: 20 }, (_, index) => editPlan({ ...plan, id: undefined }, index))
    expect(validatePlans(rows).success).toBe(true)
    expect(validatePlans([...rows, rows[0]]).success).toBe(false)
  })

  it.each([
    ['name', ' '], ['name', 'a'.repeat(101)], ['amount', null], ['amount', Infinity],
    ['currency', 'X'], ['intervalCount', 0], ['intervalCount', null], ['intervalCount', 2147483648],
    ['nextDateTs', null], ['notifyTime', '24:00'], ['notifyTime', '12:60'],
    ['titleTemplate', 'a'.repeat(501)], ['bodyTemplate', 'a'.repeat(3001)], ['notes', 'a'.repeat(1001)]
  ] as const)('points to the offending field in a later plan (%s)', (field, value) => {
    const row = editPlan(plan, 0)
    const result = validatePlans([row, { ...row, [field]: value }])
    if (result.success) throw new Error('Accepted invalid ' + field)
    expect(result.error.issues[0].path).toEqual([1, field === 'nextDateTs' ? 'nextDate' : field])
  })

  it('distinguishes an empty snapshot from incomplete legacy versions', () => {
    expect(snapshotPlans([])).toEqual([])
    expect(snapshotPlans([plan, { ...plan, updatedAt: undefined }])).toBeUndefined()
    expect(snapshotPlans([plan])).toEqual([{ id: plan.id, updatedAt: plan.updatedAt }])
  })
})
