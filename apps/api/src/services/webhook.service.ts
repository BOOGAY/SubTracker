import { isDeepStrictEqual } from 'node:util'
import { requestNotificationText } from './notification-http'
import {
  DEFAULT_NOTIFICATION_WEBHOOK_PAYLOAD_TEMPLATE,
  DEFAULT_APP_LOCALE,
  NotificationWebhookSettingsSchema,
  getMessage,
  type AppLocale,
  type NotificationWebhookSettingsInput,
  type WebhookEventType
} from '@subtracker/shared'
import type { Prisma } from '@prisma/client'
import { prisma } from '../db'
import { getResolvedAppLocale, getSetting, setSetting } from './settings.service'
import { validateNotificationTargetUrl } from './notification-url.service'
import {
  buildDispatchParamsFromDedupEntries,
  withDeliveryClaim,
  type NotificationDedupEntry,
  type NotificationDispatchParams
} from './notification-merge.service'

type DeliveryPayload = Record<string, unknown>
type JsonPayload = Prisma.InputJsonValue

export type PrimaryWebhookInput = NotificationWebhookSettingsInput

export type WebhookTestResult = {
  success: boolean
  statusCode: number
  responseBody: string
}

type WebhookLocaleContext = {
  locale?: AppLocale
}

const PRIMARY_WEBHOOK_SETTINGS_KEY = 'notificationWebhook'

function defaultWebhookSettings(): NotificationWebhookSettingsInput {
  return {
    enabled: false,
    url: '',
    requestMethod: 'POST',
    headers: 'Content-Type: application/json',
    payloadTemplate: DEFAULT_NOTIFICATION_WEBHOOK_PAYLOAD_TEMPLATE,
    ignoreSsl: false
  }
}

function normalizeWebhookSettings(input: Partial<NotificationWebhookSettingsInput>): NotificationWebhookSettingsInput {
  return NotificationWebhookSettingsSchema.parse({
    ...defaultWebhookSettings(),
    ...input,
    url: input.url?.trim() ?? '',
    headers: input.headers?.trim() || 'Content-Type: application/json',
    payloadTemplate: input.payloadTemplate?.trim() || DEFAULT_NOTIFICATION_WEBHOOK_PAYLOAD_TEMPLATE
  })
}

function parseHeaders(headersText: string) {
  const trimmed = headersText.trim()
  if (!trimmed) return { 'Content-Type': 'application/json' }

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)])
    )
  } catch {
    return Object.fromEntries(
      trimmed
        .split(/\r\n|\n|\r/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const separatorIndex = line.indexOf(':')
          if (separatorIndex === -1) return [line, '']
          return [line.slice(0, separatorIndex).trim(), line.slice(separatorIndex + 1).trim()]
        })
    )
  }
}

function buildTemplateValues(params: { eventType: WebhookEventType | 'test'; payload: DeliveryPayload }) {
  const payload = params.payload
  return {
    phase: String(payload.phase ?? (params.eventType === 'subscription.overdue' ? 'overdue' : 'upcoming')),
    days_until: String(payload.daysUntilRenewal ?? 0),
    days_overdue: String(payload.daysOverdue ?? 0),
    subscription_id: String(payload.id ?? payload.subscriptionId ?? ''),
    subscription_name: String(payload.name ?? ''),
    subscription_amount: String(payload.amount ?? 0),
    subscription_currency: String(payload.currency ?? 'CNY'),
    subscription_next_renewal_date: String(payload.nextRenewalDate ?? new Date().toISOString()),
    subscription_tags: Array.isArray(payload.tagNames) ? payload.tagNames.join(', ') : String(payload.tagNames ?? ''),
    subscription_url: String(payload.websiteUrl ?? ''),
    subscription_notes: String(payload.notes ?? '')
  }
}

function applyPayloadTemplate(
  template: string, params: { eventType: WebhookEventType | 'test'; payload: DeliveryPayload }, json: boolean
) {
  const values: Record<string, string> = buildTemplateValues(params)
  // Expand only tokens in the original template. Never re-interpret dollar
  // signs or template syntax inside a subscription name or note.
  let quoted = false
  return template.replace(json ? /\\.|"|\{\{([a-z_]+)\}\}/g : /\{\{([a-z_]+)\}\}/g, (token, key) => {
    if (token === '"') quoted = !quoted
    if (!key || !Object.hasOwn(values, key)) return token
    return quoted ? JSON.stringify(values[key]).slice(1, -1) : values[key]
  })
}

async function resolveWebhookLocale(locale?: AppLocale) {
  return locale ?? (await getResolvedAppLocale().catch(() => DEFAULT_APP_LOCALE))
}

