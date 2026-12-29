import Fastify from 'fastify'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogoStorage } from '../../src/services/logo-storage'
import { createTempDatabase } from './temp-database'

const { db, initialize, directory, dispose } = createTempDatabase()
const storage = createLogoStorage(join(directory, 'logos'))
const app = Fastify()
let beforeCommit: (() => Promise<void>) | undefined
const url = (name: string) => '/static/logos/' + name
const payload = {
  name: 'Plan', amount: 10, currency: 'USD', startDate: '2026-01-01',
  nextRenewalDate: '2026-11-01', billingIntervalCount: 1, billingIntervalUnit: 'month'
}
const remove = (name: string) => app.inject({ method: 'DELETE', url: '/subscriptions/logo/library/' + name })
const create = (logoUrl: string, locale = 'zh-CN') => app.inject({
  method: 'POST', url: '/subscriptions', payload: { ...payload, logoUrl }, headers: { 'accept-language': locale }
})
const edit = (id: string, data: object) =>
  app.inject({ method: 'PATCH', url: '/subscriptions/' + id, payload: data })
const file = (name: string) => storage.write(name, Buffer.from('local fixture'))
const rows = async () => (await app.inject({ method: 'GET', url: '/subscriptions/logo/library' }))
  .json().data as { filename: string; usageCount: number }[]

beforeAll(async () => {
  await initialize()
  const client = db.$extends({
    query: {
      subscription: {
        async create({ args, query }) {
          const inserted = await query(args)
          await beforeCommit?.()
          return inserted
        }
      }
    }
  })
  vi.doMock('../../src/db', () => ({ prisma: client }))
  vi.doMock('../../src/services/logo-storage', () => ({ logoStorage: storage }))
  const { subscriptionRoutes } = await import('../../src/routes/subscriptions')
  await subscriptionRoutes(app)
}, 30000)

beforeEach(async () => {
  await db.subscription.deleteMany()
})

afterAll(async () => {
  await app.close()
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/logo-storage')
})

