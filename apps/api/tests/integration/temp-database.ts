import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'

export function createTempDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'subtracker-test-'))
  const file = join(directory, 'test.db')
  const datasourceUrl = 'file:' + file.replaceAll('\\', '/')
  const db = new PrismaClient({ datasourceUrl })
  return {
    db,
    directory,
    async initialize() {
      // Prisma's SQLite engine can fail to create an absent file on Windows.
      writeFileSync(file, '', { flag: 'wx' })
      execFileSync(process.execPath, [
        createRequire(import.meta.url).resolve('prisma/build/index.js'), 'db', 'push',
        '--skip-generate', '--schema', 'prisma/schema.prisma'
      ], { env: { ...process.env, DATABASE_URL: datasourceUrl }, windowsHide: true })
      const [attached] = await db.$queryRaw<Array<{ file: string }>>`PRAGMA database_list`
      if (realpathSync.native(attached.file) !== realpathSync.native(file)) {
        throw new Error('Expected an isolated SQLite test database')
      }
    },
    async dispose() {
      await db.$disconnect()
      rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
