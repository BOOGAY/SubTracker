import crypto from 'node:crypto'
import { formatAiSummaryPreviewText, getDefaultAiDashboardSummaryPreviewPrompt, getDefaultAiDashboardSummaryPrompt, getMessage, type AppLocale, type AiDashboardSummaryDto, type DashboardOverview } from '@subtracker/shared'
import { ensureAiSummaryConfig } from './ai.service'
import { getOverviewStatistics } from './statistics.service'
import { getAiConfig, getResolvedAppLocale } from './settings.service'
import { compareBudgetUsage } from '../utils/budget-priority'

type SummaryConfig = Awaited<ReturnType<typeof getAiConfig>>

type ChatCompletionPayload = {
  choices?: Array<{
    message?: {
      content?: string | Array<Record<string, unknown>>
    }
  }>
}

const DASHBOARD_SUMMARY_SCOPE = 'dashboard-overview' as const

let cachedSummary: AiDashboardSummaryDto | null = null
let inFlight: {
  source: SummarySource
  controller: AbortController
  promise: Promise<AiDashboardSummaryDto>
} | null = null

function inferUnconfiguredMessage(aiConfig: Awaited<ReturnType<typeof getAiConfig>>, locale: AppLocale) {
  if (!aiConfig.dashboardSummaryEnabled) return getMessage(locale, 'api.errors.ai.summaryDisabled')
  if (!aiConfig.enabled) return getMessage(locale, 'api.errors.ai.disabled')
  return getMessage(locale, 'api.errors.ai.summaryConfigIncomplete')
}

function logAiSummary(stage: string, details?: Record<string, unknown>) {
  if (!details) {
    console.log(`[ai-summary] ${stage}`)
    return
  }

  console.log(`[ai-summary] ${stage}`, details)
}

async function resolveDashboardSummaryPrompt(locale: AppLocale, promptTemplate?: string | null) {
  const normalized = String(promptTemplate ?? '').trim()
  return normalized || getDefaultAiDashboardSummaryPrompt(locale)
}


async function resolveDashboardSummaryPreviewPrompt(locale: AppLocale) {
  return getDefaultAiDashboardSummaryPreviewPrompt(locale)
}

function extractChatCompletionText(payload: ChatCompletionPayload) {
  const content = payload.choices?.[0]?.message?.content

  if (typeof content === 'string') {
    return content.trim()
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (typeof part?.text === 'string') return part.text
        return ''
      })
      .filter(Boolean)
      .join('\n')
      .trim()
  }

  return ''
}

function buildSummaryInput(overview: DashboardOverview) {
  const tagSpendTop = [...overview.tagSpend]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 6)
  const renewalModeDistribution = overview.renewalModeDistribution.filter((item) => item.count > 0 || (item.amount ?? 0) > 0)
  const currencyDistribution = overview.currencyDistribution
    .filter((item) => item.amount > 0)
    .sort((a, b) => b.amount - a.amount || a.currency.localeCompare(b.currency, 'en'))
    .slice(0, 8)
  const upcomingRenewalsTop = overview.upcomingRenewals.slice(0, 6)
  const topSubscriptionsByMonthlyCost = overview.topSubscriptionsByMonthlyCost.slice(0, 6)
  const upcomingByDayNonZero = overview.upcomingByDay
    .filter((item) => item.count > 0 || (item.amount ?? 0) > 0)
    .slice(0, 10)
  const tagBudgetUsageTop = (overview.tagBudgetUsage ?? [])
    .filter((item) => (item.ratio ?? 0) > 0 || item.spent > 0)
    .sort(compareBudgetUsage)
    .slice(0, 6)

  return {
    summary: {
      baseCurrency: overview.baseCurrency,
      activeSubscriptions: overview.activeSubscriptions,
      upcoming7Days: overview.upcoming7Days,
      upcoming30Days: overview.upcoming30Days,
      monthlyEstimatedBase: overview.monthlyEstimatedBase,
      yearlyEstimatedBase: overview.yearlyEstimatedBase,
      monthlyBudgetBase: overview.monthlyBudgetBase ?? null,
      yearlyBudgetBase: overview.yearlyBudgetBase ?? null,
      monthlyBudgetUsageRatio: overview.monthlyBudgetUsageRatio ?? null,
      yearlyBudgetUsageRatio: overview.yearlyBudgetUsageRatio ?? null
    },
    budgetSummary: overview.budgetSummary,
    tagSpendTop,
    statusDistribution: overview.statusDistribution,
    renewalModeDistribution,
    currencyDistribution,
    upcomingRenewalsTop,
    topSubscriptionsByMonthlyCost,
    upcomingByDayNonZero,
    tagBudgetSummary: overview.tagBudgetSummary ?? null,
    tagBudgetUsageTop
  }
}

