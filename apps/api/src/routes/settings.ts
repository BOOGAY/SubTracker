import { isDeepStrictEqual } from 'node:util'
import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../db'
import {
  AppriseConfigSchema,
  resolveNotificationTemplateConfig,
  DEFAULT_ADVANCE_REMINDER_RULES,
  DEFAULT_OVERDUE_REMINDER_RULES,
  SettingsSchema,
  getMessage,
  type AppLocale,
  type SettingsInput
} from '@subtracker/shared'
import { sendError, sendOk } from '../http'
import { detectRequestLocale } from '../i18n'
import { getAppSettings, setSetting } from '../services/settings.service'
import { validateNotificationTargetUrl } from '../services/notification-url.service'
import {
  buildAdvanceReminderRulesFromLegacy,
  buildOverdueReminderRules,
  deriveNotifyDaysBeforeFromAdvanceRules,
  deriveNotifyOnDueDayFromAdvanceRules,
  deriveOverdueReminderDaysFromRules,
  normalizeReminderRules
} from '../services/reminder-rules.service'
import {
  buildFailedAppriseSyncState,
  buildIdleAppriseSyncState,
  buildSuccessfulAppriseSyncState,
  hasEnabledAppriseTargets,
  normalizeAppriseTargets,
  sameAppriseDestination,
  withAppriseSyncState
} from '../services/apprise-config.service'
import { syncAppriseConfig } from '../services/apprise-notification.service'
import { queueSavedApprise } from '../services/apprise-queue'
import { createSubtrackerBackupArchive } from '../services/subtracker-backup.service'
import { requireStableSettings } from './restore-guard'

function hasDirectForgotPasswordChannelEnabled(settings: {
  emailNotificationsEnabled: boolean
  pushplusNotificationsEnabled: boolean
  telegramNotificationsEnabled: boolean
  serverchanNotificationsEnabled: boolean
  gotifyNotificationsEnabled: boolean
  barkNotificationsEnabled: boolean
  notifyxNotificationsEnabled: boolean
  appriseNotificationsEnabled: boolean
  appriseConfig: Awaited<ReturnType<typeof getAppSettings>>['appriseConfig']
}) {
  return Boolean(
    settings.emailNotificationsEnabled ||
      settings.pushplusNotificationsEnabled ||
      settings.telegramNotificationsEnabled ||
      settings.serverchanNotificationsEnabled ||
      settings.gotifyNotificationsEnabled ||
      settings.barkNotificationsEnabled ||
      settings.notifyxNotificationsEnabled ||
      (settings.appriseNotificationsEnabled && hasEnabledAppriseTargets(settings.appriseConfig))
  )
}

function normalizeAppriseConfigPayload(
  currentConfig: Awaited<ReturnType<typeof getAppSettings>>['appriseConfig'],
  incomingConfig?: Partial<Awaited<ReturnType<typeof getAppSettings>>['appriseConfig']>
) {
  if (!incomingConfig) {
    return currentConfig
  }

  const merged = AppriseConfigSchema.parse({
    ...currentConfig,
    ...incomingConfig,
    targets: incomingConfig.targets ? normalizeAppriseTargets(incomingConfig.targets) : currentConfig.targets
  })

  return {
    ...merged,
    lastSyncStatus: currentConfig.lastSyncStatus,
    lastSyncAt: currentConfig.lastSyncAt,
    lastSyncError: currentConfig.lastSyncError
  }
}

function isBarkCustomServerUrl(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.pathname.replace(/\/+$/, '') !== ''
  } catch {
    return false
  }
}

