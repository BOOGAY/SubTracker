import { useQuery, type QueryClient } from '@tanstack/vue-query'
import { computed, ref, watchEffect, type Ref } from 'vue'
import { api } from '@/composables/api'
import { useAuthStore } from '@/stores/auth'
import type { Settings } from '@/types/api'

export const SETTINGS_QUERY_KEY = ['settings'] as const

// A failed refetch keeps stale data in Vue Query. Do not submit that copy as
// a full form. Stay blocked when a manual retry resets the failure counter.
export function useEditableSettings<T>(query: {
  data: Ref<T | undefined>
  isFetching: Ref<boolean>
  isPaused: Ref<boolean>
  isError: Ref<boolean>
  failureCount: Ref<number>
}) {
  const blocked = ref(false)
  watchEffect(() => {
    if (query.isPaused.value || query.isError.value || query.failureCount.value) blocked.value = true
    else if (!query.isFetching.value) blocked.value = false
  })
  return computed(() => blocked.value ? undefined : query.data.value)
}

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
