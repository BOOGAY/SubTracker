import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDatabase } from './temp-database'
import { NotificationPlanSchema, NotificationWebhookSettingsSchema, SettingsSchema } from '@subtracker/shared'
import AdmZip from 'adm-zip'
import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDateInTimezone } from '../../src/utils/timezone'
import { createLogoStorage } from '../../src/services/logo-storage'

const { db, directory, initialize, dispose } = createTempDatabase()
const logos = join(directory, 'logos')
let backup: typeof import('../../src/services/subtracker-backup.service')
const storage = createLogoStorage(logos)
const writes = vi.spyOn(storage, 'write')
const targetTimezone = 'America/Los_Angeles'
const timestamp = '2026-03-01T00:00:00.000Z'
const plan = NotificationPlanSchema.parse({
  id: 'plan-1', name: 'Review', currency: 'USD', intervalUnit: 'month', nextDate: '2026-03-08'
})

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.doMock('../../src/services/logo-storage', () => ({ logoStorage: storage }))
  const { getLogoStorageDir } = await import('../../src/services/logo.service')
  expect(getLogoStorageDir()).toBe(logos)
  backup = await import('../../src/services/subtracker-backup.service')
}, 30000)

beforeEach(async () => {
  await db.subscription.deleteMany()
  await db.tag.deleteMany()
  await db.setting.deleteMany()
  await db.setting.createMany({ data: [
    { key: 'timezone', valueJson: targetTimezone },
    { key: 'appLocale', valueJson: 'en-US' },
    { key: 'authCredentials', valueJson: { test: 'keep' } },
    { key: 'authSessionSecret', valueJson: 'local-test-only' },
    { key: 'subscriptionOrder', valueJson: ['old'] }
  ] })
  await db.subscription.create({ data: {
    id: 'old', name: 'Existing', currency: 'USD', amount: 2, billingIntervalUnit: 'year',
    startDate: timestamp, nextRenewalDate: timestamp, logoUrl: '/static/logos/old.png',
    tags: { create: { tag: { create: { name: 'Original tag' } } } },
    notificationPlans: { create: { ...plan, id: 'old-plan', nextDate: timestamp } },
    paymentRecords: { create: {
      amount: 2, currency: 'USD', baseCurrency: 'USD', convertedAmount: 2, exchangeRate: 1,
      paidAt: timestamp, periodStart: timestamp, periodEnd: timestamp
    } }
  } })
  rmSync(logos, { recursive: true, force: true })
  mkdirSync(logos)
  writeFileSync(join(logos, 'old.png'), 'original')
  writes.mockClear()
})

afterAll(async () => {
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/logo-storage')
})

function archive(plans: unknown = [plan]) {
  const asset = (filename: string, ids: string[]) => ({
    path: 'logos/' + filename, filename, sourceLogoUrl: '/static/logos/' + filename,
    contentType: 'image/png', referencedBySubscriptionIds: ids
  })
  return {
    app: 'SubTracker', schemaVersion: 1, scope: 'business-complete', exportedAt: timestamp,
    data: {
      settings: { ...SettingsSchema.parse({ timezone: 'Asia/Shanghai' }), monthlyBudgetBase: null },
      notificationWebhook: NotificationWebhookSettingsSchema.parse({}),
      tags: [{ id: 'tag', name: 'Imported', color: '#aaaaaa', icon: 'i', sortOrder: 0 }],
      subscriptions: [{
        id: 'new', name: 'New', description: '', websiteUrl: null, logoUrl: '/static/logos/new.png',
        logoSource: 'upload', logoFetchedAt: null, status: 'active', amount: 15, currency: 'USD',
        billingIntervalCount: 1, billingIntervalUnit: 'month', autoRenew: false, startDate: '2026-03-01',
        nextRenewalDate: '2026-04-01', notifyDaysBefore: 3, advanceReminderRules: null, overdueReminderRules: null,
        notificationPlans: plans, webhookEnabled: false, notes: '', tagIds: ['tag'], createdAt: timestamp, updatedAt: timestamp
      }],
      paymentRecords: [{
        id: 'payment', subscriptionId: 'new', amount: 15, currency: 'USD', baseCurrency: 'USD',
        convertedAmount: 15, exchangeRate: 1, paidAt: timestamp, periodStart: timestamp, periodEnd: timestamp, createdAt: timestamp
      }],
      subscriptionOrder: ['new']
    },
    assets: { logos: [asset('new.png', ['new']), asset('unused.png', [])] }
  }
}

function inspect(manifest: ReturnType<typeof archive>) {
  const zip = new AdmZip()
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)))
  for (const logo of manifest.assets.logos) zip.addFile(logo.path, Buffer.from(logo.filename))
  return backup.inspectSubtrackerBackupFile({
    filename: 'restore.zip', contentType: 'application/zip', base64: zip.toBuffer().toString('base64')
  })
}