type SummarySource = {
  config: SummaryConfig
  locale: AppLocale
  input: ReturnType<typeof buildSummaryInput>
  hash: string
}

function emptySummary(status: AiDashboardSummaryDto['status'], errorMessage: string | null = null): AiDashboardSummaryDto {
  return {
    scope: DASHBOARD_SUMMARY_SCOPE, status, errorMessage,
    content: null, previewContent: null, generatedAt: null, updatedAt: null,
    generatedLocale: null, sourceDataHash: null, fromCache: false, isStale: false,
    canGenerate: status === 'idle', needsGeneration: status === 'idle'
  }
}

function checkConfiguration(config: SummaryConfig, locale: AppLocale) {
  try {
    ensureAiSummaryConfig(config, locale)
    return null
  } catch {
    return emptySummary('unconfigured', inferUnconfiguredMessage(config, locale))
  }
}

function sameModel(a: SummaryConfig, b: SummaryConfig) {
  return a.enabled === b.enabled && a.dashboardSummaryEnabled === b.dashboardSummaryEnabled &&
    a.apiKey === b.apiKey && a.baseUrl === b.baseUrl && a.model === b.model &&
    a.dashboardSummaryPromptTemplate === b.dashboardSummaryPromptTemplate
}

// Stop waiting for a replaced model. The remote service may already have
// processed the original request, so also discard any late completion.
function retireObsoleteRequest(config: SummaryConfig) {
  if (!inFlight || sameModel(inFlight.source.config, config)) return
  inFlight.controller.abort()
  inFlight = null
}

async function readSource(requestedLocale?: AppLocale): Promise<SummarySource | AiDashboardSummaryDto> {
  const [config, locale] = await Promise.all([getAiConfig(), requestedLocale ?? getResolvedAppLocale()])
  retireObsoleteRequest(config)
  const blocked = checkConfiguration(config, locale)
  if (blocked) return blocked
  const overview = await getOverviewStatistics()
  const latest = await getAiConfig()
  retireObsoleteRequest(latest)
  if (!sameModel(config, latest)) return checkConfiguration(latest, locale) ?? emptySummary('idle')
  if (overview.missingCurrencies.length || overview.rateIsStale) {
    return emptySummary('failed', getMessage(locale, 'api.errors.ai.summaryRatesUnavailable'))
  }

  const input = buildSummaryInput(overview)
  const hash = crypto.createHash('sha256')
    .update(JSON.stringify([input, config.baseUrl, config.model, config.dashboardSummaryPromptTemplate]))
    .digest('hex')
  return { config, locale, input, hash }
}

// A slow rate lookup or model request can outlive the user's settings.
// Never submit another request using a disabled or replaced configuration.
async function changedConfiguration(source: SummarySource, signal: AbortSignal) {
  const current = await getAiConfig()
  if (!signal.aborted && sameModel(source.config, current)) return null
  return checkConfiguration(current, source.locale) ?? emptySummary('idle')
}

async function requestDashboardSummaryPreviewMarkdown(params: {
  signal: AbortSignal
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  summaryMarkdown: string
  locale: AppLocale
}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(params.timeoutMs, 20000))

  try {
    const response = await fetch(`${params.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content: await resolveDashboardSummaryPreviewPrompt(params.locale)
          },
          {
            role: 'user',
            content: getMessage(params.locale, 'ai.prompts.dashboard.previewUser.request', {
              payload: params.summaryMarkdown
            })
          }
        ]
      }),
      signal: AbortSignal.any([controller.signal, params.signal])
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(
        `${getMessage(params.locale, 'api.errors.ai.summaryPreviewRequestFailed')}: ${response.status}${errorText ? ` - ${errorText}` : ''}`
      )
    }

    const payload = (await response.json()) as ChatCompletionPayload
    const previewMarkdown = extractChatCompletionText(payload)

    if (!previewMarkdown.trim()) {
      throw new Error(getMessage(params.locale, 'api.errors.ai.summaryPreviewEmpty'))
    }

    return previewMarkdown
  } finally {
    clearTimeout(timeout)
  }
}

async function requestDashboardSummaryMarkdown(params: {
  signal: AbortSignal
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  promptTemplate?: string | null
  input: ReturnType<typeof buildSummaryInput>
  locale: AppLocale
}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(params.timeoutMs, 45000))

  try {
    const response = await fetch(`${params.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: await resolveDashboardSummaryPrompt(params.locale, params.promptTemplate)
          },
          {
            role: 'user',
            content: getMessage(params.locale, 'ai.prompts.dashboard.user.request', {
              payload: JSON.stringify(params.input, null, 2)
            })
          }
        ]
      }),
      signal: AbortSignal.any([controller.signal, params.signal])
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(
        `${getMessage(params.locale, 'api.errors.ai.summaryRequestFailed')}: ${response.status}${errorText ? ` - ${errorText}` : ''}`
      )
    }

    const payload = (await response.json()) as ChatCompletionPayload
    const markdown = extractChatCompletionText(payload)

    if (!markdown.trim()) {
      throw new Error(getMessage(params.locale, 'api.errors.ai.summaryEmpty'))
    }

    return markdown
  } finally {
    clearTimeout(timeout)
  }
}

