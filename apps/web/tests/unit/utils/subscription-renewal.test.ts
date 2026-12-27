import { describe, expect, it, vi } from 'vitest'
import { batchRenewalInput, createRenewalGuard, renewalVersion } from '@/utils/subscription-renewal'

describe('renewals from the subscription list', () => {
  it('pins the exact displayed instants without sending unrelated row data', () => {
    const a = { id: 'a', nextRenewalDate: '2026-01-02T00:00:00.000Z', updatedAt: '2025-12-01T00:00:00.000Z', notes: 'private' }
    const b = { ...a, id: 'b', nextRenewalDate: '2026-02-02T00:00:00.000Z' }
    const version = renewalVersion(a)
    const batch = batchRenewalInput([b, a])
    a.nextRenewalDate = '2026-03-02T00:00:00.000Z'
    expect(version).toEqual({ nextRenewalDate: '2026-01-02T00:00:00.000Z', updatedAt: a.updatedAt })
    expect(batch).toEqual({ ids: ['b','a'], expected: [{ id: 'b', ...renewalVersion(b) }, { id: 'a', ...version }] })
  })

  it('blocks overlapping single and batch requests until refresh finishes', async () => {
    const guard = createRenewalGuard()
    const blocked = vi.fn()
    let release!: () => void
    const ids = ['a','b']
    const pending = guard.run(ids, () => new Promise<void>(resolve => { release = resolve }))
    ids.pop()
    expect(guard.busy('b')).toBe(true)
    await guard.run(['a'],blocked)
    await guard.run(['b','c'],blocked)
    expect(blocked).not.toHaveBeenCalled()
    const independent = vi.fn()
    await guard.run(['c'],independent)
    expect(independent).toHaveBeenCalledOnce()
    release()
    await pending
    expect(guard.busy('b')).toBe(false)
    await guard.run(['a'],blocked)
    expect(blocked).toHaveBeenCalledOnce()
  })

  it('permits a retry after failure', async () => {
    const guard = createRenewalGuard()
    await expect(guard.run(['x'],async () => { throw new Error('cancelled') })).rejects.toThrow('cancelled')
    expect(guard.busy('x')).toBe(false)
  })
})