async function sendWebhookRequest(
  input: NotificationWebhookSettingsInput,
  params: { eventType: WebhookEventType | 'test'; payload: DeliveryPayload },
  locale: AppLocale = DEFAULT_APP_LOCALE
) {
  const target = validateNotificationTargetUrl(input.url.trim(), {
    label: getMessage(locale, 'settings.labels.webhookTargetUrl'),
    locale
  })
  const headers = parseHeaders(input.headers)
  const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1]
  const requestBody = applyPayloadTemplate(input.payloadTemplate, params, /[/+]json\b/i.test(contentType ?? ''))
  return requestNotificationText(target, {
    method: input.requestMethod, headers, body: requestBody, ignoreSsl: input.ignoreSsl
  })
}

export async function getPrimaryWebhookEndpoint() {
  return getSetting<NotificationWebhookSettingsInput>(PRIMARY_WEBHOOK_SETTINGS_KEY, defaultWebhookSettings())
}

export async function upsertPrimaryWebhookEndpoint(input: PrimaryWebhookInput) {
  const normalized = normalizeWebhookSettings(input)
  await setSetting(PRIMARY_WEBHOOK_SETTINGS_KEY, normalized)
  return normalized
}

export async function sendTestWebhookNotification(context: WebhookLocaleContext = {}) {
  const endpoint = await getPrimaryWebhookEndpoint()
  if (!endpoint.url) {
    throw new Error('api.errors.notifications.webhookConfigIncomplete')
  }

  return sendTestWebhookNotificationWithConfig(endpoint, context)
}

export async function sendTestWebhookNotificationWithConfig(
  input: PrimaryWebhookInput,
  context: WebhookLocaleContext = {}
): Promise<WebhookTestResult> {
  const normalized = normalizeWebhookSettings(input)
  if (!normalized.url) {
    throw new Error('api.errors.notifications.webhookConfigIncomplete')
  }
  const locale = await resolveWebhookLocale(context.locale)

  const result = await sendWebhookRequest(normalized, {
    eventType: 'test',
    payload: {
      id: 'test-subscription',
      name: getMessage(locale, 'notifications.tests.subscriptionName'),
      amount: 10,
      currency: 'USD',
      nextRenewalDate: new Date().toISOString(),
      tagNames: [getMessage(locale, 'notifications.tests.tagName')],
      websiteUrl: 'https://example.com/test-subscription',
      notes: getMessage(locale, 'notifications.tests.note'),
      phase: 'upcoming',
      daysUntilRenewal: 5,
      daysOverdue: 0
    }
  }, locale)

  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw new Error(`${getMessage(locale, 'api.errors.notifications.webhookTestFailed')}: HTTP ${result.statusCode} ${result.responseBody || ''}`.trim())
  }

  return {
    success: true,
    statusCode: result.statusCode,
    responseBody: result.responseBody
  }
}

async function findWebhookDeliveryByEntry(entry: Pick<NotificationDedupEntry, 'eventType' | 'resourceKey' | 'periodKey'>) {
  return prisma.webhookDelivery.findUnique({
    where: {
      eventType_resourceKey_periodKey: {
        eventType: entry.eventType,
        resourceKey: entry.resourceKey,
        periodKey: entry.periodKey
      }
    }
  })
}

async function upsertWebhookDeliveryRecord(
  entry: NotificationDedupEntry,
  payload: DeliveryPayload,
  targetUrl: string,
  requestMethod: string
) {
  const existing = await findWebhookDeliveryByEntry(entry)
  if (existing) {
    return existing
  }

  return prisma.webhookDelivery.create({
    data: {
      eventType: entry.eventType,
      resourceKey: entry.resourceKey,
      periodKey: entry.periodKey,
      subscriptionId: entry.subscriptionId,
      targetUrl,
      requestMethod,
      payloadJson: payload as Prisma.InputJsonValue,
      status: 'pending'
    }
  })
}

async function resolvePendingWebhookEntries(params: NotificationDispatchParams) {
  const dedupEntries = params.dedupEntries
  if (!dedupEntries?.length) {
    const existing = await findWebhookDeliveryByEntry(params)
    return existing?.status === 'success' ? [] : null
  }

  const pending: NotificationDedupEntry[] = []
  for (const entry of dedupEntries) {
    const existing = await findWebhookDeliveryByEntry(entry)
    if (existing?.status !== 'success') {
      pending.push(entry)
    }
  }

  return pending
}

async function ensureWebhookDeliveryRecords(
  entries: NotificationDedupEntry[],
  payload: DeliveryPayload,
  config: Pick<NotificationWebhookSettingsInput, 'url' | 'requestMethod'>
) {
  return Promise.all(
    entries.map((entry) =>
      upsertWebhookDeliveryRecord(entry, payload, config.url, config.requestMethod)
    )
  )
}

