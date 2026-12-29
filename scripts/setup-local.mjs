// Bootstrap the default development workspace only. Never push a schema to
// an existing database or follow an inherited URL to a different database.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run npm run setup:local from the repository root.')

const env = resolve(root, 'apps/api/.env')
const db = resolve(root, 'apps/api/prisma/dev.db')
const url = 'file:./dev.db'
const template = readFileSync(env + '.example', 'utf8').trim()
if (!template.split(/\r?\n/).includes(`DATABASE_URL="${url}"`)) throw new Error('Unexpected database template.')
if ((process.env.DATABASE_URL !== undefined && process.env.DATABASE_URL !== url) ||
    (existsSync(env) && readFileSync(env, 'utf8').trim().replaceAll('\r\n', '\n') !== template.replaceAll('\r\n', '\n'))) {
  throw new Error('Custom configuration detected. Follow the manual setup steps in README.md.')
}

function run(database, ...args) {
  execFileSync(process.execPath, [npm, 'run', ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, DATABASE_URL: database }
  })
}

if (!existsSync(env)) copyFileSync(env + '.example', env, constants.COPYFILE_EXCL)
run(url, 'build', '-w', 'packages/shared')
run(url, 'prisma:generate')

if (existsSync(db)) {
  const file = lstatSync(db)
  if (!file.isFile() || !file.size) throw new Error('Check the existing dev.db before manual setup.')
  console.log('Existing development database left unchanged. No schema push or seed ran.')
} else {
  // Prisma may require an existing SQLite file on Windows. Publish only a
  // complete database, without replacing one created by a concurrent run.
  const name = `.init-${randomUUID()}.db`
  const temporary = resolve(root, 'apps/api/prisma', name)
  writeFileSync(temporary, '', { flag: 'wx' })
  try {
    run('file:./' + name, 'prisma:push')
    run('file:./' + name, 'prisma:seed')
    linkSync(temporary, db)
  } finally {
    unlinkSync(temporary)
  }
}
