import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLogoStorage } from '../../src/services/logo-storage'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args)
      vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
        await handle.write(Buffer.from('partial'))
        throw Object.assign(new Error('Simulated disk full'), { code: 'ENOSPC' })
      })
      return handle
    }
  }
})

it('removes a partially written image and releases its reservation on a disk failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'subtracker-storage-'))
  try {
    const storage = createLogoStorage(dir)
    await expect(storage.write('logo.png', Buffer.from('image'), Symbol())).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(storage.isPending('logo.png')).toBe(false)
    expect(readdirSync(dir)).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
