import { describe, expect, it } from 'vitest'
import { editPlan, refreshPlanDates, serializePlan, snapshotPlans } from '@/utils/notification-plan-form'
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
    expect(serializePlan(one).nextDate).toBe('2026-05-01')
    expect(serializePlan(two).nextDate).toBe('2026-05-10')
    expect(serializePlan(added).nextDate).toBe('2026-04-30')
    expect(serializePlan(added)).not.toHaveProperty('id')
  })

  it('distinguishes an empty snapshot from incomplete legacy versions', () => {
    expect(snapshotPlans([])).toEqual([])
    expect(snapshotPlans([plan, { ...plan, updatedAt: undefined }])).toBeUndefined()
    expect(snapshotPlans([plan])).toEqual([{ id: plan.id, updatedAt: plan.updatedAt }])
  })
})