describe('local logo references with isolated files and SQLite', () => {
  it.each(['bad\0.png', 'a'.repeat(256)])('rejects an invalid local filename without persisting a row (%#)', async name => {
    const response = await create(url(name))
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('logo_unavailable')
    expect(await db.subscription.count()).toBe(0)
    const release = storage.beginDeletion(name)
    expect(release).toBeTypeOf('function')
    release?.()
  })

  it('rejects a removed choice from a stale library without creating the subscription', async () => {
    await file('removed.png')
    expect((await rows()).map(item => item.filename)).toContain('removed.png')
    expect((await remove('removed.png')).statusCode).toBe(200)
    const response = await create(url('removed.png'))
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('logo_unavailable')
    expect(response.json().error.message).toContain('重新选择')
    expect((await create(url('removed.png'), 'en-US')).json().error.message).toContain('choose')
    expect(await db.subscription.count()).toBe(0)
  })

  it('does not replace the old logo or partially apply an edit on conflict', async () => {
    await file('kept.png')
    const result = await create(url('kept.png'))
    expect(result.statusCode).toBe(201)
    const id: string = result.json().data.id
    const saved = await edit(id, { name: 'Change', logoUrl: url('missing.png') })
    expect(saved.statusCode).toBe(409)
    expect(await db.subscription.findUniqueOrThrow({ where: { id } })).toMatchObject({
      name: 'Plan', logoUrl: url('kept.png')
    })
    expect((await remove('kept.png')).statusCode).toBe(400)
    expect(await readFile(join(storage.dir, 'kept.png'), 'utf8')).toBe('local fixture')
    expect((await edit(id, { logoUrl: null })).statusCode).toBe(200)
    expect((await remove('kept.png')).statusCode).toBe(200)
  })

  it('allows editing a legacy row with a missing logo but does not offer that logo to new rows', async () => {
    const logoUrl = url('legacy.png')
    const { id } = await db.subscription.create({ data: {
      name: 'Legacy', amount: 12, currency: 'USD', billingIntervalUnit: 'month',
      startDate: new Date('2026-01-01T00:00:00Z'), nextRenewalDate: new Date('2026-10-01T00:00:00Z'), logoUrl
    } })
    expect((await edit(id, { amount: 3, logoUrl })).statusCode).toBe(200)
    expect((await rows()).map(item => item.filename)).not.toContain('legacy.png')
    expect((await edit(id, { logoUrl: null })).statusCode).toBe(200)
    expect((await db.subscription.findUniqueOrThrow({ where: { id } })).logoUrl).toBeNull()
  })

  it.each([false, true])('refuses removal while an actual insert awaits commit, rollback=%s', async rollback => {
    const name = rollback ? 'rollback.png' : 'commit.png'
    await file(name)
    let resume!: () => void
    const wait = new Promise<void>(resolve => { resume = resolve })
    const hold = vi.fn(async () => {
      await wait
      if (rollback) throw new Error('Deliberate rollback')
    })
    beforeCommit = hold
    const writing = create(url(name)).then(response => response.statusCode)
    try {
      await vi.waitFor(() => expect(hold).toHaveBeenCalledOnce(), { timeout: 2000 })
      expect((await remove(name)).statusCode).toBe(400)
    } finally {
      beforeCommit = undefined
      resume()
      expect(await writing).toBe(rollback ? 500 : 201)
    }
    expect(await db.subscription.count()).toBe(rollback ? 0 : 1)
    expect((await remove(name)).statusCode).toBe(rollback ? 200 : 400)
  })

  it('protects a choice until all writers finish, including failed commits', async () => {
    await file('shared.png')
    const first = await storage.retainReference(url('shared.png'))
    const second = await storage.retainReference(url('shared.png'))
    expect(first).toBeTypeOf('function')
    expect(second).toBeTypeOf('function')
    first?.()
    expect((await remove('shared.png')).statusCode).toBe(400)
    second?.()
    expect((await edit('unused', { logoUrl: url('shared.png') })).statusCode).toBe(404)
    expect((await remove('shared.png')).statusCode).toBe(200)
  })

  it('blocks a stale choice while a delete is queued, and permits a retry after it fails', async () => {
    await file('busy.png')
    const release = storage.beginDeletion('busy.png')
    expect(release).toBeTypeOf('function')
    try {
      expect((await create(url('busy.png'))).statusCode).toBe(409)
      expect((await rows()).map(item => item.filename)).not.toContain('busy.png')
    } finally {
      release?.()
    }
    expect((await create(url('busy.png'))).statusCode).toBe(201)
    expect((await remove('busy.png')).statusCode).toBe(400)
    expect((await rows()).find(item => item.filename === 'busy.png')?.usageCount).toBe(1)
  })

  it.skipIf(process.platform !== 'win32')('counts references with different Windows filename casing before deletion', async () => {
    await file('MixedCase.png')
    const saved = await create(url('mixedcase.png'))
    expect(saved.statusCode).toBe(201)
    const item = (await rows()).find(row => row.filename === 'MixedCase.png')
    const removed = await remove('MixedCase.png')
    expect({ usage: item?.usageCount, deletion: removed.statusCode }).toEqual({ usage: 1, deletion: 400 })
    expect(await readFile(join(storage.dir, 'MixedCase.png'), 'utf8')).toBe('local fixture')
  })

  it.skipIf(process.platform !== 'win32')('reserves the same pending file under different casing', async () => {
    const batch = Symbol()
    await storage.write('PendingUpper.png', Buffer.from('fixture'), batch)
    try {
      expect((await remove('pendingupper.png')).statusCode).toBe(400)
      expect((await create(url('pendingupper.png'))).statusCode).toBe(409)
    } finally {
      await storage.discard(batch)
    }
  })

  it('keeps a referenced older image format visible without listing empty files', async () => {
    await file('old.gif')
    expect((await create(url('old.gif'))).statusCode).toBe(201)
    await file('zero.png')
    expect((await create(url('zero.png'))).statusCode).toBe(201)
    await writeFile(join(storage.dir, 'zero.png'), '')
    const names = (await rows()).map(item => item.filename)
    expect(names).toContain('old.gif')
    expect(names).not.toContain('zero.png')
  })

  it('does not expose new references to a pending restore or empty file', async () => {
    const batch = Symbol()
    await storage.write('staged.png', Buffer.from('fixture'), batch)
    try {
      await writeFile(join(storage.dir, 'empty.png'), '')
      expect((await create(url('staged.png'))).statusCode).toBe(409)
      expect((await create(url('empty.png'))).statusCode).toBe(409)
      expect(await db.subscription.count()).toBe(0)
    } finally {
      await storage.discard(batch)
    }
  })
})
