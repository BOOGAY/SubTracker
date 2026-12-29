import { AppriseConfigSchema, BarkConfigSchema, GotifyConfigSchema } from '@subtracker/shared'
import type { Settings } from '@/types/api'
import { normalizeAppTimezone } from '@/utils/timezone'

export interface SettingsPageForm {
  baseCurrency: Settings['baseCurrency']
  timezone: Settings['timezone']
  defaultNotifyDays: Settings['defaultNotifyDays']
  defaultAdvanceReminderRules: Settings['defaultAdvanceReminderRules']
  rememberSessionDays: Settings['rememberSessionDays']
  forgotPasswordEnabled: Settings['forgotPasswordEnabled']
  notifyOnDueDay: Settings['notifyOnDueDay']
  mergeMultiSubscriptionNotifications: Settings['mergeMultiSubscriptionNotifications']
  monthlyBudgetBase?: Settings['monthlyBudgetBase']
  yearlyBudgetBase?: Settings['yearlyBudgetBase']
  enableTagBudgets: Settings['enableTagBudgets']
  overdueReminderDays: Settings['overdueReminderDays']
  defaultOverdueReminderRules: Settings['defaultOverdueReminderRules']
  tagBudgets: Settings['tagBudgets']
  emailNotificationsEnabled: Settings['emailNotificationsEnabled']
  emailProvider: Settings['emailProvider']
  pushplusNotificationsEnabled: Settings['pushplusNotificationsEnabled']
  telegramNotificationsEnabled: Settings['telegramNotificationsEnabled']
  serverchanNotificationsEnabled: Settings['serverchanNotificationsEnabled']
  gotifyNotificationsEnabled: Settings['gotifyNotificationsEnabled']
  barkNotificationsEnabled: Settings['barkNotificationsEnabled']
  notifyxNotificationsEnabled: Settings['notifyxNotificationsEnabled']
  appriseNotificationsEnabled: Settings['appriseNotificationsEnabled']
  smtpConfig: Settings['smtpConfig']
  resendConfig: Settings['resendConfig']
  pushplusConfig: Settings['pushplusConfig']
  telegramConfig: Settings['telegramConfig']
  serverchanConfig: Settings['serverchanConfig']
  gotifyConfig: Settings['gotifyConfig']
  barkConfig: Settings['barkConfig']
  notifyxConfig: Settings['notifyxConfig']
  appriseConfig: Settings['appriseConfig']
  notificationTemplateConfig: Settings['notificationTemplateConfig']
  aiConfig: Settings['aiConfig']
}

// The recovery switch is saved separately. Channel drafts only become
// available to password recovery once their own save succeeds.
const directChannels = ['email', 'pushplus', 'telegram', 'serverchan', 'gotify', 'bark', 'notifyx', 'apprise'] as const

export function savedRecoveryChannels(saved?: Settings) {
  if (!saved) return []
  return directChannels.filter(channel => saved[`${channel}NotificationsEnabled`] &&
    (channel !== 'apprise' || saved.appriseConfig.targets.some(target => target.enabled)))
}

export function basicSettingsPatch(form: SettingsPageForm) {
  return {
    baseCurrency: form.baseCurrency.toUpperCase(),
    timezone: normalizeAppTimezone(form.timezone),
    defaultAdvanceReminderRules: form.defaultAdvanceReminderRules,
    rememberSessionDays: form.rememberSessionDays,
    mergeMultiSubscriptionNotifications: form.mergeMultiSubscriptionNotifications,
    monthlyBudgetBase: form.monthlyBudgetBase,
    yearlyBudgetBase: form.yearlyBudgetBase,
    enableTagBudgets: form.enableTagBudgets,
    defaultOverdueReminderRules: form.defaultOverdueReminderRules
  } satisfies Partial<Settings>
}

// These forms contain plain JSON settings. The submitted snapshot records
// only fields that this save owns, before any server-side normalization.
export function captureSubmittedFields<T extends object>(form: T, patch: Partial<T>) {
  const submitted: Partial<T> = {}
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = form[key]
    submitted[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
  }
  return submitted
}

