import { z } from 'zod'
import {
  BillingIntervalUnitSchema,
  NOTIFICATION_PLAN_LIMITS,
  NotificationPlanSchema,
  NotificationWebhookSettingsSchema,
  SettingsSchema,
  SubscriptionStatusSchema
} from '@subtracker/shared'
import { billingBoundaryDay } from '../utils/calendar-interval'

const id = z.string().min(1).max(191)
const timestamp = z.string().datetime({ offset: true })
// Historical Wallos imports can contain non-ISO codes such as USDT.
const currency = z.string().min(1)
const integer = z.number().int().min(-2147483648).max(2147483647)
const money = z.number().finite()
const tag = z.object({
  id, name: z.string().min(1), color: z.string(), icon: z.string(), sortOrder: integer
})
const subscription = z.object({
  id, name: z.string().min(1), description: z.string(),
  websiteUrl: z.string().nullable(), logoUrl: z.string().nullable(), logoSource: z.string().nullable(),
  logoFetchedAt: timestamp.nullable(), status: SubscriptionStatusSchema, amount: money, currency,
  billingIntervalCount: integer.positive(), billingIntervalUnit: BillingIntervalUnitSchema, autoRenew: z.boolean(),
  startDate: z.string().date(), nextRenewalDate: z.string().date(), notifyDaysBefore: integer,
  advanceReminderRules: z.string().nullable(), overdueReminderRules: z.string().nullable(),
  // Early v1 exports predate independent notification plans.
  notificationPlans: z.array(NotificationPlanSchema.extend({ id })).max(NOTIFICATION_PLAN_LIMITS.count).default([]),
  webhookEnabled: z.boolean(), notes: z.string(), tagIds: z.array(id),
  createdAt: timestamp, updatedAt: timestamp
}).refine(item => billingBoundaryDay(item.nextRenewalDate, item.billingIntervalCount, item.billingIntervalUnit) !== null, {
  path: ['billingIntervalCount']
})
const payment = z.object({
  id, subscriptionId: id, amount: money, currency, baseCurrency: currency,
  convertedAmount: money, exchangeRate: money,
  paidAt: timestamp, periodStart: timestamp, periodEnd: timestamp, createdAt: timestamp
})
const logo = z.object({
  path: z.string(), filename: z.string().regex(/^[^/\\]+$/), sourceLogoUrl: z.string(),
  contentType: z.enum(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/svg+xml']),
  referencedBySubscriptionIds: z.array(id)
}).refine(item => item.path.replaceAll('\\', '/') === 'logos/' + item.filename &&
  item.sourceLogoUrl === '/static/logos/' + item.filename)

function unique(values: string[]) {
  return new Set(values).size === values.length
}

// Use the parsed output, never the raw settings object. SettingsSchema strips
// non-business keys such as authCredentials and authSessionSecret.
export const manifestSchema = z.object({
  schemaVersion: z.literal(1), app: z.literal('SubTracker'), scope: z.literal('business-complete'),
  exportedAt: timestamp,
  data: z.object({
    settings: SettingsSchema, notificationWebhook: NotificationWebhookSettingsSchema,
    tags: z.array(tag), subscriptions: z.array(subscription), paymentRecords: z.array(payment),
    subscriptionOrder: z.array(id)
  }),
  assets: z.object({ logos: z.array(logo) })
}).refine(({ data, assets }) => {
  const tagIds = new Set(data.tags.map(item => item.id))
  const subs = new Map(data.subscriptions.map(item => [item.id, item]))
  const refs = new Map<string, string>()
  for (const logo of assets.logos) {
    for (const subId of logo.referencedBySubscriptionIds) {
      if (refs.has(subId) || subs.get(subId)?.logoUrl !== logo.sourceLogoUrl) return false
      refs.set(subId, logo.sourceLogoUrl)
    }
  }
  return tagIds.size === data.tags.length && unique(data.tags.map(item => item.name)) &&
    subs.size === data.subscriptions.length &&
    unique(data.subscriptions.flatMap(item => item.notificationPlans.map(plan => plan.id))) &&
    unique(data.paymentRecords.map(item => item.id)) && unique(assets.logos.map(item => item.sourceLogoUrl)) &&
    data.paymentRecords.every(item => subs.has(item.subscriptionId)) &&
    data.subscriptions.every(item => item.tagIds.every(tagId => tagIds.has(tagId)) &&
      (!item.logoUrl?.startsWith('/static/logos/') || refs.get(item.id) === item.logoUrl))
})