export async function getDashboardAiSummary(locale?: AppLocale): Promise<AiDashboardSummaryDto> {
  const source = await readSource(locale)
  if ('status' in source) return source
  if (inFlight) return emptySummary('generating')
  if (!cachedSummary) return emptySummary('idle')

  const stale = cachedSummary.sourceDataHash !== source.hash || cachedSummary.generatedLocale !== source.locale
  if (stale && cachedSummary.status === 'failed') return emptySummary('idle')
  return {
    ...cachedSummary,
    fromCache: true,
    isStale: stale,
    needsGeneration: stale || cachedSummary.status === 'failed',
    content: stale ? null : cachedSummary.content,
    previewContent: stale ? null : cachedSummary.previewContent,
    generatedAt: stale ? null : cachedSummary.generatedAt
  }
}

async function generate(source: SummarySource, signal: AbortSignal): Promise<AiDashboardSummaryDto> {
  const { config, locale, input, hash } = source
  const connection = {
    signal,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    timeoutMs: config.timeoutMs,
    locale
  }
  try {
    const markdown = await requestDashboardSummaryMarkdown({
      ...connection, promptTemplate: config.dashboardSummaryPromptTemplate, input
    })
    const beforePreview = await changedConfiguration(source, signal)
    if (beforePreview) return beforePreview
    const preview = await requestDashboardSummaryPreviewMarkdown({
      ...connection, summaryMarkdown: markdown
    }).catch(() => formatAiSummaryPreviewText(markdown))
    const beforePublish = await changedConfiguration(source, signal)
    if (beforePublish) return beforePublish

    const now = new Date().toISOString()
    cachedSummary = {
      ...emptySummary('success'),
      content: markdown,
      previewContent: formatAiSummaryPreviewText(preview),
      generatedAt: now,
      updatedAt: now,
      generatedLocale: locale,
      sourceDataHash: hash,
      canGenerate: true
    }
    logAiSummary('persist:success', { contentLength: markdown.length, previewLength: preview.length })
  } catch (error) {
    const obsolete = await changedConfiguration(source, signal)
    if (obsolete) return obsolete
    const message = error instanceof Error ? error.message : getMessage(locale, 'api.errors.ai.summaryGenerateFailed')
    cachedSummary = {
      ...emptySummary('failed', message),
      updatedAt: new Date().toISOString(),
      generatedLocale: locale,
      sourceDataHash: hash,
      canGenerate: true,
      needsGeneration: true
    }
    logAiSummary('generate:failed')
  }
  return cachedSummary
}

export async function generateDashboardAiSummary(locale?: AppLocale): Promise<AiDashboardSummaryDto> {
  const atStart = cachedSummary
  const source = await readSource(locale)
  if ('status' in source) return source
  if (inFlight) {
    const running = inFlight.source
    return running.hash === source.hash && running.locale === source.locale && sameModel(running.config, source.config)
      ? inFlight.promise
      : emptySummary('generating')
  }

  // Another call may have started and finished while this one was reading
  // statistics. A later explicit regenerate still starts a fresh request.
  if (cachedSummary && cachedSummary !== atStart && cachedSummary.sourceDataHash === source.hash &&
      cachedSummary.generatedLocale === source.locale) {
    return { ...cachedSummary, fromCache: true }
  }
  const controller = new AbortController()
  const task = { source, controller, promise: generate(source, controller.signal) }
  inFlight = task
  try {
    return await task.promise
  } finally {
    if (inFlight === task) inFlight = null
  }
}

export function resetDashboardAiSummaryCacheForTests() {
  inFlight?.controller.abort()
  cachedSummary = null
  inFlight = null
}
