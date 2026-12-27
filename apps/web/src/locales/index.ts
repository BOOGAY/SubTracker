import { computed, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { readPreference, writePreference } from '@/utils/browser-storage'
import {
  DEFAULT_APP_LOCALE,
  LOCALE_PREFERENCE_STORAGE_KEY,
  getDefaultAiDashboardSummaryPrompt,
  getDefaultAiSubscriptionPrompt,
  normalizeAppLocale,
  sharedMessages,
  type AppLocale
} from '@subtracker/shared'

const messages = sharedMessages

function readStoredLocalePreference(): AppLocale {
  if (typeof window === 'undefined') return DEFAULT_APP_LOCALE

  const stored = readPreference(LOCALE_PREFERENCE_STORAGE_KEY)
  if (stored) {
    return normalizeAppLocale(stored, DEFAULT_APP_LOCALE)
  }

  return normalizeAppLocale(window.navigator?.language, DEFAULT_APP_LOCALE)
}

const localeRef = ref<AppLocale>(readStoredLocalePreference())

export const i18n = createI18n({
  legacy: false,
  locale: localeRef.value,
  fallbackLocale: DEFAULT_APP_LOCALE,
  messages
})

let localeRevision = 0

export function setAppLocale(locale: AppLocale) {
  const normalized = normalizeAppLocale(locale, DEFAULT_APP_LOCALE)
  localeRevision++
  localeRef.value = normalized
  i18n.global.locale.value = normalized
  writePreference(LOCALE_PREFERENCE_STORAGE_KEY, normalized)
}

export async function hydrateAppLocale(load: () => Promise<{ locale: AppLocale }>) {
  const revision = ++localeRevision
  try {
    const { locale } = await load()
    if (revision === localeRevision) setAppLocale(locale)
  } catch {
    // The cached or browser locale remains usable while the server is unavailable.
  }
}

export function useAppLocale() {
  return {
    locale: computed(() => localeRef.value),
    setLocale: setAppLocale
  }
}

export function getAppLocale() {
  return localeRef.value
}

export function t(key: string, params?: Record<string, unknown>) {
  // Ensure callers that use this shared wrapper inside template/computed/render
  // establish a reactive dependency on the current locale.
  localeRef.value
  return params ? i18n.global.t(key, params) : i18n.global.t(key)
}

export function getDefaultAiPromptByLocale() {
  return getDefaultAiSubscriptionPrompt(localeRef.value)
}

export function getDefaultAiSummaryPromptByLocale() {
  return getDefaultAiDashboardSummaryPrompt(localeRef.value)
}
