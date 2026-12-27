<template>
  <n-config-provider :locale="naiveLocale" :date-locale="naiveDateLocale" :theme="naiveTheme">
    <n-message-provider>
      <router-view />
    </n-message-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import { computed, onMounted, watchEffect } from 'vue'
import { NConfigProvider, NMessageProvider, darkTheme, dateEnUS, dateZhCN, enUS, zhCN } from 'naive-ui'
import { api } from '@/composables/api'
import { useThemePreference } from '@/composables/theme-preference'
import { hydrateAppLocale, useAppLocale } from '@/locales'
import { useAuthStore } from '@/stores/auth'

const authStore = useAuthStore()
const { resolvedTheme } = useThemePreference()
const { locale } = useAppLocale()
const naiveLocale = computed(() => (locale.value === 'en-US' ? enUS : zhCN))
const naiveDateLocale = computed(() => (locale.value === 'en-US' ? dateEnUS : dateZhCN))
const naiveTheme = computed(() => (resolvedTheme.value === 'dark' ? darkTheme : null))

watchEffect(() => {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = resolvedTheme.value
})

onMounted(async () => {
  await Promise.allSettled([
    (async () => {
      try {
        const { locale: resolvedLocale } = await api.getAppLocale()
        if (resolvedLocale !== locale.value) {
          hydrateAppLocale(resolvedLocale)
        }
      } catch {
        // Ignore bootstrap locale sync failure and keep cached/browser locale.
      }
    })(),
    (async () => {
      if (!authStore.isAuthenticated) {
        return
      }

      try {
        await authStore.refreshCurrentUser()
      } catch {
        // handled by axios interceptor
      }
    })()
  ])
})
</script>
