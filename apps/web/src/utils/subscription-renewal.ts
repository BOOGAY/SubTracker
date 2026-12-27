import { reactive } from 'vue'
import type { BatchRenewSubscriptionsInput } from '@subtracker/shared'
import type { Subscription } from '@/types/api'

type DisplayedRow = Pick<Subscription, 'id' | 'nextRenewalDate' | 'updatedAt'>

export function renewalVersion({ nextRenewalDate, updatedAt }: DisplayedRow) {
  return { nextRenewalDate, updatedAt }
}

export function batchRenewalInput(rows: DisplayedRow[]): BatchRenewSubscriptionsInput {
  return {
    ids: rows.map(row => row.id),
    expected: rows.map(row => ({ id: row.id, ...renewalVersion(row) }))
  }
}

// A batch and a single renewal can overlap even when their HTTP payloads
// differ. Hold each affected row through the post-write refresh as well.
export function createRenewalGuard() {
  const pending = reactive(new Set<string>())
  const busy = (id: string) => pending.has(id)
  return {
    busy,
    async run(ids: string[], action: () => Promise<void>) {
      if (ids.some(busy)) return
      const reserved = [...ids]
      reserved.forEach(id => pending.add(id))
      try {
        await action()
      } finally {
        reserved.forEach(id => pending.delete(id))
      }
    }
  }
}