function validateSettingsPayload(
  settings: Awaited<ReturnType<typeof getAppSettings>>,
  locale: AppLocale = 'zh-CN'
) {
  const fieldSeparator = getMessage(locale, 'common.separators.fieldList')
  const labels = {
    smtpHost: getMessage(locale, 'settings.labels.smtpHost'),
    port: getMessage(locale, 'common.labels.port'),
    username: getMessage(locale, 'common.labels.username'),
    password: getMessage(locale, 'common.labels.password'),
    from: getMessage(locale, 'common.labels.from'),
    to: getMessage(locale, 'common.labels.to'),
    resendApiUrl: getMessage(locale, 'settings.labels.resendApiUrl'),
    resendApiKey: getMessage(locale, 'settings.labels.resendApiKey'),
    botToken: getMessage(locale, 'settings.labels.botToken'),
    chatId: getMessage(locale, 'settings.labels.chatId'),
    sendKey: getMessage(locale, 'settings.labels.sendKey'),
    url: getMessage(locale, 'common.labels.url'),
    token: getMessage(locale, 'common.labels.token'),
    serverUrl: getMessage(locale, 'common.labels.serverUrl'),
    deviceKey: getMessage(locale, 'common.labels.deviceKey'),
    key: getMessage(locale, 'common.labels.key'),
    team: getMessage(locale, 'common.labels.team'),
    providerName: getMessage(locale, 'settings.labels.providerName'),
    model: getMessage(locale, 'common.labels.model'),
    apiBaseUrl: getMessage(locale, 'settings.labels.apiBaseUrl'),
    apiKey: getMessage(locale, 'settings.labels.apiKey'),
    appriseApiBaseUrl: getMessage(locale, 'settings.labels.appriseApiBaseUrl'),
    appriseKey: getMessage(locale, 'settings.labels.appriseKey')
  }

  if (settings.emailNotificationsEnabled) {
    const missingEmailFields =
      settings.emailProvider === 'resend'
        ? [
            [labels.resendApiUrl, settings.resendConfig.apiBaseUrl],
            [labels.resendApiKey, settings.resendConfig.apiKey],
            [labels.from, settings.resendConfig.from],
            [labels.to, settings.resendConfig.to]
          ]
        : [
            [labels.smtpHost, settings.smtpConfig.host],
            [labels.port, settings.smtpConfig.port],
            [labels.username, settings.smtpConfig.username],
            [labels.password, settings.smtpConfig.password],
            [labels.from, settings.smtpConfig.from],
            [labels.to, settings.smtpConfig.to]
          ]

    const missingEmailLabels = missingEmailFields
      .filter(([, value]) => !String(value ?? '').trim())
      .map(([label]) => label)

    if (missingEmailLabels.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.emailFieldsRequired', {
          fields: missingEmailLabels.join(fieldSeparator)
        })
      )
    }
  }

  if (settings.pushplusNotificationsEnabled && !settings.pushplusConfig.token.trim()) {
    throw new Error(getMessage(locale, 'api.errors.settings.pushplusTokenRequired'))
  }

  const missingTelegramFields = [
    [labels.botToken, settings.telegramConfig.botToken],
    [labels.chatId, settings.telegramConfig.chatId]
  ]
    .filter(([, value]) => !String(value ?? '').trim())
    .map(([label]) => label)

  if (settings.telegramNotificationsEnabled && missingTelegramFields.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.telegramFieldsRequired', {
          fields: missingTelegramFields.join(fieldSeparator)
        })
      )
  }

  if (settings.serverchanNotificationsEnabled && !settings.serverchanConfig.sendkey.trim()) {
    throw new Error(getMessage(locale, 'api.errors.settings.serverchanSendKeyRequired'))
  }

  if (settings.gotifyNotificationsEnabled) {
    const missingGotifyFields = [
      [labels.url, settings.gotifyConfig.url],
      [labels.token, settings.gotifyConfig.token]
    ]
      .filter(([, value]) => !String(value ?? '').trim())
      .map(([label]) => label)

    if (missingGotifyFields.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.gotifyFieldsRequired', {
          fields: missingGotifyFields.join(fieldSeparator)
        })
      )
    }

    validateNotificationTargetUrl(settings.gotifyConfig.url.trim(), {
      label: getMessage(locale, 'settings.labels.gotifyTargetUrl'),
      locale,
      allowPrivateHost: true
    })
  }

  if (settings.barkNotificationsEnabled) {
    if (!String(settings.barkConfig.serverUrl ?? '').trim()) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.barkFieldsRequired', {
          fields: labels.serverUrl
        })
      )
    }

    const barkUrl = validateNotificationTargetUrl(settings.barkConfig.serverUrl.trim(), {
      label: getMessage(locale, 'settings.labels.barkServerUrl'),
      locale,
      allowPrivateHost: true
    })

    if (!isBarkCustomServerUrl(barkUrl.toString()) && !String(settings.barkConfig.deviceKey ?? '').trim()) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.barkFieldsRequired', {
          fields: labels.deviceKey
        })
      )
    }
  }

  if (settings.notifyxNotificationsEnabled) {
    const missingNotifyxFields = [[labels.apiKey, settings.notifyxConfig.apiKey]]
      .filter(([, value]) => !String(value ?? '').trim())
      .map(([label]) => label)

    if (missingNotifyxFields.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.notifyxFieldsRequired', {
          fields: missingNotifyxFields.join(fieldSeparator)
        })
      )
    }
  }

  if (settings.appriseNotificationsEnabled) {
    const missingAppriseFields = [
      [labels.appriseApiBaseUrl, settings.appriseConfig.apiBaseUrl],
      [labels.appriseKey, settings.appriseConfig.key]
    ]
      .filter(([, value]) => !String(value ?? '').trim())
      .map(([label]) => label)

    if (missingAppriseFields.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.appriseFieldsRequired', {
          fields: missingAppriseFields.join(fieldSeparator)
        })
      )
    }

    if (!settings.appriseConfig.targets.length) {
      throw new Error(getMessage(locale, 'api.errors.settings.appriseTargetsRequired'))
    }

    if (!hasEnabledAppriseTargets(settings.appriseConfig)) {
      throw new Error(getMessage(locale, 'api.errors.settings.appriseEnabledTargetsRequired'))
    }

    if (settings.appriseConfig.targets.some((target) => !target.id || !target.name.trim() || !target.url.trim())) {
      throw new Error(getMessage(locale, 'api.errors.settings.appriseTargetFieldsRequired'))
    }

    const targetUrls = settings.appriseConfig.targets.map((target) => target.url.trim())
    if (new Set(targetUrls).size !== targetUrls.length) {
      throw new Error(getMessage(locale, 'api.errors.settings.appriseTargetUrlDuplicate'))
    }

    validateNotificationTargetUrl(settings.appriseConfig.apiBaseUrl.trim(), {
      label: getMessage(locale, 'settings.labels.appriseApiBaseUrl'),
      locale,
      allowPrivateHost: true
    })
  }

  const missingAiFields = [
    [labels.providerName, settings.aiConfig.providerName],
    [labels.model, settings.aiConfig.model],
    [labels.apiBaseUrl, settings.aiConfig.baseUrl],
    [labels.apiKey, settings.aiConfig.apiKey]
  ]
    .filter(([, value]) => !String(value ?? '').trim())
    .map(([label]) => label)

  if (settings.aiConfig.enabled && missingAiFields.length) {
      throw new Error(
        getMessage(locale, 'api.errors.settings.aiFieldsRequired', {
          fields: missingAiFields.join(fieldSeparator)
        })
      )
  }
}

