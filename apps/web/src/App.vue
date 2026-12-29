<template>
  <n-config-provider :locale="naiveLocale" :date-locale="naiveDateLocale" :theme="naiveTheme">
    <n-message-provider>
      <router-view v-if="!sessionChanged" />
      <main v-else class="session-notice">
        <section role="alert">
          <h1 class="page-title">{{ t('common.errors.sessionChanged') }}</h1>
          <p class="page-subtitle">{{ t('common.errors.sessionReload') }}</p>
        </section>
        <n-button type="primary" @click="reloadPage">{{ t('common.actions.reload') }}</n-button>
      </main>
    </n-message-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watchEffect } from 'vue'
import { NButton, NConfigProvider, NMessageProvider, darkTheme, dateEnUS, dateZhCN, enUS, zhCN } from 'naive-ui'
import { api } from '@/composables/api'
import { useThemePreference } from '@/composables/theme-preference'
import { hydrateAppLocale, t, useAppLocale } from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { watchPageSession } from '@/utils/page-session'

const authStore = useAuthStore()
const sessionChanged = ref(false)
const stopSessionWatch = watchPageSession(
  () => authStore.token,
  () => { sessionChanged.value = true },
  () => authStore.clearSession()
)
onUnmounted(stopSessionWatch)
function reloadPage() {
  window.location.reload()
}

const { resolvedTheme } = useThemePreference()
const { locale } = useAppLocale()
const naiveLocale = computed(() => (locale.value === 'en-US' ? enUS : zhCN))
const naiveDateLocale = computed(() => (locale.value === 'en-US' ? dateEnUS : dateZhCN))
const naiveTheme = computed(() => (resolvedTheme.value === 'dark' ? darkTheme : null))

watchEffect(() => {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = resolvedTheme.value
})

onMounted(() => {
  void hydrateAppLocale(api.getAppLocale)
  if (authStore.isAuthenticated) {
    // Authentication failures are handled by the API interceptor.
    void authStore.refreshCurrentUser().catch(() => {})
  }
})
</script>

<style scoped>
.session-notice {
  max-width: 30rem;
  margin: 0 auto;
  padding: 20vh 1.5rem 2rem;
  text-align: center;
}
</style>
