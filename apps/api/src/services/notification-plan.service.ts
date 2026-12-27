import { getMessage, type AppLocale } from '@subtracker/shared'
import type { NotificationPlan, Prisma } from '@prisma/client'
import { prisma } from '../db'
import { toIsoDate } from '../utils/date'
import { nextPlanDate } from './notification-plan-date'
import {
  endOfDayDateInTimezone,
  formatDateInTimezone,
  formatDateTimeInTimezone
} from '../utils/timezone'
import { getNotificationScanSettings } from './settings.service'
import { dispatchNotificationEvent, type NotificationChannelResult } from './channel-notification.service'
import type { NotificationDedupEntry, NotificationDispatchParams } from './notification-merge.service'

const DEFAULT_TITLE_TEMPLATE = '{{plan.name}}：{{subscription.name}}'
const DEFAULT_BODY_TEMPLATE = [
  '订阅：{{subscription.name}}',
  '通知计划：{{plan.name}}',
  '日期：{{plan.nextDate}} {{plan.notifyTime}}',
  '金额：{{plan.amountWithCurrency}}',
  '周期：每 {{plan.intervalCount}} {{plan.intervalUnit}}',
  '备注：{{plan.notes}}'
].join('\n')

type PlanScanOptions = {
  dryRun?: boolean
  locale?: AppLocale
}

export type NotificationPlanScanResult = {
  processedCount: number
  matchedPlanCount: number
  notificationCount: number
  failures: Array<{ planId: string; reason: 'invalid_schedule' | 'delivery_error' }>
  scanTime: string
  timezone: string
  notifications: Array<{
    planId: string
    planName: string
    subscriptionId: string
    subscriptionName: string
    nextDate: string
    /** A preview only. Null means the plan will be disabled after delivery. */
    nextDateAfterDelivery?: string | null
    channelResults: NotificationChannelResult[]
  }>
}

function buildPlanPayload(
  plan: {
    id: string
    name: string
    amount: number
    currency: string
    intervalCount: number
    intervalUnit: string
    nextDate: Date
    notifyTime: string
    notes: string
  },
  subscription: {
    id: string
    name: string
    amount: number
    currency: string
    status: string
    websiteUrl: string | null
    notes: string
    notifyDaysBefore: number
    tags: Array<{ tag: { name: string } }>
  },
  timezone: string
) {
  const nextDate = formatDateInTimezone(plan.nextDate, timezone)
  return {
    id: subscription.id,
    name: subscription.name,
    nextRenewalDate: nextDate,
    notifyDaysBefore: subscription.notifyDaysBefore,
    amount: plan.amount,
    currency: plan.currency,
    status: subscription.status,
    tagNames: subscription.tags.map((item) => item.tag.name),
    websiteUrl: subscription.websiteUrl ?? '',
    notes: subscription.notes ?? '',
    phase: 'plan_due' as const,
    daysUntilRenewal: 0,
    daysOverdue: 0,
    reminderRuleTime: plan.notifyTime,
    reminderRuleDays: 0,
    plan: {
      id: plan.id,
      name: plan.name,
      amount: plan.amount,
      currency: plan.currency,
      intervalCount: plan.intervalCount,
      intervalUnit: plan.intervalUnit,
      nextDate,
      notifyTime: plan.notifyTime,
      notes: plan.notes ?? ''
    }
  }
}

function buildPlanDispatchParams(
  plan: {
    id: string
    name: string
    amount: number
    currency: string
    intervalCount: number
    intervalUnit: string
    nextDate: Date
    notifyTime: string
    titleTemplate: string
    bodyTemplate: string
    notes: string
  },
  subscription: {
    id: string
    name: string
    amount: number
    currency: string
    status: string
    websiteUrl: string | null
    notes: string
    notifyDaysBefore: number
    tags: Array<{ tag: { name: string } }>
  },
  timezone: string
): NotificationDispatchParams {
  const payload = buildPlanPayload(plan, subscription, timezone)
  const entry: NotificationDedupEntry = {
    eventType: 'subscription.reminder_due',
    phase: 'plan_due',
    resourceKey: `notification-plan:${plan.id}`,
    periodKey: `${toIsoDate(plan.nextDate, timezone)}:${plan.notifyTime}`,
    subscriptionId: subscription.id,
    payload,
    customTemplate: {
      titleTemplate: plan.titleTemplate.trim() || DEFAULT_TITLE_TEMPLATE,
      bodyTemplate: plan.bodyTemplate.trim() || DEFAULT_BODY_TEMPLATE
    }
  }

  return {
    eventType: entry.eventType,
    resourceKey: entry.resourceKey,
    periodKey: entry.periodKey,
    subscriptionId: entry.subscriptionId,
    payload: entry.payload,
    dedupEntries: [entry],
    customTemplate: entry.customTemplate
  }
}

