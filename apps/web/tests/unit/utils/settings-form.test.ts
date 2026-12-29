import { describe, expect, it } from 'vitest'
import { DEFAULT_RESEND_API_URL, createEmptyNotificationTemplateConfig } from '@subtracker/shared'
import {
  basicSettingsPatch, captureSubmittedFields, cloneSettingsForForm, mergeSavedFields, mergeSettingsForForm,
  reloadConflictingConnection, savedRecoveryChannels
} from '@/utils/settings-form'
import type { Settings } from '@/types/api'

function settingsFixture(): Settings {
  return {
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai',
    defaultNotifyDays: 3,
    defaultAdvanceReminderRules: '3&09:30;0&09:30;',
    rememberSessionDays: 7,
    forgotPasswordEnabled: false,
    notifyOnDueDay: true,
    mergeMultiSubscriptionNotifications: true,
    monthlyBudgetBase: 100,
    yearlyBudgetBase: 1000,
    enableTagBudgets: true,
    overdueReminderDays: [1, 2, 3],
    defaultOverdueReminderRules: '1&09:30;2&09:30;',
    tagBudgets: { video: 50 },
    emailNotificationsEnabled: true,
    emailProvider: 'smtp',
    pushplusNotificationsEnabled: true,
    telegramNotificationsEnabled: true,
    serverchanNotificationsEnabled: true,
    gotifyNotificationsEnabled: true,
    barkNotificationsEnabled: true,
    notifyxNotificationsEnabled: true,
    appriseNotificationsEnabled: true,
    smtpConfig: {
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      username: 'user',
      password: 'secret',
      from: 'from@example.com',
      to: 'to@example.com'
    },
    resendConfig: {
      apiBaseUrl: DEFAULT_RESEND_API_URL,
      apiKey: 're_key',
      from: 'resend@example.com',
      to: 'resend-to@example.com'
    },
    pushplusConfig: {
      token: 'token',
      topic: 'topic'
    },
    telegramConfig: {
      botToken: 'bot',
      chatId: 'chat'
    },
    serverchanConfig: {
      sendkey: 'sctp123t'
    },
    gotifyConfig: {
      url: 'https://gotify.example.com',
      token: 'gotify-token',
      ignoreSsl: true
    },
    barkConfig: {
      serverUrl: 'https://api.day.app',
      deviceKey: 'device-key',
      isArchive: true
    },
    notifyxConfig: {
      apiKey: 'notifyx-key',
      team: 'team-id'
    },
    appriseConfig: {
      apiBaseUrl: 'https://apprise.example.com',
      key: 'subtracker',
      ignoreSsl: true,
      targets: [
        {
          id: 'target-1',
          name: 'Primary',
          url: 'mailto://demo:test@example.com',
          enabled: true
        }
      ],
      lastSyncStatus: 'synced',
      lastSyncAt: '2026-05-28T09:00:00.000Z',
      lastSyncError: null
    },
    notificationTemplateConfig: {
      ...createEmptyNotificationTemplateConfig(),
      markdown: {
        ...createEmptyNotificationTemplateConfig().markdown,
        singleReminder: {
          titleTemplate: '## {{title}}',
          bodyTemplate: '- **名称**：{{subscription.name}}'
        }
      }
    },
    aiConfig: {
      enabled: true,
      dashboardSummaryEnabled: true,
      providerPreset: 'custom',
      providerName: 'OpenAI',
      baseUrl: 'https://example.com',
      apiKey: 'key',
      model: 'gpt',
      timeoutMs: 30000,
      promptTemplate: 'prompt',
      dashboardSummaryPromptTemplate: 'summary prompt',
      capabilities: {
        vision: true,
        structuredOutput: true
      }
    }
  }
}

