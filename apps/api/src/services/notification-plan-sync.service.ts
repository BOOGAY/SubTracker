import type { NotificationPlan, Prisma } from '@prisma/client'
import type { NotificationPlanInput, UpdateSubscriptionInput } from '@subtracker/shared'
import { parseDateInTimezone } from '../utils/timezone'

export class NotificationPlanConflict extends Error {}

function planData({ id: _id, nextDate, ...values }: NotificationPlanInput, timezone: string) {
  return { ...values, nextDate: parseDateInTimezone(nextDate, timezone) }
}

type PlanData = ReturnType<typeof planData>

function unchanged(row: NotificationPlan, data: PlanData) {
  return (Object.keys(data) as (keyof PlanData)[]).every((key) =>
    key === 'nextDate' ? row.nextDate.getTime() === data.nextDate.getTime() : row[key] === data[key]
  )
}

export async function createNotificationPlans(
  db: Prisma.TransactionClient,
  subscriptionId: string,
  plans: NotificationPlanInput[],
  timezone: string
) {
  if (plans.length === 0) return
  await db.notificationPlan.createMany({
    data: plans.map((plan) => ({ subscriptionId, ...planData(plan, timezone) }))
  })
}

// Run in the same transaction as the subscription and tags. A plan ID is also
// part of the delivery deduplication key, so never regenerate it on an edit.
export async function syncNotificationPlans(
  db: Prisma.TransactionClient,
  subscriptionId: string,
  plans: NotificationPlanInput[],
  timezone: string,
  expected: UpdateSubscriptionInput['expectedNotificationPlans']
) {
  const rows = await db.notificationPlan.findMany({ where: { subscriptionId } })
  const remaining = new Map(rows.map((row) => [row.id, row]))
  if (expected) {
    const versions = new Map(expected.map(({ id, updatedAt }) => [id, Date.parse(updatedAt)]))
    if (versions.size !== expected.length || versions.size !== rows.length ||
        rows.some((row) => versions.get(row.id) !== row.updatedAt.getTime())) {
      throw new NotificationPlanConflict()
    }
  }

  const updates: Array<{ id: string; data: PlanData }> = []
  const additions: NotificationPlanInput[] = []
  for (const plan of plans) {
    if (!plan.id) {
      additions.push(plan)
      continue
    }
    const row = remaining.get(plan.id)
    if (!row) throw new NotificationPlanConflict()
    remaining.delete(plan.id)
    const data = planData(plan, timezone)
    if (!unchanged(row, data)) updates.push({ id: row.id, data })
  }

  // Older forms omitted all IDs. Match identical rows as a group. If their
  // number changes, there is no reliable way to select the surviving IDs.
  const legacy = !expected && plans.every((plan) => !plan.id)
  const inserts: NotificationPlanInput[] = []
  if (legacy) {
    const groups = new Map<string, NotificationPlanInput[]>()
    for (const plan of additions) {
      const key = JSON.stringify(plan)
      const group = groups.get(key) ?? []
      group.push(plan)
      groups.set(key, group)
    }
    for (const group of groups.values()) {
      const data = planData(group[0], timezone)
      const matches = rows.filter((row) => unchanged(row, data))
      if (matches.length === group.length) {
        for (const match of matches) remaining.delete(match.id)
      } else {
        inserts.push(...group)
      }
    }
  } else {
    inserts.push(...additions)
  }

  if (remaining.size) {
    await db.notificationPlan.deleteMany({ where: { subscriptionId, id: { in: [...remaining.keys()] } } })
  }
  for (const { id, data } of updates) {
    await db.notificationPlan.update({ where: { id, subscriptionId }, data })
  }
  await createNotificationPlans(db, subscriptionId, inserts, timezone)
}