// The scheduler and the manual scan can overlap within the same API process.
const delivering = new Set<string>()

async function deliverPlan(
  plan: NotificationPlan,
  params: NotificationDispatchParams,
  nextDate: Date | null,
  locale: AppLocale
) {
  if (delivering.has(plan.id)) return
  delivering.add(plan.id)
  try {
    const where: Prisma.NotificationPlanWhereInput = {
      id: plan.id, enabled: true, updatedAt: plan.updatedAt, nextDate: plan.nextDate,
      subscription: { status: { in: ['active', 'expired'] }, webhookEnabled: true }
    }
    // Other deliveries may have taken long enough for this snapshot to go stale.
    if (!await prisma.notificationPlan.findFirst({ where, select: { id: true } })) return
    const advance = nextDate ? { nextDate } : { enabled: false }
    const results = await dispatchNotificationEvent(params, { locale })
    const delivered = results.some((item) => item.status === 'success' ||
      (item.status === 'skipped' && item.message === item.channel + '_already_sent'))
    if (delivered && !results.some((item) => item.status === 'failed')) {
      // A concurrent reschedule, pause or deletion wins over an in-flight delivery.
      await prisma.notificationPlan.updateMany({ where, data: advance })
    }
    return results
  } finally {
    delivering.delete(plan.id)
  }
}

export async function scanNotificationPlans(today = new Date(), options: PlanScanOptions = {}): Promise<NotificationPlanScanResult> {
  const settings = await getNotificationScanSettings()
  const timezone = settings.timezone
  const locale = options.locale ?? settings.locale
  const localMinute = formatDateTimeInTimezone(today, timezone).slice(0, 16)
  const plans = await prisma.notificationPlan.findMany({
    where: {
      enabled: true,
      nextDate: { lte: endOfDayDateInTimezone(today, timezone) },
      subscription: {
        status: { in: ['active', 'expired'] },
        webhookEnabled: true
      }
    },
    include: {
      subscription: {
        include: { tags: { include: { tag: true } } }
      }
    },
    orderBy: [{ nextDate: 'asc' }, { notifyTime: 'asc' }]
  })

  const notifications: NotificationPlanScanResult['notifications'] = []
  const failures: NotificationPlanScanResult['failures'] = []
  let matchedPlanCount = 0

  for (const plan of plans) {
    const date = formatDateInTimezone(plan.nextDate, timezone)
    if (localMinute < date + ' ' + plan.notifyTime) continue

    matchedPlanCount += 1
    let channelResults: NotificationChannelResult[] | undefined
    let nextDate: Date | null
    try {
      const params = buildPlanDispatchParams(plan, plan.subscription, timezone)
      // A preview must catch the same calendar errors as an actual delivery.
      nextDate = plan.autoAdvance ? nextPlanDate(plan, today, timezone) : null
      channelResults = options.dryRun
        ? []
        : await deliverPlan(plan, params, nextDate, locale)
    } catch (error) {
      failures.push({ planId: plan.id, reason: error instanceof RangeError ? 'invalid_schedule' : 'delivery_error' })
      continue
    }
    if (!channelResults) continue

    notifications.push({
      planId: plan.id,
      planName: plan.name,
      subscriptionId: plan.subscription.id,
      subscriptionName: plan.subscription.name,
      nextDate: date,
      ...(options.dryRun ? { nextDateAfterDelivery: nextDate && formatDateInTimezone(nextDate, timezone) } : {}),
      channelResults
    })
  }

  return {
    processedCount: plans.length,
    matchedPlanCount,
    notificationCount: notifications.length,
    failures,
    scanTime: localMinute + ':00',
    timezone,
    notifications
  }
}

export function formatNotificationPlanScan(result: NotificationPlanScanResult) {
  const successful = result.notifications.reduce(
    (count, notification) => count + notification.channelResults.filter((item) => item.status === 'success').length,
    0
  )
  return getMessage('zh-CN', 'scheduler.logs.notificationPlanScan', {
    processedCount: result.processedCount,
    matchedPlanCount: result.matchedPlanCount,
    notificationCount: result.notificationCount,
    errors: result.failures.length,
    successful
  })
}