function normalizeReminderSettingsPayload(
  payload: Partial<Awaited<ReturnType<typeof getAppSettings>>>,
  currentSettings: Awaited<ReturnType<typeof getAppSettings>>,
  locale: AppLocale = 'zh-CN'
) {
  const nextSettings = {
    defaultAdvanceReminderRules:
      payload.defaultAdvanceReminderRules !== undefined
        ? normalizeReminderRules(payload.defaultAdvanceReminderRules, 'advance', locale)
        : payload.defaultNotifyDays !== undefined || payload.notifyOnDueDay !== undefined
          ? buildAdvanceReminderRulesFromLegacy(
              payload.defaultNotifyDays ?? currentSettings.defaultNotifyDays,
              payload.notifyOnDueDay ?? currentSettings.notifyOnDueDay
            ) || DEFAULT_ADVANCE_REMINDER_RULES
          : currentSettings.defaultAdvanceReminderRules,
    defaultOverdueReminderRules:
      payload.defaultOverdueReminderRules !== undefined
        ? normalizeReminderRules(payload.defaultOverdueReminderRules, 'overdue', locale)
        : payload.overdueReminderDays !== undefined
          ? buildOverdueReminderRules(payload.overdueReminderDays) || DEFAULT_OVERDUE_REMINDER_RULES
          : currentSettings.defaultOverdueReminderRules
  }

  return {
    ...nextSettings,
    defaultNotifyDays: deriveNotifyDaysBeforeFromAdvanceRules(nextSettings.defaultAdvanceReminderRules),
    notifyOnDueDay: deriveNotifyOnDueDayFromAdvanceRules(nextSettings.defaultAdvanceReminderRules),
    overdueReminderDays: deriveOverdueReminderDaysFromRules(nextSettings.defaultOverdueReminderRules)
  }
}

