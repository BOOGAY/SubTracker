import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { seedEmptyDatabase } from '../../prisma/seed-data'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()

beforeAll(initialize, 30000)
afterAll(dispose)
beforeEach(async () => {
  await db.setting.deleteMany()
  await db.tag.deleteMany()
  await db.webhookDelivery.deleteMany()
  await db.exchangeRateSnapshot.deleteMany()
})

describe('development seed', () => {
  it('creates the original defaults once and preserves later customization', async () => {
    expect(await seedEmptyDatabase(db)).toBe(true)
    expect(await db.setting.count()).toBe(6)
    expect(await db.tag.count()).toBe(3)
    await db.setting.update({ where: { key: 'baseCurrency' }, data: { valueJson: 'EUR' } })
    await db.tag.update({ where: { name: '开发工具' }, data: { color: '#123456' } })
    expect(await seedEmptyDatabase(db)).toBe(false)
    expect(await db.setting.findUnique({ where: { key: 'baseCurrency' } })).toMatchObject({ valueJson: 'EUR' })
    expect(await db.tag.findUnique({ where: { name: '开发工具' } })).toMatchObject({ color: '#123456' })
  })

  it('never adds new default rules over legacy preferences', async () => {
    await db.setting.create({ data: { key: 'defaultNotifyDays', valueJson: 11 } })
    expect(await seedEmptyDatabase(db)).toBe(false)
    expect(await db.setting.findMany()).toMatchObject([{ key: 'defaultNotifyDays', valueJson: 11 }])
    expect(await db.tag.count()).toBe(0)
  })

  it('does not add sample content to a database containing only tags', async () => {
    await db.tag.create({ data: { name: 'Existing' } })
    expect(await seedEmptyDatabase(db)).toBe(false)
    expect(await db.tag.count()).toBe(1)
    expect(await db.setting.count()).toBe(0)
  })

  it('leaves a retained delivery history alone', async () => {
    await db.webhookDelivery.create({
      data: { eventType: 'test', resourceKey: 'first', periodKey: 'next', payloadJson: {} }
    })
    expect(await seedEmptyDatabase(db)).toBe(false)
    expect(await db.setting.count()).toBe(0)
  })

  it('also recognizes a database containing only cached rates', async () => {
    await db.exchangeRateSnapshot.create({
      data: { baseCurrency: 'EUR', provider: 'test', ratesJson: { EUR: 1 }, fetchedAt: new Date() }
    })
    expect(await seedEmptyDatabase(db)).toBe(false)
    expect(await db.setting.count()).toBe(0)
  })

  it('rolls back all defaults if tag creation fails, so a retry can complete', async () => {
    await db.$executeRaw`CREATE TRIGGER stop_seed BEFORE INSERT ON "Tag"
      BEGIN SELECT RAISE(ABORT, 'test rollback'); END`
    try {
      await expect(seedEmptyDatabase(db)).rejects.toThrow()
      expect(await db.setting.count()).toBe(0)
      expect(await db.tag.count()).toBe(0)
    } finally {
      await db.$executeRaw`DROP TRIGGER stop_seed`
    }
    expect(await seedEmptyDatabase(db)).toBe(true)
  })
})
