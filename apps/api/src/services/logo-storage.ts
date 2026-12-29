import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import path from 'node:path'

// A restore owns its new files until SQLite commits or rolls back. During
// that window the library must not offer the files as unused logos.
export function createLogoStorage(dir: string) {
  const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
  const pending = new Map<string, { filename: string; owner: symbol }>()
  const references = new Map<string, number>()
  const ignore = () => {}
  return {
    dir,
    key,
    // Reserve the logo before yielding to the file system. A delete may
    // only start after every in-process transaction using the file ends.
    async retainReference(url?: string | null) {
      const prefix = '/static/logos/'
      if (!url?.startsWith(prefix)) return ignore
      const filename = url.slice(prefix.length)
      const id = key(filename)
      if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\') || pending.has(id)) return null
      references.set(id, (references.get(id) ?? 0) + 1)
      const release = () => {
        const remaining = (references.get(id) ?? 1) - 1
        if (remaining) references.set(id, remaining)
        else references.delete(id)
      }
      try {
        const info = await lstat(path.join(dir, filename))
        if (info.isFile() && info.size) return release
      } catch (error) {
        release()
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENAMETOOLONG') return null
        throw error
      }
      release()
      return null
    },
    beginDeletion(filename: string) {
      const id = key(filename)
      if (pending.has(id) || references.has(id)) return null
      pending.set(id, { filename, owner: Symbol() })
      return () => { pending.delete(id) }
    },
    isPending(filename: string) {
      return pending.has(key(filename))
    },
    release(batch: symbol) {
      for (const [id, { owner }] of pending) {
        if (owner === batch) pending.delete(id)
      }
    },
    async discard(batch: symbol) {
      let clean = true
      for (const [id, { filename, owner }] of pending) {
        if (owner !== batch) continue
        try {
          await unlink(path.join(dir, filename))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') clean = false
        } finally {
          pending.delete(id)
        }
      }
      return clean
    },
    async write(filename: string, buffer: Buffer, batch?: symbol) {
      await mkdir(dir, { recursive: true })
      const file = path.join(dir, filename)
      const id = key(filename)
      if (pending.has(id) || references.has(id)) throw new Error('Logo file is busy')
      pending.set(id, { filename, owner: batch ?? Symbol() })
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
        if (created) {
          try {
            await unlink(file)
          } catch (cleanupError) {
            // Keep a partial file reserved so the owning import can retry
            // cleanup instead of exposing it in the logo library.
            if (batch && (cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          }
        }
        pending.delete(id)
        throw error
      }
      if (!batch) pending.delete(id)
    }
  }
}

export const logoStorage = createLogoStorage(path.resolve(process.cwd(), 'apps/api/storage/logos'))