describe('saved recovery settings', () => {
  const direct = [
    'emailNotificationsEnabled', 'pushplusNotificationsEnabled', 'telegramNotificationsEnabled',
    'serverchanNotificationsEnabled', 'gotifyNotificationsEnabled', 'barkNotificationsEnabled',
    'notifyxNotificationsEnabled'
  ] as const

  function noChannels() {
    const settings = settingsFixture()
    for (const key of direct) settings[key] = false
    settings.appriseNotificationsEnabled = false
    return settings
  }

  it.each(direct)('requires a persisted %s rather than the draft switch', key => {
    const saved = noChannels()
    const draft = cloneSettingsForForm(saved)
    draft[key] = true
    expect(savedRecoveryChannels(saved)).toEqual([])
    saved[key] = true
    draft[key] = false
    expect(savedRecoveryChannels(saved)).toEqual([key.replace('NotificationsEnabled', '')])
  })

  it('requires an active Apprise target and the saved channel', () => {
    const saved = noChannels()
    expect(savedRecoveryChannels()).toEqual([])
    expect(savedRecoveryChannels(saved)).toEqual([])
    saved.appriseNotificationsEnabled = true
    saved.appriseConfig.targets[0].enabled = false
    expect(savedRecoveryChannels(saved)).toEqual([])
    saved.appriseConfig.targets[0].enabled = true
    expect(savedRecoveryChannels(saved)).toEqual(['apprise'])
  })

  it('only submits fields owned by the basic settings form', () => {
    const draft = cloneSettingsForForm(settingsFixture())
    draft.baseCurrency = 'usd'
    draft.monthlyBudgetBase = 0
    draft.forgotPasswordEnabled = true
    const patch = basicSettingsPatch(draft)
    expect(patch).toEqual({
      baseCurrency: 'USD', timezone: 'Asia/Shanghai', defaultAdvanceReminderRules: draft.defaultAdvanceReminderRules,
      defaultOverdueReminderRules: draft.defaultOverdueReminderRules, rememberSessionDays: 7,
      mergeMultiSubscriptionNotifications: true, monthlyBudgetBase: 0, yearlyBudgetBase: 1000, enableTagBudgets: true
    })
    expect(patch).not.toHaveProperty('forgotPasswordEnabled')
    expect(patch).not.toHaveProperty('tagBudgets')
  })
})