async function updateWebhookDeliveryRecords(
  targets: Array<{ id: string }>,
  data: {
    status: 'success' | 'failed'
    responseCode: number
    responseBody: string
  },
  payload: DeliveryPayload,
  config: Pick<NotificationWebhookSettingsInput, 'url' | 'requestMethod'>
) {
  await Promise.all(
    targets.map((target) =>
      prisma.webhookDelivery.update({
        where: { id: target.id },
        data: {
          status: data.status,
          responseCode: data.responseCode,
          responseBody: data.responseBody,
          attemptCount: { increment: 1 },
          lastAttemptAt: new Date(),
          targetUrl: config.url,
          requestMethod: config.requestMethod,
          payloadJson: payload as Prisma.InputJsonValue
        }
      })
    )
  )
}

export async function dispatchWebhookEvent(
  params: NotificationDispatchParams,
  _context: WebhookLocaleContext = {}
) {
  const config = normalizeWebhookSettings(await getPrimaryWebhookEndpoint())
  if (!config.enabled || !config.url) {
    return {
      channel: 'webhook' as const,
      status: 'skipped' as const,
      message: 'webhook_disabled'
    }
  }

  return withDeliveryClaim('webhook', params, async available => {
    if (!available) {
      return { channel: 'webhook' as const, status: 'skipped' as const, message: 'webhook_in_progress' }
    }
    return deliverWebhook(available, config, _context)
  })
}

async function deliverWebhook(
  params: NotificationDispatchParams,
  config: NotificationWebhookSettingsInput,
  context: WebhookLocaleContext
) {
  const pendingEntries = await resolvePendingWebhookEntries(params)
  if (pendingEntries !== null && pendingEntries.length === 0) {
    return {
      channel: 'webhook' as const,
      status: 'skipped' as const,
      message: 'webhook_already_sent'
    }
  }

  if (!pendingEntries) return sendWebhookGroup(params, config, context)
  // Monetary placeholders describe one currency. Do not combine unlike
  // amounts or require exchange rates to send a reminder.
  const groupAmounts = /\{\{subscription_(?:amount|currency)\}\}/.test(config.payloadTemplate)
  const groups = new Map<string, NotificationDedupEntry[]>()
  for (const entry of pendingEntries) {
    const key = groupAmounts ? entry.payload.currency : ''
    const group = groups.get(key)
    if (group) group.push(entry)
    else groups.set(key, [entry])
  }
  const results = []
  for (const entries of groups.values()) {
    const group = buildDispatchParamsFromDedupEntries(entries, {
      resourceKey: params.resourceKey, periodKey: params.periodKey, locale: context.locale
    })
    results.push(await sendWebhookGroup(group, config, context))
  }
  return results.find(result => result.status === 'failed') ?? results[0]
}

async function sendWebhookGroup(
  dispatchParams: NotificationDispatchParams,
  config: NotificationWebhookSettingsInput,
  context: WebhookLocaleContext
) {
  const deliveryEntries = dispatchParams.dedupEntries?.length
    ? dispatchParams.dedupEntries
    : [
        {
          eventType: dispatchParams.eventType,
          resourceKey: dispatchParams.resourceKey,
          periodKey: dispatchParams.periodKey,
          subscriptionId: dispatchParams.subscriptionId,
          phase: String(dispatchParams.payload.phase ?? ''),
          payload: dispatchParams.payload as NotificationDedupEntry['payload']
        }
      ]

  const targets = await ensureWebhookDeliveryRecords(deliveryEntries, dispatchParams.payload, config)

  try {
    const locale = await resolveWebhookLocale(context.locale)
    const current = normalizeWebhookSettings(await getPrimaryWebhookEndpoint())
    if (!isDeepStrictEqual(config, current)) {
      // The request was not made. Leave its entries pending for the next
      // scan, without counting an attempt or retrying successful groups.
      return {
        channel: 'webhook' as const, status: 'failed' as const,
        message: getMessage(locale, 'api.errors.notifications.destinationChanged')
      }
    }
    const result = await sendWebhookRequest(config, {
      eventType: dispatchParams.eventType,
      payload: dispatchParams.payload
    }, locale)

    const status: 'success' | 'failed' = result.statusCode >= 200 && result.statusCode < 300 ? 'success' : 'failed'
    await updateWebhookDeliveryRecords(
      targets,
      {
        status,
        responseCode: result.statusCode,
        responseBody: result.responseBody
      },
      dispatchParams.payload,
      config
    )

    return {
      channel: 'webhook' as const,
      status,
      message: status === 'failed' ? `webhook_http_${result.statusCode}` : undefined
    }
  } catch (error) {
    await updateWebhookDeliveryRecords(
      targets,
      {
        status: 'failed',
        responseCode: 0,
        responseBody: error instanceof Error ? error.message : 'Unknown error'
      },
      dispatchParams.payload,
      config
    )

    return {
      channel: 'webhook' as const,
      status: 'failed' as const,
      message: error instanceof Error ? error.message : 'webhook_dispatch_failed'
    }
  }
}
