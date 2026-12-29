import { getMessage, type AppLocale, type WebhookEventType } from '@subtracker/shared'

export type NotificationEntryPayload = {
  id: string
  name: string
  nextRenewalDate: string
  notifyDaysBefore: number
  amount: number
  currency: string
  status: string
  tagNames: string[]
  websiteUrl: string
  notes: string
  phase: 'upcoming' | 'due_today' | 'overdue' | 'summary' | 'plan_due'
  daysUntilRenewal: number
  daysOverdue: number
  reminderRuleTime: string
  reminderRuleDays: number
  plan?: {
    id: string
    name: string
    amount: number
    currency: string
    intervalCount: number
    intervalUnit: string
    nextDate: string
    notifyTime: string
    notes: string
  }
}

export type NotificationSummarySection = {
  phase: string
  title: string
  eventType: WebhookEventType
  subscriptions: NotificationEntryPayload[]
}

export type NotificationDedupEntry = {
  eventType: WebhookEventType
  phase: string
  resourceKey: string
  periodKey: string
  subscriptionId?: string
  payload: NotificationEntryPayload
  customTemplate?: NotificationDispatchParams['customTemplate']
}

export type NotificationDispatchParams = {
  eventType: WebhookEventType
  resourceKey: string
  periodKey: string
  subscriptionId?: string
  payload: Record<string, unknown>
  dedupEntries?: NotificationDedupEntry[]
  customTemplate?: {
    titleTemplate: string
    bodyTemplate: string
  }
}

type NotificationMergedPayload = {
  merged: true
  mergedCount: number
  mergedSections: NotificationSummarySection[]
  name: string
  nextRenewalDate: string
  notifyDaysBefore: number
  amount: number | null
  currency: string | null
  status: string
  tagNames: string[]
  websiteUrl: string
  notes: string
  phase: 'summary'
  daysUntilRenewal: number
  daysOverdue: number
  reminderRuleTime: string
  reminderRuleDays: number
  subscriptions: NotificationEntryPayload[]
}

function getSummaryPhaseTitle(phase: string, locale: AppLocale = 'zh-CN') {
  if (phase === 'upcoming') return getMessage(locale, 'notifications.merge.phaseUpcoming')
  if (phase === 'due_today') return getMessage(locale, 'notifications.merge.phaseDueToday')

  const overdueMatch = phase.match(/^overdue_day_(\d+)$/)
  if (overdueMatch) {
    return getMessage(locale, 'notifications.merge.phaseOverdueDay', { days: overdueMatch[1] })
  }

  return phase
}

export function buildMergedSummarySections(entries: NotificationDedupEntry[], locale: AppLocale = 'zh-CN'): NotificationSummarySection[] {
  const groups = new Map<string, NotificationSummarySection>()

  for (const entry of entries) {
    const existing = groups.get(entry.phase)
    if (existing) {
      existing.subscriptions.push(entry.payload)
      continue
    }

    groups.set(entry.phase, {
      phase: entry.phase,
      title: getSummaryPhaseTitle(entry.phase, locale),
      eventType: entry.eventType,
      subscriptions: [entry.payload]
    })
  }

  return Array.from(groups.values()).sort((a, b) => {
    const phaseWeight = (phase: string) => {
      if (phase === 'upcoming') return 1
      if (phase === 'due_today') return 2
      const overdueMatch = phase.match(/^overdue_day_(\d+)$/)
      if (overdueMatch) return 100 + Number(overdueMatch[1])
      return 999
    }

    return phaseWeight(a.phase) - phaseWeight(b.phase)
  })
}

export function buildMergedPayload(entries: NotificationDedupEntry[], locale: AppLocale = 'zh-CN'): NotificationMergedPayload {
  const sections = buildMergedSummarySections(entries, locale)
  const flattenedSubscriptions = sections.flatMap((section) => section.subscriptions)
  const hasOverdue = sections.some((section) => section.eventType === 'subscription.overdue')
  const currency = flattenedSubscriptions[0]?.currency
  const homogeneous = currency && flattenedSubscriptions.every(item => item.currency === currency)

  return {
    merged: true,
    mergedCount: flattenedSubscriptions.length,
    mergedSections: sections,
    name: getMessage(locale, 'notifications.merge.summaryName', { count: flattenedSubscriptions.length }),
    nextRenewalDate: flattenedSubscriptions[0]?.nextRenewalDate ?? '',
    notifyDaysBefore: 0,
    amount: homogeneous ? flattenedSubscriptions.reduce((sum, item) => sum + item.amount, 0) : null,
    currency: homogeneous ? currency : null,
    status: hasOverdue ? 'expired' : flattenedSubscriptions[0]?.status ?? 'active',
    tagNames: [],
    websiteUrl: '',
    notes: '',
    phase: 'summary',
    daysUntilRenewal: Math.min(...flattenedSubscriptions.map((item) => item.daysUntilRenewal)),
    daysOverdue: Math.max(...flattenedSubscriptions.map((item) => item.daysOverdue)),
    reminderRuleTime: flattenedSubscriptions[0]?.reminderRuleTime ?? '00:00',
    reminderRuleDays: flattenedSubscriptions[0]?.reminderRuleDays ?? 0,
    subscriptions: flattenedSubscriptions
  }
}

export function buildMergedPeriodKey(entries: Array<Pick<NotificationDedupEntry, 'periodKey'>>) {
  return entries.map((entry) => entry.periodKey).sort().join('|')
}

// The persistent dedup records only prove completed sends. Protect the window
// from the first lookup through the final write in this API process as well.
const delivering = new Set<string>()

export async function withDeliveryClaim<T>(
  channel: string,
  params: NotificationDispatchParams,
  deliver: (available: NotificationDispatchParams | null) => Promise<T>
): Promise<T> {
  const claimed: string[] = []
  const take = (entry: Pick<NotificationDispatchParams, 'eventType' | 'resourceKey' | 'periodKey'>) => {
    const key = JSON.stringify([channel, entry.eventType, entry.resourceKey, entry.periodKey])
    if (delivering.has(key)) return false
    delivering.add(key)
    claimed.push(key)
    return true
  }
  try {
    const entries = params.dedupEntries
    if (!entries?.length) return await deliver(take(params) ? params : null)
    // A manual scan can overlap only part of a scheduled summary. Never
    // mark a sibling as sent just because the other delivery is in flight.
    const available = entries.filter(take)
    if (available.length === entries.length) return await deliver(params)
    return await deliver(available.length ? buildDispatchParamsFromDedupEntries(available) : null)
  } finally {
    for (const key of claimed) delivering.delete(key)
  }
}

export function buildDispatchParamsFromDedupEntries(
  entries: NotificationDedupEntry[],
  fallback?: Partial<Pick<NotificationDispatchParams, 'resourceKey' | 'periodKey'>> & { locale?: AppLocale }
): NotificationDispatchParams {
  if (entries.length === 0) {
    throw new Error(
      getMessage(fallback?.locale ?? 'zh-CN', 'api.errors.notifications.emptyDedupEntries')
    )
  }

  if (entries.length === 1) {
    const [entry] = entries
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

  return {
    eventType: entries.some((entry) => entry.eventType === 'subscription.overdue')
      ? 'subscription.overdue'
      : 'subscription.reminder_due',
    resourceKey: fallback?.resourceKey ?? 'subscriptions:scan-summary',
    periodKey: fallback?.periodKey ?? `summary:${buildMergedPeriodKey(entries)}`,
    payload: buildMergedPayload(entries, fallback?.locale),
    dedupEntries: entries
  }
}
