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
export function hasSavedRecoveryChannel(saved?: Settings) {
  return Boolean(saved && (
    saved.emailNotificationsEnabled ||
    saved.pushplusNotificationsEnabled ||
    saved.telegramNotificationsEnabled ||
    saved.serverchanNotificationsEnabled ||
    saved.gotifyNotificationsEnabled ||
    saved.barkNotificationsEnabled ||
    saved.notifyxNotificationsEnabled ||
    (saved.appriseNotificationsEnabled && saved.appriseConfig.targets.some(target => target.enabled))
  ))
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