describe('editing alongside settings updates', () => {
  it('applies fresh untouched fields without losing unrelated drafts or resetting an open editor', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    const targets = form.appriseConfig.targets
    const templates = form.notificationTemplateConfig
    form.pushplusConfig.topic = 'draft'
    form.aiConfig.model = 'draft model'
    form.monthlyBudgetBase = 200
    const submitted = captureSubmittedFields(form, basicSettingsPatch(form))
    const incoming = settingsFixture()
    incoming.monthlyBudgetBase = 200
    incoming.forgotPasswordEnabled = true
    incoming.telegramNotificationsEnabled = false
    mergeSavedFields(form, cloneSettingsForForm(incoming), before, submitted)
    expect(form.pushplusConfig.topic).toBe('draft')
    expect(form.aiConfig.model).toBe('draft model')
    expect(form.appriseConfig.targets).toBe(targets)
    expect(form.notificationTemplateConfig).toBe(templates)
    expect(form.forgotPasswordEnabled).toBe(true)
    expect(form.telegramNotificationsEnabled).toBe(false)
    expect(form.monthlyBudgetBase).toBe(200)
  })

  it('takes normalization unless the submitted value was edited again, including a revert', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    form.baseCurrency = 'usd'
    form.monthlyBudgetBase = 200
    form.aiConfig.model = 'submitted'
    const submitted = captureSubmittedFields(form, { ...basicSettingsPatch(form), aiConfig: form.aiConfig })
    form.aiConfig.model = 'new draft'
    form.monthlyBudgetBase = before.monthlyBudgetBase
    const incoming = settingsFixture()
    incoming.baseCurrency = 'USD'
    incoming.monthlyBudgetBase = 200
    incoming.aiConfig.model = 'submitted'
    mergeSavedFields(form, cloneSettingsForForm(incoming), before, submitted)
    expect(form.baseCurrency).toBe('USD')
    expect(form.monthlyBudgetBase).toBe(100)
    expect(form.aiConfig.model).toBe('new draft')
    expect(submitted.aiConfig?.model).toBe('submitted')
    mergeSavedFields(form, cloneSettingsForForm(incoming), incoming)
    expect(form.monthlyBudgetBase).toBe(100)
    expect(form.aiConfig.model).toBe('new draft')
  })

  it('accepts the entire next snapshot on restore and never aliases cached objects', () => {
    const form = cloneSettingsForForm(settingsFixture())
    form.monthlyBudgetBase = 0
    form.aiConfig.model = 'discard'
    const next = settingsFixture()
    mergeSavedFields(form, cloneSettingsForForm(next))
    expect(form).toEqual(next)
    form.aiConfig.model = 'another edit'
    expect(next.aiConfig.model).toBe('gpt')
  })

  it('does not overwrite a refreshed token or freeze sync metadata behind another field', () => {
    const previous = settingsFixture()
    const form = cloneSettingsForForm(previous)
    form.pushplusConfig.topic = 'draft'
    form.appriseConfig.apiBaseUrl = 'https://example.invalid/draft'
    const next = settingsFixture()
    next.pushplusConfig.token = 'new token'
    next.appriseConfig.lastSyncStatus = 'failed'
    next.appriseConfig.lastSyncError = 'unavailable'
    mergeSavedFields(form, cloneSettingsForForm(next), previous)
    expect(form.pushplusConfig).toMatchObject({ topic: 'draft', token: 'new token' })
    expect(form.appriseConfig).toMatchObject({
      apiBaseUrl: 'https://example.invalid/draft', lastSyncStatus: 'failed', lastSyncError: 'unavailable'
    })
    expect(previous.pushplusConfig.token).toBe('token')
  })

  it('keeps a connection together when another editor changes credentials', () => {
    const previous = settingsFixture()
    const form = cloneSettingsForForm(previous)
    form.gotifyConfig.url = 'https://example.invalid/local'
    form.smtpConfig.password = 'local'
    form.barkConfig.deviceKey = 'edited'
    form.aiConfig.timeoutMs = 45000
    const next = settingsFixture()
    next.gotifyConfig.token = 'refreshed'
    next.smtpConfig.host = 'changed.example.invalid'
    next.aiConfig.apiKey = 'updated'
    expect(mergeSettingsForForm(form, next, previous)).toBe(true)
    expect(form.gotifyConfig).toEqual(next.gotifyConfig)
    expect(form.smtpConfig).toEqual(next.smtpConfig)
    expect(form.barkConfig.deviceKey).toBe('edited')
    expect(form.aiConfig.timeoutMs).toBe(45000)
    expect(form.aiConfig.apiKey).toBe('updated')
    expect(mergeSettingsForForm(form, next, next)).toBe(false)
  })

  it('uses the model and capabilities that belong to the refreshed provider', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    form.aiConfig.model = 'draft model'
    form.aiConfig.capabilities.vision = false
    const next = settingsFixture()
    next.aiConfig.baseUrl = 'https://example.invalid/provider'
    next.aiConfig.model = 'provider model'
    expect(mergeSettingsForForm(form, next, before)).toBe(true)
    expect(form.aiConfig).toEqual(next.aiConfig)
  })

  it('does not keep a different sender address after an account switch', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    form.smtpConfig.from = 'local@example.invalid'
    form.resendConfig.from = 'local@example.invalid'
    const next = settingsFixture()
    next.smtpConfig.username = 'new account'
    next.resendConfig.apiKey = 'updated key'
    expect(mergeSettingsForForm(form, next, before)).toBe(true)
    expect(form.smtpConfig.from).toBe(next.smtpConfig.from)
    expect(form.resendConfig.from).toBe(next.resendConfig.from)
  })

  it('keeps later credential edits when only submitted whitespace was normalized', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    const { appriseConfig, gotifyConfig, barkConfig } = form
    appriseConfig.apiBaseUrl += ' '
    appriseConfig.targets[0].name += ' '
    gotifyConfig.url += ' '
    barkConfig.serverUrl += ' '
    const submitted = captureSubmittedFields(form, { appriseConfig, gotifyConfig, barkConfig })
    appriseConfig.key = 'new key'
    gotifyConfig.token = 'new token'
    barkConfig.deviceKey = 'new device'
    expect(mergeSettingsForForm(form, settingsFixture(), before, submitted)).toBe(false)
    expect(form.appriseConfig).toEqual({ ...before.appriseConfig, key: 'new key' })
    expect(form.gotifyConfig).toEqual({ ...before.gotifyConfig, token: 'new token' })
    expect(form.barkConfig).toEqual({ ...before.barkConfig, deviceKey: 'new device' })
  })

  it('reloads a different server as a unit even if the user just trimmed the submitted value', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    const { appriseConfig, gotifyConfig, barkConfig } = form
    appriseConfig.key += ' '
    gotifyConfig.url += ' '
    barkConfig.serverUrl += ' '
    const submitted = captureSubmittedFields(form, { appriseConfig, gotifyConfig, barkConfig })
    appriseConfig.key = appriseConfig.key.trim()
    gotifyConfig.url = gotifyConfig.url.trim()
    barkConfig.serverUrl = barkConfig.serverUrl.trim()
    const server = settingsFixture()
    server.appriseConfig.apiBaseUrl = 'https://second.example.invalid'
    server.appriseConfig.key = 'second key'
    server.gotifyConfig.url = 'https://second.example.invalid'
    server.gotifyConfig.token = 'second token'
    server.barkConfig.serverUrl = 'https://second.example.invalid'
    server.barkConfig.deviceKey = 'second device'
    const changed = mergeSettingsForForm(form, server, before, submitted)
    expect(form.appriseConfig).toEqual(server.appriseConfig)
    expect(form.gotifyConfig).toEqual(server.gotifyConfig)
    expect(form.barkConfig).toEqual(server.barkConfig)
    expect(changed).toBe(true)
  })

  it('does not send a new local target to another Apprise server returned by a slow save', () => {
    const before = settingsFixture()
    const form = cloneSettingsForForm(before)
    const submitted = captureSubmittedFields(form, { appriseConfig: form.appriseConfig })
    form.appriseConfig.targets[0].url = 'https://example.invalid/local-draft'
    const server = settingsFixture()
    server.appriseConfig.apiBaseUrl = 'https://example.invalid/second'
    server.appriseConfig.key = 'other key'
    expect(mergeSettingsForForm(form, server, before, submitted)).toBe(true)
    expect(form.appriseConfig).toEqual(server.appriseConfig)
    expect(form.appriseConfig.targets).not.toBe(server.appriseConfig.targets)
  })

  it('does not combine a webhook URL draft with newly received headers', () => {
    const before = { url: 'a', headers: 'old' }
    const form = { ...before, url: 'b' }
    const after = { ...before, headers: 'new' }
    expect(reloadConflictingConnection(form, after, before, ['url', 'headers'])).toBe(true)
    expect(form).toEqual(after)
  })

  it('publishes the last template response when both saves began from the same parent value', () => {
    const previous = settingsFixture()
    const form = cloneSettingsForForm(previous)
    const first = settingsFixture()
    const next = settingsFixture()
    first.notificationTemplateConfig.markdown.singleReminder.titleTemplate = 'first'
    next.notificationTemplateConfig.markdown.singleReminder.titleTemplate = 'second'
    const submitted = captureSubmittedFields(form, { notificationTemplateConfig: first.notificationTemplateConfig })
    mergeSettingsForForm(form, first, previous, submitted)
    mergeSettingsForForm(form, next, first, submitted)
    expect(form.notificationTemplateConfig).toEqual(next.notificationTemplateConfig)
  })

  it('preserves a webhook draft while accepting normalized headers', () => {
    const previous = { url: '', headers: 'default', enabled: false }
    const form = { url: 'a', headers: '', enabled: true }
    const submitted = captureSubmittedFields(form, form)
    form.url = 'b'
    mergeSavedFields(form, { ...previous, url: 'a', enabled: true }, previous, submitted)
    expect(form).toEqual({ url: 'b', headers: 'default', enabled: true })
  })
})

