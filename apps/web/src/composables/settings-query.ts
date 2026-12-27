import { useQuery } from '@tanstack/vue-query'
import { api } from '@/composables/api'
import { useAuthStore } from '@/stores/auth'

export const SETTINGS_QUERY_KEY = ['settings'] as const

export function useSettingsQuery() {
  const auth = useAuthStore()
  return useQuery({
    enabled: () => auth.isAuthenticated,
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: api.getSettings,
    staleTime: 5_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false
  })
}
