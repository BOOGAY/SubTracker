import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import initSqlJs from 'sql.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogoStorage } from '../../src/services/logo-storage'
import { createTempDatabase } from './temp-database'

const { db, directory, initialize, dispose } = createTempDatabase()
const logos = join(directory, 'logos')
const storage = createLogoStorage(logos)
const write = storage.write.bind(storage)
const writes = vi.spyOn(storage, 'write')
let wallos: typeof import('../../src/services/wallos-import.service')
let archive: string

async function buildArchive() {
  const require = createRequire(import.meta.url)
  const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') })
  const source = new SQL.Database()
  try {
    source.run(`
      CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT, "order" INTEGER);
      CREATE TABLE currencies (id INTEGER PRIMARY KEY, code TEXT);
      CREATE TABLE cycles (id INTEGER PRIMARY KEY, days INTEGER);
      CREATE TABLE frequencies (id INTEGER PRIMARY KEY, name INTEGER);
      CREATE TABLE subscriptions (id INTEGER PRIMARY KEY, name TEXT, logo TEXT, price REAL, next_payment TEXT,
        cycle INTEGER, frequency INTEGER, notes TEXT, notify INTEGER, url TEXT, inactive INTEGER, currency_id INTEGER,
        category_id INTEGER, auto_renew INTEGER);
      INSERT INTO categories VALUES (1,'Video',1),(2,'Music',2);
      INSERT INTO currencies VALUES (1,'EUR');
      INSERT INTO cycles VALUES (1,30);
      INSERT INTO frequencies VALUES (1,1);
      INSERT INTO subscriptions VALUES
        (1,'One','a.png',10,'2035-02-04',1,1,'',1,NULL,0,1,1,0),
        (2,'Two','b.png',11,'2035-02-05',1,1,'',1,NULL,0,1,2,0),
        (3,'Three','a.png',12,'2035-02-06',1,1,'',1,NULL,0,1,2,0);
    `)
    const zip = new AdmZip()
    zip.addFile('db/wallos.db', Buffer.from(source.export()))
    zip.addFile('logos/a.png', Buffer.from('first'))
    zip.addFile('logos/b.png', Buffer.from('second'))
    return zip.toBuffer().toString('base64')
  } finally {
    source.close()
  }
}

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.doMock('../../src/services/logo-storage', () => ({ logoStorage: storage }))
  const { getLogoStorageDir } = await import('../../src/services/logo.service')
  expect(getLogoStorageDir()).toBe(logos)
  wallos = await import('../../src/services/wallos-import.service')
  archive = await buildArchive()
}, 30000)

beforeEach(async () => {
  await db.subscription.deleteMany()
  await db.tag.deleteMany()
  await db.setting.deleteMany()
  await db.tag.create({ data: { id: 'existing', name: 'Video' } })
  await db.setting.createMany({ data: [
    { key: 'subscriptionOrder', valueJson: ['original'] },
    { key: 'timezone', valueJson: 'America/Los_Angeles' },
    { key: 'defaultNotifyDays', valueJson: 9 }
  ] })
  rmSync(logos, { recursive: true, force: true })
  mkdirSync(logos)
  writeFileSync(join(logos, 'already.png'), 'untouched')
  writes.mockClear()
})

afterAll(async () => {
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/logo-storage')
})

async function inspect() {
  const preview = await wallos.inspectWallosImportFile({
    filename: 'wallos.zip', contentType: 'application/zip', base64: archive, sourceTimezone: 'UTC'
  })
  expect(preview.summary.supportedSubscriptions).toBe(3)
  expect(preview.summary.globalNotifyDays).toBe(9)
  return { importToken: preview.importToken }
}

async function expectOriginal() {
  expect(await db.subscription.count()).toBe(0)
  expect(await db.subscriptionTag.count()).toBe(0)
  expect(await db.tag.findMany({ select: { id: true } })).toEqual([{ id: 'existing' }])
  expect((await db.setting.findUniqueOrThrow({ where: { key: 'subscriptionOrder' } })).valueJson).toEqual(['original'])
  expect(readdirSync(logos)).toEqual(['already.png'])
  expect(readFileSync(join(logos, 'already.png'), 'utf8')).toBe('untouched')
  for (const [name] of writes.mock.calls) expect(storage.isPending(name)).toBe(false)
}