function sameField(value: unknown, baseline: unknown) {
  return Object.is(value, baseline) || (
    value !== null && typeof value === 'object' && JSON.stringify(value) === JSON.stringify(baseline)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Take server updates for untouched fields. A response may normalize a
// submitted field only if the user hasn't edited it again in the meantime.
export function mergeSavedFields<T extends object>(form: T, incoming: T, previous?: T, submitted?: Partial<T>) {
  for (const key of Object.keys(incoming) as (keyof T)[]) {
    const source = submitted && Object.prototype.hasOwnProperty.call(submitted, key) ? submitted : previous
    const current = form[key]
    const next = incoming[key]
    if (sameField(current, next)) continue
    const baseline = source?.[key]
    if (!source || sameField(current, baseline)) {
      form[key] = next
    } else if (isRecord(current) && isRecord(next) && isRecord(baseline)) {
      // A draft topic must not pin an old token or the last sync result.
      // Arrays are edited as a unit; indices are not stable identifiers.
      mergeSavedFields(current, next, baseline)
    }
  }
}

function sameConnection<T extends object>(a: T, b: T, keys: readonly (keyof T)[]) {
  return keys.every(key => sameField(a[key], b[key]))
}

// An address and the credentials sent to it must come from one edit.
// On a divergent background update use the saved connection as a unit.
export function reloadConflictingConnection<T extends object>(
  form: T, incoming: T, previous: T | undefined, keys: readonly (keyof T)[]
) {
  if (!previous) return false
  if (sameConnection(form, previous, keys) || sameConnection(incoming, previous, keys) ||
      sameConnection(form, incoming, keys)) return false
  for (const key of keys) form[key] = incoming[key]
  return true
}

export function mergeSettingsForForm(
  form: SettingsPageForm, saved: Settings, previous?: Settings, submitted?: Partial<SettingsPageForm>
) {
  const next = cloneSettingsForForm(saved)
  // Ignore normalization only if the entire returned connection matches
  // what the API parsed. For a different connection, both conflict checks
  // and field merging must use the same unmodified submission.
  const parsed: Partial<SettingsPageForm> = { ...submitted }
  if (submitted?.gotifyConfig) parsed.gotifyConfig = GotifyConfigSchema.safeParse(submitted.gotifyConfig).data ?? submitted.gotifyConfig
  if (submitted?.barkConfig) parsed.barkConfig = BarkConfigSchema.safeParse(submitted.barkConfig).data ?? submitted.barkConfig
  if (submitted?.appriseConfig) parsed.appriseConfig = AppriseConfigSchema.safeParse(submitted.appriseConfig).data ?? submitted.appriseConfig
  type Connection = 'smtpConfig' | 'resendConfig' | 'gotifyConfig' | 'barkConfig' |
    'telegramConfig' | 'appriseConfig' | 'aiConfig'
  const conflict = <K extends Connection>(key: K, keys: (keyof SettingsPageForm[K])[]) => {
    const expected = parsed[key]
    if (expected && sameConnection<SettingsPageForm[K]>(next[key], expected, keys)) return false
    return reloadConflictingConnection(form[key], next[key], submitted?.[key] ?? previous?.[key], keys)
  }
  const updated = [
    conflict('smtpConfig', ['host', 'port', 'secure', 'username', 'password', 'from']),
    conflict('resendConfig', ['apiBaseUrl', 'apiKey', 'from']),
    conflict('gotifyConfig', ['url', 'token', 'ignoreSsl']),
    conflict('barkConfig', ['serverUrl', 'deviceKey']),
    conflict('telegramConfig', ['botToken', 'chatId']),
    conflict('appriseConfig', ['apiBaseUrl', 'key', 'ignoreSsl', 'targets']),
    conflict('aiConfig', ['baseUrl', 'apiKey', 'providerPreset', 'providerName', 'model', 'capabilities'])
  ]
  // The template draft lives in the modal. The parent always holds the
  // latest saved value, including the second of two queued submissions.
  mergeSavedFields(form, next, previous, { ...submitted, notificationTemplateConfig: form.notificationTemplateConfig })
  return updated.some(Boolean)
}

export function cloneSettingsForForm(settings: Settings): SettingsPageForm {
  return {
    ...settings,
    overdueReminderDays: [...settings.overdueReminderDays],
    tagBudgets: { ...settings.tagBudgets },
    smtpConfig: { ...settings.smtpConfig },
    resendConfig: { ...settings.resendConfig },
    pushplusConfig: { ...settings.pushplusConfig },
    telegramConfig: { ...settings.telegramConfig },
    serverchanConfig: { ...settings.serverchanConfig },
    gotifyConfig: { ...settings.gotifyConfig },
    barkConfig: { ...settings.barkConfig },
    notifyxConfig: { ...settings.notifyxConfig },
    appriseConfig: {
      ...settings.appriseConfig,
      targets: settings.appriseConfig.targets.map((target) => ({
        ...target
      }))
    },
    notificationTemplateConfig: {
      text: {
        singleReminder: { ...settings.notificationTemplateConfig.text.singleReminder },
        mergedReminder: { ...settings.notificationTemplateConfig.text.mergedReminder },
        testNotification: { ...settings.notificationTemplateConfig.text.testNotification },
        forgotPassword: { ...settings.notificationTemplateConfig.text.forgotPassword }
      },
      markdown: {
        singleReminder: { ...settings.notificationTemplateConfig.markdown.singleReminder },
        mergedReminder: { ...settings.notificationTemplateConfig.markdown.mergedReminder },
        testNotification: { ...settings.notificationTemplateConfig.markdown.testNotification },
        forgotPassword: { ...settings.notificationTemplateConfig.markdown.forgotPassword }
      },
      html: {
        singleReminder: { ...settings.notificationTemplateConfig.html.singleReminder },
        mergedReminder: { ...settings.notificationTemplateConfig.html.mergedReminder },
        testNotification: { ...settings.notificationTemplateConfig.html.testNotification },
        forgotPassword: { ...settings.notificationTemplateConfig.html.forgotPassword }
      }
    },
    aiConfig: {
      ...settings.aiConfig,
      capabilities: {
        ...settings.aiConfig.capabilities
      }
    }
  }
}