async function restore(mode: 'replace' | 'append', manifest = archive()) {
  const { importToken } = await inspect(manifest)
  return backup.commitSubtrackerBackup({ importToken, mode, restoreSettings: false })
}

async function snapshot() {
  return {
    rows: await db.subscription.findMany({ include: { tags: true, notificationPlans: true, paymentRecords: true } }),
    tags: await db.tag.findMany(),
    settings: await db.setting.findMany({ orderBy: { key: 'asc' } }),
    files: readdirSync(logos).sort().map(file => [file, readFileSync(join(logos, file), 'utf8')])
  }
}

describe('business backup recovery against isolated SQLite and logo storage', () => {
  it.each([
    { mode: 'replace', restoreSettings: false, blocked: true },
    { mode: 'append', restoreSettings: true, blocked: true },
    { mode: 'append', restoreSettings: false, blocked: false }
  ] as const)('guards settings during $mode staging with restoreSettings=$restoreSettings', async ({ mode, restoreSettings, blocked }) => {
    const { settingsRoutes } = await import('../../src/routes/settings')
    const { notificationRoutes } = await import('../../src/routes/notifications')
    const { exchangeRateRoutes } = await import('../../src/routes/exchange-rates')
    const app = Fastify()
    await app.register(settingsRoutes)
    await app.register(notificationRoutes)
    await app.register(exchangeRateRoutes)
    await db.setting.create({ data: { key: 'baseCurrency', valueJson: 'CNY' } })
    await db.exchangeRateSnapshot.upsert({
      where: { baseCurrency: 'CNY' }, update: {},
      create: { baseCurrency: 'CNY', ratesJson: { CNY: 1, USD: 0.14 }, fetchedAt: new Date(), provider: 'fixture' }
    })
    const { importToken } = await inspect(archive())
    let release!: () => void
    const staging = new Promise<void>(resolve => { release = resolve })
    writes.mockImplementationOnce(async () => {
      await staging
      throw new Error('staging aborted')
    })
    const pending = backup.commitSubtrackerBackup({ importToken, mode, restoreSettings })
    const failed = expect(pending).rejects.toThrow('staging aborted')
    try {
      await vi.waitFor(() => expect(writes).toHaveBeenCalled())
      for (const [method, url] of [
        ['GET', '/settings'], ['PATCH', '/settings'],
        ['GET', '/notifications/webhook'], ['PUT', '/notifications/webhook'],
        ['GET', '/exchange-rates/latest']
      ] as const) {
        const response = await app.inject({ method, url })
        if (blocked) {
          expect(response.statusCode).toBe(409)
          expect(response.json().error.code).toBe('subtracker_restore_busy')
        } else {
          expect(response.statusCode).toBe(method === 'GET' ? 200 : 422)
        }
      }
    } finally {
      release()
      await failed
      try {
        expect((await app.inject({ method: 'GET', url: '/settings' })).statusCode).toBe(200)
        expect((await app.inject({ method: 'GET', url: '/notifications/webhook' })).statusCode).toBe(200)
      } finally {
        await app.close()
      }
    }
  })

  it('refuses an unrepresentable renewal before authorizing a replacement', async () => {
    const before = await snapshot()
    const manifest = archive()
    manifest.data.subscriptions[0].billingIntervalCount = 2147483647
    await expect(inspect(manifest)).rejects.toThrow(/第 1 条订阅|Subscription #1/)
    expect(await snapshot()).toEqual(before)
  })

  it('rejects malformed plans before issuing a restore token', async () => {
    for (const value of [{}, [null], [plan, plan], [{ ...plan, nextDate: '2026-02-30' }]]) {
      await expect(inspect(archive(value))).rejects.toThrow()
    }
  })

  it('retains the target calendar dates on append, including a DST transition', async () => {
    await restore('append')
    const row = await db.subscription.findUniqueOrThrow({ where: { id: 'new' }, include: { notificationPlans: true } })
    expect(formatDateInTimezone(row.startDate, targetTimezone)).toBe('2026-03-01')
    expect(formatDateInTimezone(row.nextRenewalDate, targetTimezone)).toBe('2026-04-01')
    expect(formatDateInTimezone(row.notificationPlans[0].nextDate, targetTimezone)).toBe('2026-03-08')
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'subscriptionOrder' } })).valueJson).toEqual(['old', 'new'])
  })

  it('rolls back settings, payments, tags, plans, subscriptions and logo files on a late failure', async () => {
    const original = await snapshot()
    await db.$executeRawUnsafe("CREATE TRIGGER fail_restore BEFORE INSERT ON Setting WHEN NEW.key='notificationWebhook' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
    try {
      await expect(restore('replace')).rejects.toThrow()
      expect(writes).toHaveBeenCalledTimes(2)
      expect(await snapshot()).toEqual(original)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER fail_restore')
    }
  })

  it('restores shared and unused logos once each and preserves local credentials', async () => {
    const manifest = archive()
    Object.assign(manifest.data.settings, { authCredentials: { test: 'ignore' }, authSessionSecret: 'ignore' })
    manifest.data.subscriptions.push({ ...manifest.data.subscriptions[0], id: 'another', notificationPlans: [] })
    manifest.assets.logos[0].referencedBySubscriptionIds.push('another')
    await restore('replace', manifest)
    const result = await snapshot()
    expect(result.settings.find(x => x.key === 'authCredentials')?.valueJson).toEqual({ test: 'keep' })
    expect(result.settings.find(x => x.key === 'authSessionSecret')?.valueJson).toBe('local-test-only')
    expect(result.settings.find(x => x.key === 'appLocale')?.valueJson).toBe('en-US')
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0].logoUrl).toBe(result.rows[1].logoUrl)
    const used = result.files.find(([, contents]) => contents === 'new.png')
    expect(result.rows[0].logoUrl).toBe('/static/logos/' + used?.[0])
    expect(result.files.map(([, contents]) => contents).sort()).toEqual(['new.png', 'unused.png'])
    const exported = await backup.createSubtrackerBackupArchive()
    const inspected = await backup.inspectSubtrackerBackupFile({
      filename: exported.filename, contentType: exported.contentType, base64: exported.buffer.toString('base64')
    })
    expect(inspected.summary).toMatchObject({ subscriptionsTotal: 2, tagsTotal: 1, paymentRecordsTotal: 1, logosTotal: 2 })
    expect(inspected.warnings.every(text => !text.startsWith('api.errors.'))).toBe(true)
  })

  it.each(['append', 'replace'] as const)('invalidates the saved Apprise sync state on %s restore', async mode => {
    const manifest = archive()
    manifest.data.settings.appriseNotificationsEnabled = true
    manifest.data.settings.appriseConfig = {
      apiBaseUrl: 'https://apprise.example.com', key: 'stable', ignoreSsl: false,
      targets: [{ id: 'target', name: 'Saved', url: 'mailto://saved@example.com', enabled: true }],
      lastSyncStatus: 'synced', lastSyncAt: timestamp, lastSyncError: null
    }
    const { importToken } = await inspect(manifest)
    const fetchStub = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchStub)
    try {
      await backup.commitSubtrackerBackup({ importToken, mode, restoreSettings: mode === 'append' })
      expect(fetchStub).not.toHaveBeenCalled()
      const { getSavedAppriseSettings } = await import('../../src/services/settings.service')
      const { appriseConfig } = await getSavedAppriseSettings()
      const { sendAppriseWithConfig } = await import('../../src/services/apprise-notification.service')
      await sendAppriseWithConfig({ title: 'test', text: 'fixture' }, appriseConfig)
      expect(fetchStub.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/add/stable', '/notify/stable'])
      expect(String(fetchStub.mock.calls[0][1]?.body)).toContain('saved@example.com')
      expect(appriseConfig).toMatchObject({ lastSyncStatus: 'idle', lastSyncAt: null, lastSyncError: null })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves current notification sync state when appending without restoring settings', async () => {
    const active = { ...archive().data.settings.appriseConfig, lastSyncStatus: 'synced', lastSyncAt: timestamp }
    await db.setting.create({ data: { key: 'appriseConfig', valueJson: active } })
    await restore('append')
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'appriseConfig' } })).valueJson).toEqual(active)
  })

  it('maps budgets to reused tag IDs when restoring settings with append', async () => {
    const manifest = archive()
    const old = await db.tag.findFirstOrThrow()
    manifest.data.tags[0].name = old.name
    manifest.data.settings.tagBudgets = { tag: 25 }
    manifest.data.subscriptions[0].currency = 'USDT'
    const { importToken } = await inspect(manifest)
    await backup.commitSubtrackerBackup({ importToken, mode: 'append', restoreSettings: true })
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'tagBudgets' } })).valueJson).toEqual({ [old.id]: 25 })
    expect((await db.subscription.findUniqueOrThrow({ where: { id: 'new' } })).currency).toBe('USDT')
    expect(await db.subscriptionTag.findMany({ where: { subscriptionId: 'new' } })).toMatchObject([{ tagId: old.id }])
  })

  it('remaps a renamed tag without moving the original subscription or duplicating rows on retry', async () => {
    const manifest = archive()
    const old = await db.tag.findFirstOrThrow()
    manifest.data.tags[0].id = old.id
    manifest.data.subscriptions[0].tagIds = [old.id]
    manifest.data.settings.tagBudgets = { [old.id]: 25 }
    const { importToken } = await inspect(manifest)
    const result = await backup.commitSubtrackerBackup({ importToken, mode: 'append', restoreSettings: true })
    expect(result).toMatchObject({ importedTags: 1, reusedTags: 0, importedSubscriptions: 1 })
    const imported = await db.tag.findUniqueOrThrow({ where: { name: 'Imported' } })
    expect(imported.id).not.toBe(old.id)
    expect(await db.tag.findUnique({ where: { id: old.id } })).toEqual(old)
    expect(await db.subscriptionTag.findMany({ where: { subscriptionId: 'old' } })).toMatchObject([{ tagId: old.id }])
    expect(await db.subscriptionTag.findMany({ where: { subscriptionId: 'new' } })).toMatchObject([{ tagId: imported.id }])
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'tagBudgets' } })).valueJson).toEqual({ [imported.id]: 25 })
    const after = await snapshot()
    expect(await restore('append', manifest)).toMatchObject({ importedTags: 0, reusedTags: 1, skippedSubscriptions: 1 })
    expect(await snapshot()).toEqual(after)
    const repeat = await inspect(manifest)
    const settingsRetry = await backup.commitSubtrackerBackup({
      importToken: repeat.importToken, mode: 'append', restoreSettings: true
    })
    expect(settingsRetry).toMatchObject({ importedTags: 0, reusedTags: 1, skippedSubscriptions: 1, skippedPaymentRecords: 1 })
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'tagBudgets' } })).valueJson).toEqual({ [imported.id]: 25 })
    expect((await snapshot()).rows).toEqual(after.rows)
    expect(await db.tag.count()).toBe(2)
    await restore('replace', manifest)
    expect(await db.tag.findMany()).toMatchObject([{ id: old.id, name: 'Imported' }])
    expect(await db.subscriptionTag.findMany()).toMatchObject([{ subscriptionId: 'new', tagId: old.id }])
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'tagBudgets' } })).valueJson).toEqual({ [old.id]: 25 })
  })

  it('resolves name and ID collisions independently, including changes after preview', async () => {
    const manifest = archive()
    const old = await db.tag.findFirstOrThrow()
    manifest.data.tags.push({ ...manifest.data.tags[0], id: 'incoming', name: old.name })
    manifest.data.subscriptions[0].tagIds.push('incoming')
    manifest.data.settings.tagBudgets = { tag: 25, incoming: 40 }
    const { importToken } = await inspect(manifest)
    await db.tag.create({ data: { id: 'tag', name: 'Created after preview' } })
    const result = await backup.commitSubtrackerBackup({ importToken, mode: 'append', restoreSettings: true })
    expect(result).toMatchObject({ importedTags: 1, reusedTags: 1 })
    const imported = await db.tag.findUniqueOrThrow({ where: { name: 'Imported' } })
    const links = await db.subscriptionTag.findMany({ where: { subscriptionId: 'new' } })
    expect(links.map(item => item.tagId).sort()).toEqual([old.id, imported.id].sort())
    expect(links.map(item => item.tagId)).not.toContain('tag')
    expect((await db.setting.findUniqueOrThrow({ where: { key: 'tagBudgets' } })).valueJson)
      .toEqual({ [imported.id]: 25, [old.id]: 40 })
  })

  it('keeps staged files out of the unused library and refuses deletion until release', async () => {
    const { getLocalLogoLibrary, deleteLocalLogoFromLibrary } = await import('../../src/services/logo.service')
    const batch = Symbol('test')
    await storage.write('pending.png', Buffer.from('pending'), batch)
    expect((await getLocalLogoLibrary()).map(x => x.filename)).not.toContain('pending.png')
    await expect(deleteLocalLogoFromLibrary('pending.png')).rejects.toThrow()
    storage.release(batch)
    expect((await getLocalLogoLibrary()).map(x => x.filename)).toContain('pending.png')
    await expect(deleteLocalLogoFromLibrary('pending.png')).resolves.toMatchObject({ deleted: true })
    await expect(storage.write('old.png', Buffer.from('collision'))).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(join(logos, 'old.png'), 'utf8')).toBe('original')
  })

  it('does not duplicate files on repeated append or keep a file from a failed import', async () => {
    await restore('append')
    const result = await snapshot()
    const repeated = await restore('append')
    expect(repeated).toMatchObject({ importedLogos: 0, skippedPaymentRecords: 1, skippedSubscriptions: 1 })
    expect(await snapshot()).toEqual(result)
    const withDuplicatePlan = archive()
    withDuplicatePlan.data.subscriptions[0].id = 'conflicting'
    withDuplicatePlan.data.paymentRecords = []
    withDuplicatePlan.assets.logos[0].referencedBySubscriptionIds = ['conflicting']
    await expect(restore('append', withDuplicatePlan)).rejects.toThrow()
    expect(await snapshot()).toEqual(result)
  })
})