describe('Wallos batch import into isolated SQLite and logo storage', () => {
  it('stores the preview day in the destination timezone and never commits a nonexistent day', async () => {
    const preview = await wallos.inspectWallosImportFile({
      filename: 'wallos.json', contentType: 'application/json', sourceTimezone: 'Asia/Tokyo',
      base64: Buffer.from(JSON.stringify([
        { Name: 'Good', Price: 'EUR 10', 'Next Payment': '2035-07-01T17:00:00Z' },
        { Name: 'Bad', Price: 'EUR 10', 'Next Payment': '2035-02-29', Category: 'Skipped' }
      ])).toString('base64')
    })
    expect(preview.subscriptionsPreview[0].nextRenewalDate).toBe('2035-07-02')
    const result = await wallos.commitWallosImport({ importToken: preview.importToken })
    expect(result).toMatchObject({ importedSubscriptions: 1, skippedSubscriptions: 1, importedTags: 0 })
    const row = await db.subscription.findFirstOrThrow()
    expect(row.nextRenewalDate.toISOString()).toBe('2035-07-02T07:00:00.000Z')
    expect(row.startDate).toEqual(row.nextRenewalDate)
  })

  it('keeps the configured reminder even with an explicit source timezone', async () => {
    const preview = await wallos.inspectWallosImportFile({
      filename: 'wallos.json', contentType: 'application/json', sourceTimezone: 'UTC',
      base64: Buffer.from(JSON.stringify([{ Name: 'One', Price: 'EUR 10', 'Next Payment': '2035-02-01' }])).toString('base64')
    })
    expect(preview.summary.globalNotifyDays).toBe(9)
    expect(preview.subscriptionsPreview[0].notifyDaysBefore).toBe(9)
    await wallos.commitWallosImport({ importToken: preview.importToken })
    expect(await db.subscription.findFirst()).toMatchObject({ notifyDaysBefore: 9 })
  })

  it('keeps both batches in order when independent imports overlap', async () => {
    const inputs = await Promise.all([inspect(), inspect()])
    const results = await Promise.all(inputs.map(input => wallos.commitWallosImport(input)))
    expect(results.map(result => result.importedTags).sort()).toEqual([0, 1])
    const rows = await db.subscription.findMany()
    expect(rows).toHaveLength(6)
    const order = (await db.setting.findUniqueOrThrow({ where: { key: 'subscriptionOrder' } })).valueJson as string[]
    expect(order[0]).toBe('original')
    expect(order.slice(1).sort()).toEqual(rows.map(row => row.id).sort())
  })

  it('rolls back even the tag links and files after the last order update fails, then retries once', async () => {
    const input = await inspect()
    await db.$executeRawUnsafe(`CREATE TRIGGER reject_order BEFORE UPDATE ON "Setting"
      WHEN NEW.key = 'subscriptionOrder' BEGIN SELECT RAISE(ABORT, 'order rejected'); END`)
    try {
      await expect(wallos.commitWallosImport(input)).rejects.toThrow()
      expect(writes).toHaveBeenCalled()
      await expectOriginal()
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER reject_order')
    }
    await expect(wallos.commitWallosImport(input)).resolves.toMatchObject({ importedSubscriptions: 3 })
    await expect(wallos.commitWallosImport(input)).rejects.toThrow()
    expect(await db.subscription.count()).toBe(3)
  })

  it('removes only this batch when saving the second image fails', async () => {
    const input = await inspect()
    writes.mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('disk full'))
    await expect(wallos.commitWallosImport(input)).rejects.toThrow()
    expect(writes).toHaveBeenCalledTimes(2)
    await expectOriginal()
  })

  it('consumes the token once, reuses shared images and keeps existing tag IDs and order', async () => {
    const input = await inspect()
    const results = await Promise.allSettled([wallos.commitWallosImport(input), wallos.commitWallosImport(input)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rows = await db.subscription.findMany({ orderBy: { amount: 'asc' }, include: { tags: true } })
    expect(rows).toHaveLength(3)
    expect(rows[0].tags[0].tagId).toBe('existing')
    expect(rows[0].nextRenewalDate.toISOString()).toBe('2035-02-04T08:00:00.000Z')
    expect(rows[0].logoUrl).toBe(rows[2].logoUrl)
    expect(rows[1].logoUrl).not.toBe(rows[0].logoUrl)
    expect(writes).toHaveBeenCalledTimes(2)
    for (const [name] of writes.mock.calls) expect(storage.isPending(name)).toBe(false)
    expect(readdirSync(logos)).toHaveLength(3)
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'subscriptionOrder' } })).valueJson)
      .toEqual(['original', ...rows.map(row => row.id)])
  })
})
