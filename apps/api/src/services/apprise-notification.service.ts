import { NOTIFICATION_TIMEOUT_MS, readNotificationText, requestNotificationText } from './notification-http'
import {
  DEFAULT_APP_LOCALE,
  getMessage,
  type AppLocale,
  type AppriseConfigInput
} from '@subtracker/shared'
import { validateNotificationTargetUrl } from './notification-url.service'
import {
  APPRISE_ENABLED_TARGET_TAG,
  buildAppriseConfigText,
  getAppriseTargetInternalTag,
  hasAppriseTargets,
  sameAppriseDestination
} from './apprise-config.service'
import { queueSavedApprise } from './apprise-queue'
import { getSavedAppriseSettings } from './settings.service'
import type { DirectNotificationMessage } from './notification-presentation.service'

type AppriseRequestOptions = {
  method: 'GET' | 'POST'
  ignoreSsl: boolean
  locale: AppLocale
  body?: string
  contentType?: string
}

function resolveAppriseBaseUrl(apiBaseUrl: string, locale: AppLocale = DEFAULT_APP_LOCALE) {
  const target = validateNotificationTargetUrl(apiBaseUrl.trim(), {
    label: getMessage(locale, 'settings.labels.appriseApiBaseUrl'),
    locale,
    allowPrivateHost: true
  })

  if (!target.pathname.endsWith('/')) {
    target.pathname = `${target.pathname}/`
  }

  target.search = ''
  target.hash = ''
  return target
}

function buildAppriseEndpoint(apiBaseUrl: string, relativePath: string, locale: AppLocale) {
  return new URL(relativePath.replace(/^\/+/, ''), resolveAppriseBaseUrl(apiBaseUrl, locale))
}

async function requestApprise(
  requestUrl: URL,
  options: AppriseRequestOptions
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {
    Accept: 'application/json'
  }

  if (options.body !== undefined) {
    headers['Content-Type'] = options.contentType ?? 'application/json'
  }

  if (!options.ignoreSsl) {
    const response = await fetch(requestUrl, {
      signal: AbortSignal.timeout(NOTIFICATION_TIMEOUT_MS),
      method: options.method,
      headers,
      body: options.body
    })

    return {
      status: response.status,
      text: await readNotificationText(response, true)
    }
  }

  const result = await requestNotificationText(requestUrl, {
    method: options.method, headers, body: options.body, ignoreSsl: options.ignoreSsl
  })
  return { status: result.statusCode, text: result.responseBody }
}

function ensureAppriseConfigReady(config: AppriseConfigInput) {
  const apiBaseUrl = config.apiBaseUrl?.trim()
  const key = config.key?.trim()
  if (!apiBaseUrl || !key || !hasAppriseTargets(config)) {
    throw new Error(getMessage(DEFAULT_APP_LOCALE, 'api.errors.notifications.appriseDisabledOrIncomplete'))
  }

  return {
    apiBaseUrl,
    key
  }
}

function resolveAppriseTag(config: AppriseConfigInput, targetId?: string) {
  if (!targetId) {
    return APPRISE_ENABLED_TARGET_TAG
  }

  const target = config.targets.find((item) => item.id === targetId)
  if (!target) {
    throw new Error(getMessage(DEFAULT_APP_LOCALE, 'api.errors.notifications.appriseTargetNotFound'))
  }

  return getAppriseTargetInternalTag(targetId)
}

async function postAppriseJson(
  apiBaseUrl: string,
  path: string,
  payload: Record<string, unknown>,
  options: {
    ignoreSsl: boolean
    locale: AppLocale
  }
) {
  const response = await requestApprise(buildAppriseEndpoint(apiBaseUrl, path, options.locale), {
    method: 'POST',
    ignoreSsl: options.ignoreSsl,
    locale: options.locale,
    body: JSON.stringify(payload),
    contentType: 'application/json'
  })

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `${getMessage(DEFAULT_APP_LOCALE, 'api.errors.notifications.appriseRequestFailed')}: HTTP ${response.status}${response.text ? ` ${response.text}` : ''}`.trim()
    )
  }
}

