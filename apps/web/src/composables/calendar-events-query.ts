import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { api } from '@/composables/api'

type CalendarRange = {
  start?: string
  end?: string
}

type CalendarSettings = { timezone: string; baseCurrency: string }

export function useCalendarEventsQuery(
  params: MaybeRefOrGetter<CalendarRange>,
  settings: MaybeRefOrGetter<CalendarSettings | undefined>
) {
  const normalizedParams = computed(() => toValue(params))

  return useQuery({
    enabled: () => Boolean(toValue(settings)),
    queryKey: computed(() => {
      const config = toValue(settings)
      return ['calendar-events', normalizedParams.value, config?.timezone, config?.baseCurrency]
    }),
    queryFn: () => api.getCalendarEvents(normalizedParams.value),
    staleTime: 5_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false
  })
}