function prepareSettingsPatch(data: Partial<SettingsInput>, currentSettings: SettingsInput, locale: AppLocale) {
  const normalizedReminderSettings = normalizeReminderSettingsPayload(data, currentSettings, locale)
  const nextSettings = {
    ...currentSettings,
    ...data,
    ...normalizedReminderSettings,
    emailProvider: data.emailProvider ?? currentSettings.emailProvider,
    smtpConfig: data.smtpConfig ? { ...currentSettings.smtpConfig, ...data.smtpConfig } : currentSettings.smtpConfig,
    resendConfig: data.resendConfig ? { ...currentSettings.resendConfig, ...data.resendConfig } : currentSettings.resendConfig,
    pushplusConfig: data.pushplusConfig ? { ...currentSettings.pushplusConfig, ...data.pushplusConfig } : currentSettings.pushplusConfig,
    telegramConfig: data.telegramConfig
      ? { ...currentSettings.telegramConfig, ...data.telegramConfig }
      : currentSettings.telegramConfig,
    serverchanNotificationsEnabled: data.serverchanNotificationsEnabled ?? currentSettings.serverchanNotificationsEnabled,
    gotifyNotificationsEnabled: data.gotifyNotificationsEnabled ?? currentSettings.gotifyNotificationsEnabled,
    barkNotificationsEnabled: data.barkNotificationsEnabled ?? currentSettings.barkNotificationsEnabled,
    notifyxNotificationsEnabled: data.notifyxNotificationsEnabled ?? currentSettings.notifyxNotificationsEnabled,
    appriseNotificationsEnabled: data.appriseNotificationsEnabled ?? currentSettings.appriseNotificationsEnabled,
    serverchanConfig: data.serverchanConfig
      ? { ...currentSettings.serverchanConfig, ...data.serverchanConfig }
      : currentSettings.serverchanConfig,
    gotifyConfig: data.gotifyConfig ? { ...currentSettings.gotifyConfig, ...data.gotifyConfig } : currentSettings.gotifyConfig,
    barkConfig: data.barkConfig ? { ...currentSettings.barkConfig, ...data.barkConfig } : currentSettings.barkConfig,
    notifyxConfig: data.notifyxConfig
      ? { ...currentSettings.notifyxConfig, ...data.notifyxConfig }
      : currentSettings.notifyxConfig,
    appriseConfig: normalizeAppriseConfigPayload(currentSettings.appriseConfig, data.appriseConfig),
    notificationTemplateConfig: data.notificationTemplateConfig
      ? resolveNotificationTemplateConfig({
          ...currentSettings.notificationTemplateConfig,
          ...data.notificationTemplateConfig,
          text: {
            ...currentSettings.notificationTemplateConfig.text,
            ...data.notificationTemplateConfig.text
          },
          markdown: {
            ...currentSettings.notificationTemplateConfig.markdown,
            ...data.notificationTemplateConfig.markdown
          },
          html: {
            ...currentSettings.notificationTemplateConfig.html,
            ...data.notificationTemplateConfig.html
          }
        }, locale)
      : currentSettings.notificationTemplateConfig,
    aiConfig: data.aiConfig
      ? {
          ...currentSettings.aiConfig,
          ...data.aiConfig,
          capabilities: {
            ...currentSettings.aiConfig.capabilities,
            ...data.aiConfig.capabilities
          }
        }
      : currentSettings.aiConfig
  }
  validateSettingsPayload(nextSettings, locale)
  const hasRecoveryChannel = hasDirectForgotPasswordChannelEnabled(nextSettings)
  if (data.forgotPasswordEnabled && !hasRecoveryChannel) {
    throw new Error('api.errors.auth.forgotPasswordChannelRequired')
  }

  // Only write requested fields and their derivatives. Do not revive stale
  // recovery flags when re-enabling the first channel.
  const updates = new Map<string, unknown>()
  for (const key of Object.keys(data) as Array<keyof SettingsInput>) {
    if (data[key] !== undefined) updates.set(key, nextSettings[key])
  }
  if (hasRecoveryChannel !== hasDirectForgotPasswordChannelEnabled(currentSettings)) {
    updates.set('forgotPasswordEnabled', hasRecoveryChannel && nextSettings.forgotPasswordEnabled)
  }
  if (data.defaultAdvanceReminderRules !== undefined || data.defaultNotifyDays !== undefined || data.notifyOnDueDay !== undefined) {
    updates.set('defaultAdvanceReminderRules', nextSettings.defaultAdvanceReminderRules)
    updates.set('defaultNotifyDays', nextSettings.defaultNotifyDays)
    updates.set('notifyOnDueDay', nextSettings.notifyOnDueDay)
  }
  if (data.defaultOverdueReminderRules !== undefined || data.overdueReminderDays !== undefined) {
    updates.set('defaultOverdueReminderRules', nextSettings.defaultOverdueReminderRules)
    updates.set('overdueReminderDays', nextSettings.overdueReminderDays)
  }

  const appriseTouched = data.appriseNotificationsEnabled !== undefined || data.appriseConfig !== undefined
  if (appriseTouched) {
    updates.set('appriseConfig', withAppriseSyncState(nextSettings.appriseConfig, buildIdleAppriseSyncState()))
  }
  return { updates, appriseTouched }
}

