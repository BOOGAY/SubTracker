import type { NotificationPlan } from '@/types/api'
import { businessDateToPickerTs, pickerTsToDateString } from '@/utils/timezone'

export type NotificationPlanForm = Omit<NotificationPlan, 'updatedAt' | 'nextDate'> & {
  localId: string
  nextDateTs: number | null
}

// Keep the initial versions even if a row is later removed from the form.
export function snapshotPlans(plans: NotificationPlan[]) {
  const versions = []
  for (const { id, updatedAt } of plans) {
    if (!id || !updatedAt) return undefined
    versions.push({ id, updatedAt })
  }
  return versions
}

export function editPlan(plan: NotificationPlan, index: number, timezone?: string): NotificationPlanForm {
  return {
    localId: plan.id ?? `plan-${index}-${Date.now()}`,
    id: plan.id,
    name: plan.name,
    amount: plan.amount,
    currency: plan.currency,
    intervalCount: plan.intervalCount,
    intervalUnit: plan.intervalUnit,
    nextDateTs: businessDateToPickerTs(plan.nextDate, timezone),
    enabled: plan.enabled,
    autoAdvance: plan.autoAdvance,
    notifyTime: plan.notifyTime,
    titleTemplate: plan.titleTemplate,
    bodyTemplate: plan.bodyTemplate,
    notes: plan.notes
  }
}

export function serializePlan({ localId: _localId, id, nextDateTs, ...fields }: NotificationPlanForm): NotificationPlan {
  if (nextDateTs === null) throw new Error('Missing notification plan date')
  return {
    ...fields,
    ...(id ? { id } : {}),
    name: fields.name.trim(),
    amount: Number(fields.amount ?? 0),
    intervalCount: Number(fields.intervalCount || 1),
    nextDate: pickerTsToDateString(nextDateTs)
  }
}

export function refreshPlanDates(
  rows: NotificationPlanForm[],
  original: NotificationPlan[],
  timezone: string,
  previousTimezone?: string
) {
  for (const row of rows) {
    if (!row.id) continue
    const model = original.find((plan) => plan.id === row.id)
    if (model && row.nextDateTs === businessDateToPickerTs(model.nextDate, previousTimezone)) {
      row.nextDateTs = businessDateToPickerTs(model.nextDate, timezone)
    }
  }
}