export async function syncAppriseConfig(
  config: AppriseConfigInput,
  options: {
    locale?: AppLocale
    keyOverride?: string
  } = {}
) {
  const locale = options.locale ?? DEFAULT_APP_LOCALE
  const { apiBaseUrl, key } = ensureAppriseConfigReady(config)

  await postAppriseJson(
    apiBaseUrl,
    `add/${encodeURIComponent(options.keyOverride ?? key)}`,
    {
      config: buildAppriseConfigText(config),
      format: 'text'
    },
    {
      ignoreSsl: config.ignoreSsl,
      locale
    }
  )
}

export async function deleteAppriseConfig(
  config: Pick<AppriseConfigInput, 'apiBaseUrl' | 'ignoreSsl'>,
  key: string,
  locale: AppLocale = DEFAULT_APP_LOCALE
) {
  const apiBaseUrl = String(config.apiBaseUrl ?? '').trim()
  if (!apiBaseUrl || !String(key ?? '').trim()) {
    return
  }

  try {
    await postAppriseJson(
      apiBaseUrl,
      `del/${encodeURIComponent(key)}`,
      {},
      {
        ignoreSsl: Boolean(config.ignoreSsl),
        locale
      }
    )
  } catch {
    // best-effort cleanup only
  }
}

async function notifyAppriseKey(
  message: DirectNotificationMessage,
  config: AppriseConfigInput,
  options: {
    locale: AppLocale
    keyOverride?: string
    targetId?: string
    allowResync?: boolean
  }
) {
  const { apiBaseUrl, key } = ensureAppriseConfigReady(config)
  const response = await requestApprise(buildAppriseEndpoint(apiBaseUrl, `notify/${encodeURIComponent(options.keyOverride ?? key)}`, options.locale), {
    method: 'POST',
    ignoreSsl: config.ignoreSsl,
    locale: options.locale,
    body: JSON.stringify({
      title: message.title,
      body: message.markdown || message.text,
      format: 'markdown',
      type: 'info',
      tag: resolveAppriseTag(config, options.targetId)
    }),
    contentType: 'application/json'
  })

  if (response.status === 204 && options.allowResync !== false && !options.keyOverride) {
    await requireSavedDestination(config, options.locale)
    await syncAppriseConfig(config, { locale: options.locale })
    await requireSavedDestination(config, options.locale)
    return notifyAppriseKey(message, config, {
      ...options,
      allowResync: false
    })
  }

  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `${getMessage(DEFAULT_APP_LOCALE, 'api.errors.notifications.appriseRequestFailed')}: HTTP ${response.status}${response.text ? ` ${response.text}` : ''}`.trim()
    )
  }
}

async function requireSavedDestination(config: AppriseConfigInput, locale: AppLocale) {
  const saved = await getSavedAppriseSettings()
  if (!saved.appriseNotificationsEnabled || !sameAppriseDestination(saved.appriseConfig, config)) {
    // Never redirect an older message to the new recipients or restore the old ones.
    throw new Error(getMessage(locale, 'api.errors.notifications.appriseDisabledOrIncomplete'))
  }
  return saved.appriseConfig
}

export async function sendAppriseWithConfig(
  message: DirectNotificationMessage,
  config: AppriseConfigInput,
  options: {
    locale?: AppLocale
    targetId?: string
    keyOverride?: string
    syncBeforeSend?: boolean
  } = {}
) {
  const locale = options.locale ?? DEFAULT_APP_LOCALE
  const deliver = async () => {
    const current = options.keyOverride ? null : await requireSavedDestination(config, locale)
    // A queued settings save may have completed after the caller took its snapshot.
    if (current ? current.lastSyncStatus !== 'synced' : options.syncBeforeSend) {
      await syncAppriseConfig(config, { locale, keyOverride: options.keyOverride })
      if (!options.keyOverride) await requireSavedDestination(config, locale)
    }
    await notifyAppriseKey(message, config, {
      locale,
      targetId: options.targetId,
      keyOverride: options.keyOverride,
      allowResync: !options.keyOverride
    })
  }

  return options.keyOverride ? deliver() : queueSavedApprise(deliver)
}

