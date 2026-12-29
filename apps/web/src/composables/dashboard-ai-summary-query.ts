import { computed, onScopeDispose, ref, watch, type Ref, type MaybeRefOrGetter, toValue } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { api } from '@/composables/api'
import { t, useAppLocale } from '@/locales'
import { useLocalizedMessage } from '@/utils/localized-message'

export const DASHBOARD_AI_SUMMARY_QUERY_KEY = ['dashboard-ai-summary'] as const

export function useDashboardAiSummaryQuery(enabled: MaybeRefOrGetter<boolean> = true) {
  const { locale } = useAppLocale()

  return useQuery({
    queryKey: computed(() => [...DASHBOARD_AI_SUMMARY_QUERY_KEY, locale.value] as const),
    queryFn: api.getDashboardAiSummary,
    enabled: computed(() => toValue(enabled)),
    // A request started by another tab will not invalidate this QueryClient.
    refetchInterval: query => query.state.status === 'success' && query.state.data?.status === 'generating' ? 2500 : false,
    staleTime: 0,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false
  })
}

// Each explicit request starts a new cycle. A conflict permits one follow-up,
// and only after the refreshed snapshot is eligible and still needs work.
export function useDashboardSummary(visible: Ref<boolean>, overviewFetching: Ref<boolean>) {
  const { locale } = useAppLocale()
  const client = useQueryClient()
  const message = useLocalizedMessage()
  const dashboardAiSummaryQuery = useDashboardAiSummaryQuery(visible)
  const dashboardAiSummary = computed(() => dashboardAiSummaryQuery.data.value)
  const generatingSummary = ref(false)
  const canGenerate = computed(() => Boolean(visible.value && !generatingSummary.value &&
    !overviewFetching.value && !dashboardAiSummaryQuery.isFetching.value &&
    !dashboardAiSummaryQuery.isPaused.value && !dashboardAiSummaryQuery.isError.value &&
    dashboardAiSummary.value?.canGenerate && dashboardAiSummary.value.status !== 'generating'))

  type Attempt = 'initial' | 'retry'
  let next: Attempt | 'warn' | null = 'initial'
  let generation = 0
  onScopeDispose(() => { generation++ })

  async function generate(attempt: Attempt) {
    if (!canGenerate.value) return
    const request = generation
    next = null
    generatingSummary.value = true
    try {
      const result = await api.generateDashboardAiSummary()
      await client.invalidateQueries({ queryKey: DASHBOARD_AI_SUMMARY_QUERY_KEY })
      if (request !== generation || !visible.value) return
      if (result.status === 'generating' || result.status === 'idle') {
        next = attempt === 'initial' ? 'retry' : 'warn'
      } else if (result.status === 'success') {
        message.success(t('statistics.ai.updated'))
      } else {
        message.error(result.errorMessage || t('statistics.ai.failed'))
      }
    } catch (error) {
      if (request === generation && visible.value) {
        message.error(error instanceof Error ? error.message : t('statistics.ai.failed'))
      }
    } finally {
      generatingSummary.value = false
    }
  }

  watch(locale, () => {
    generation++
    next = 'initial'
  }, { flush: 'sync' })
  watch([canGenerate, dashboardAiSummary, locale], ([allowed, summary]) => {
    if (!allowed || !next) return
    if (next !== 'initial' && summary?.status === 'failed') {
      next = null
      return
    }
    if (!summary?.needsGeneration) {
      // Another tab finished. A later source change is a new request.
      if (summary?.status === 'success') next = 'initial'
      return
    }
    if (next === 'warn') {
      next = null
      message.warning(t('statistics.ai.interrupted'))
      return
    }
    void generate(next)
  }, { immediate: true })

  return {
    dashboardAiSummaryQuery, dashboardAiSummary, generatingSummary, canGenerate,
    regenerateSummary: () => generate('initial')
  }
}