async function syncSavedApprise(config: SettingsInput['appriseConfig'], locale: AppLocale) {
  // Transaction callbacks may resume out of commit order. Check the actual
  // destination at both ends of the network operation, outside the write lock.
  const saved = await getAppSettings()
  if (!saved.appriseNotificationsEnabled || !sameAppriseDestination(saved.appriseConfig, config)) return
  let state
  try {
    await syncAppriseConfig(config, { locale })
    state = buildSuccessfulAppriseSyncState()
  } catch (error) {
    state = buildFailedAppriseSyncState(error)
  }
  await prisma.$transaction(async tx => {
    const current = await getAppSettings(tx)
    if (current.appriseNotificationsEnabled && sameAppriseDestination(current.appriseConfig, config)) {
      await setSetting('appriseConfig', withAppriseSyncState(config, state), tx)
    }
  })
}

// Older clients can still send a plain settings patch. Only the tag editor
// sends this precondition, which must never be stored as a setting.
const settingsPatchSchema = SettingsSchema.partial().extend({
  expectedTagBudgetState: z.object({
    baseCurrency: z.string().length(3),
    tagBudgets: z.record(z.string(), z.number().nonnegative()),
    tags: z.array(z.object({ id: z.string(), name: z.string() }))
  }).optional()
}).refine(data => !data.expectedTagBudgetState || data.tagBudgets !== undefined)

export async function settingsRoutes(app: FastifyInstance) {
  app.get('/settings/export/backup', async (_request, reply) => {
    const archive = await createSubtrackerBackupArchive()
    reply.header('Content-Type', archive.contentType)
    reply.header('Content-Disposition', `attachment; filename="${archive.filename}"`)
    return reply.send(archive.buffer)
  })

  app.get('/settings', { preHandler: requireStableSettings }, async (_, reply) => {
    const settings = await getAppSettings()
    return sendOk(reply, settings)
  })

  app.patch('/settings', { preHandler: requireStableSettings }, async (request, reply) => {
    const locale = request.locale ?? detectRequestLocale(request)
    const rawBody = request.body as Record<string, unknown> | null | undefined
    if (rawBody && typeof rawBody === 'object' && ('systemDefaultLocale' in rawBody || 'appLocale' in rawBody)) {
      return sendError(reply, 422, 'validation_error', 'api.errors.validation.invalidSettingsPayload', undefined, {
        locale
      })
    }

    const parsed = settingsPatchSchema.safeParse(request.body)
    if (!parsed.success) {
      return sendError(reply, 422, 'validation_error', 'api.errors.validation.invalidSettingsPayload', parsed.error.flatten(), {
        locale
      })
    }

    const { expectedTagBudgetState: expected, ...changes } = parsed.data
    const result = await prisma.$transaction(async tx => {
      const currentSettings = await getAppSettings(tx)
      if (expected) {
        if (!currentSettings.enableTagBudgets || currentSettings.baseCurrency !== expected.baseCurrency ||
            !isDeepStrictEqual(currentSettings.tagBudgets, expected.tagBudgets)) {
          return { conflict: true } as const
        }
        const tags = await tx.tag.findMany({ select: { id: true, name: true } })
        const names = new Map(expected.tags.map(tag => [tag.id, tag.name]))
        if (names.size !== expected.tags.length || tags.length !== names.size ||
            tags.some(tag => names.get(tag.id) !== tag.name)) {
          return { conflict: true } as const
        }
      }
      let patch
      try {
        patch = prepareSettingsPatch(changes, currentSettings, locale)
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'api.errors.validation.invalidSettingsPayload' } as const
      }
      for (const [key, value] of patch.updates) {
        await setSetting(key, value, tx)
      }
      return { settings: await getAppSettings(tx), appriseTouched: patch.appriseTouched } as const
    })

    if ('conflict' in result) {
      return sendError(reply, 409, 'tag_budget_conflict', 'budgets.editorChanged', undefined, { locale })
    }
    if (result.error !== undefined) {
      return sendError(reply, 422, 'validation_error', result.error, undefined, { locale })
    }
    if (result.appriseTouched && result.settings.appriseNotificationsEnabled) {
      try {
        await queueSavedApprise(() => syncSavedApprise(result.settings.appriseConfig, locale))
      } catch {
        // The settings already committed. An idle status forces a fresh sync
        // before delivery. Never log provider details or connection strings.
        request.log.warn('Could not confirm the Apprise sync status after saving settings')
      }
      return sendOk(reply, await getAppSettings())
    }
    return sendOk(reply, result.settings)
  })
}
