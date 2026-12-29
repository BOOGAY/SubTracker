import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { useEditableSettings } from '@/composables/settings-query'

function readState() {
  return {
    data: ref<{ amount: number }>(),
    isError: ref(false),
    isPaused: ref(false),
    isFetching: ref(false),
    failureCount: ref(0)
  }
}

describe('editable settings snapshots', () => {
  it('does not re-enable a cached form when the retry has started but has not succeeded', async () => {
    const scope = effectScope()
    try {
      const query = readState()
      const editable = scope.run(() => useEditableSettings(query))!
      expect(editable.value).toBeUndefined()
      query.data.value = { amount: 100 }
      await nextTick()
      expect(editable.value?.amount).toBe(100)
      query.isFetching.value = true
      await nextTick()
      expect(editable.value?.amount).toBe(100)
      query.failureCount.value = 1
      await nextTick()
      expect(editable.value).toBeUndefined()
      query.isError.value = true
      query.isFetching.value = false
      await nextTick()
      expect(editable.value).toBeUndefined()
      query.failureCount.value = 0
      query.isError.value = false
      query.isFetching.value = true
      await nextTick()
      expect(editable.value).toBeUndefined()
      query.data.value = { amount: 200 }
      query.isFetching.value = false
      await nextTick()
      expect(editable.value?.amount).toBe(200)
    } finally {
      scope.stop()
    }
  })

  it('blocks a paused recovery read until the connection and result return', async () => {
    const scope = effectScope()
    try {
      const query = readState()
      query.data.value = { amount: 100 }
      query.isPaused.value = true
      const editable = scope.run(() => useEditableSettings(query))!
      expect(editable.value).toBeUndefined()
      query.isPaused.value = false
      query.isFetching.value = true
      await nextTick()
      expect(editable.value).toBeUndefined()
      query.isFetching.value = false
      await nextTick()
      expect(editable.value?.amount).toBe(100)
    } finally {
      scope.stop()
    }
  })

  it('treats the main settings and webhook reads independently', async () => {
    const scope = effectScope()
    try {
      const main = readState()
      const webhook = readState()
      main.data.value = { amount: 1 }
      webhook.data.value = { amount: 2 }
      main.isError.value = true
      const [left, right] = scope.run(() => [useEditableSettings(main), useEditableSettings(webhook)])!
      expect(left.value).toBeUndefined()
      expect(right.value?.amount).toBe(2)
      main.isError.value = false
      webhook.isError.value = true
      await nextTick()
      expect(left.value?.amount).toBe(1)
      expect(right.value).toBeUndefined()
    } finally {
      scope.stop()
    }
  })
})
