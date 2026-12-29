import type { QueryClient } from '@tanstack/vue-query'
import { computed, ref } from 'vue'
import { SETTINGS_QUERY_KEY } from './settings-query'
import { NOTIFICATION_WEBHOOK_QUERY_KEY } from './notification-webhook-query'
import { EXCHANGE_RATE_SNAPSHOT_QUERY_KEY } from './exchange-rate-query'
import { DASHBOARD_AI_SUMMARY_QUERY_KEY } from './dashboard-ai-summary-query'

// The query cache outlives a route. Keep the restore gate until a prior
// writer has finished publishing its response, even if its page unmounted.
const activeWrites = ref(0)
export const hasPendingSettingsWrite = computed(() => activeWrites.value > 0)

export function beginSettingsWrite() {
  activeWrites.value++
  return () => { activeWrites.value-- }
}

// Removing an observed query detaches the form from its cache. Reset instead:
// active forms immediately lose the obsolete data and reread the database.
export function resetBackupQueries(client: QueryClient, restoredSettings: boolean) {
  const keys = [
    ['subscriptions'], ['tags'], ['statistics-overview'], ['statistics-budgets'],
    ['calendar-events'], DASHBOARD_AI_SUMMARY_QUERY_KEY
  ] as const
  const changed = restoredSettings
    ? [...keys, SETTINGS_QUERY_KEY, EXCHANGE_RATE_SNAPSHOT_QUERY_KEY, NOTIFICATION_WEBHOOK_QUERY_KEY]
    : keys
  return Promise.all(changed.map(queryKey => client.resetQueries({ queryKey })))
}
