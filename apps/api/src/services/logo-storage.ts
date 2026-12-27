import { mkdir, open, unlink } from 'node:fs/promises'
import path from 'node:path'

// A restore owns its new files until SQLite commits or rolls back. During
// that window the library must not offer the files as unused logos.
export function createLogoStorage(dir: string) {
  const pending = new Map<string, symbol>()
  return {
    dir,
    isPending(filename: string) {
      return pending.has(filename)
    },
    release(batch: symbol) {
      for (const [filename, owner] of pending) {
        if (owner === batch) pending.delete(filename)
      }
    },
    async write(filename: string, buffer: Buffer, batch?: symbol) {
      await mkdir(dir, { recursive: true })
      const file = path.join(dir, filename)
      if (pending.has(filename)) throw new Error('Logo file is busy')
      pending.set(filename, batch ?? Symbol())
      let created = false
      try {
        // Only unlink a file that this invocation successfully created.
        const handle = await open(file, 'wx')
        created = true
        try {
          await handle.writeFile(buffer)
        } finally {
          await handle.close()
        }
      } catch (error) {
        if (created) await unlink(file).catch(() => {})
        pending.delete(filename)
        throw error
      }
      if (!batch) pending.delete(filename)
    }
  }
}

export const logoStorage = createLogoStorage(path.resolve(process.cwd(), 'apps/api/storage/logos'))
