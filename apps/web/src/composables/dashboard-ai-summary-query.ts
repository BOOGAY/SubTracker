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
  let next: Attempt | 'hidden-success' | 'warn' | null = 'initial'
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
      if (request !== generation) return
      if (!visible.value) {
        if (result.status === 'success') next = 'hidden-success'
        return
      }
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
    if (!allowed) return
    if (summary?.status === 'success' && !summary.needsGeneration) {
      // A fresh read arms the next source change, regardless of which tab generated it.
      next = 'initial'
      return
    }
    if (summary?.status === 'failed') {
      // The API keeps failures for the same source, including across page
      // loads. Only a manual action or a new source should start another POST.
      next = 'initial'
      return
    }
    if (!next || !summary?.needsGeneration) return
    if (next === 'hidden-success') {
      // While hidden, the query was disabled and could miss the fresh
      // snapshot. Require an explicitly stale result before issuing one POST.
      if (summary.status === 'success' && summary.isStale) void generate('initial')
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
