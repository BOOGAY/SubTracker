import type { NotificationPlan } from '@/types/api'
import { NotificationPlansSchema } from '@subtracker/shared'
import { businessDateToPickerTs, pickerTsToDateString } from '@/utils/timezone'

export type NotificationPlanForm = Omit<NotificationPlan, 'updatedAt' | 'nextDate' | 'intervalCount' | 'amount'> & {
  localId: string
  nextDateTs: number | null
  intervalCount: number | null
  amount: number | null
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

export function validatePlans(rows: NotificationPlanForm[]) {
  // Validate the actual wire payload. A cleared field must not silently turn
  // into a zero amount or a one-month interval on save.
  return NotificationPlansSchema.safeParse(rows.map(({ localId: _localId, id, nextDateTs, ...fields }) => ({
    ...fields, ...(id ? { id } : {}), name: fields.name.trim(),
    nextDate: nextDateTs === null ? null : pickerTsToDateString(nextDateTs)
  })))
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
