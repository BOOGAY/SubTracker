import { useQuery, type QueryClient } from '@tanstack/vue-query'
import { api } from '@/composables/api'
import { useAuthStore } from '@/stores/auth'
import type { Settings } from '@/types/api'

export const SETTINGS_QUERY_KEY = ['settings'] as const

export function useSettingsQuery() {
  const auth = useAuthStore()
  return useQuery({
    enabled: () => auth.isAuthenticated,
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: ({ signal }) => api.getSettings(signal),
    staleTime: 5_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false
  })
}

export async function cacheSavedSettings(client: QueryClient, settings: Settings) {
  await client.cancelQueries({ queryKey: SETTINGS_QUERY_KEY })
  client.setQueryData(SETTINGS_QUERY_KEY, settings)
}