describe('cloneSettingsForForm', () => {
  it('deep clones nested settings objects used by SettingsPage forms', () => {
    const original = settingsFixture()
    const cloned = cloneSettingsForForm(original)

    expect(cloned).toEqual(original)
    expect(cloned).not.toBe(original)
    expect(cloned.smtpConfig).not.toBe(original.smtpConfig)
    expect(cloned.resendConfig).not.toBe(original.resendConfig)
    expect(cloned.pushplusConfig).not.toBe(original.pushplusConfig)
    expect(cloned.telegramConfig).not.toBe(original.telegramConfig)
    expect(cloned.serverchanConfig).not.toBe(original.serverchanConfig)
    expect(cloned.gotifyConfig).not.toBe(original.gotifyConfig)
    expect(cloned.barkConfig).not.toBe(original.barkConfig)
    expect(cloned.notifyxConfig).not.toBe(original.notifyxConfig)
    expect(cloned.appriseConfig).not.toBe(original.appriseConfig)
    expect(cloned.appriseConfig.targets).not.toBe(original.appriseConfig.targets)
    expect(cloned.appriseConfig.targets[0]).not.toBe(original.appriseConfig.targets[0])
    expect(cloned.notificationTemplateConfig).not.toBe(original.notificationTemplateConfig)
    expect(cloned.notificationTemplateConfig.markdown).not.toBe(original.notificationTemplateConfig.markdown)
    expect(cloned.notificationTemplateConfig.markdown.singleReminder).not.toBe(original.notificationTemplateConfig.markdown.singleReminder)
    expect(cloned.aiConfig).not.toBe(original.aiConfig)
    expect(cloned.aiConfig.capabilities).not.toBe(original.aiConfig.capabilities)
    expect(cloned.tagBudgets).not.toBe(original.tagBudgets)
    expect(cloned.overdueReminderDays).not.toBe(original.overdueReminderDays)
  })
})
