import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const transport = vi.fn<typeof fetch>()
const message = { title: 'test', text: 'fixture' }
const history: string[] = []
let settings: typeof import('../../src/services/settings.service')
let channels: typeof import('../../src/services/channel-notification.service')
let apprise: typeof import('../../src/services/apprise-notification.service')

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.stubGlobal('fetch', transport)
  settings = await import('../../src/services/settings.service')
  channels = await import('../../src/services/channel-notification.service')
  apprise = await import('../../src/services/apprise-notification.service')
  const { settingsRoutes } = await import('../../src/routes/settings')
  await settingsRoutes(app)
}, 30000)

function config(name: string) {
  return {
    apiBaseUrl: 'https://apprise.example.com', key: 'stable', ignoreSsl: false,
    targets: [{ id: 'target', name: 'recipient', url: 'mailto://' + name + '@example.com', enabled: true }],
    lastSyncStatus: 'synced' as const, lastSyncAt: null, lastSyncError: null
  }
}

async function save(data: Record<string, unknown>) {
  const result = await app.inject({ method: 'PATCH', url: '/settings', payload: data })
  expect(result.statusCode, result.body).toBe(200)
  return result.json().data
}

function blockNext(status = 200) {
  let release!: () => void
  let started!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const ready = new Promise<void>(resolve => { started = resolve })
  transport.mockImplementationOnce(async input => {
    history.push(new URL(String(input)).pathname)
    started()
    await wait
    return new Response(null, { status })
  })
  return { ready, release }
}

beforeEach(async () => {
  await db.setting.deleteMany()
  await settings.setSetting('appriseNotificationsEnabled', true)
  await settings.setSetting('appriseConfig', config('first'))
  history.length = 0
  transport.mockReset().mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/add/stable') {
      const body = JSON.parse(String(init?.body))
      history.push(body.config.includes('first@example.com') ? 'add-first' : 'add-second')
    } else {
      history.push(path)
    }
    return new Response('{}', { status: 200 })
  })
})

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.doUnmock('../../src/db')
  await app.close()
  await dispose()
})

describe('Apprise saved recipient changes', () => {
  it('blocks a stale password recovery delivery after another channel delayed it', async () => {
    await settings.setSetting('emailNotificationsEnabled', true)
    await settings.setSetting('emailProvider', 'resend')
    await settings.setSetting('resendConfig', {
      apiBaseUrl: 'https://mail.example.com/emails', apiKey: 'fixture',
      from: 'from@example.com', to: 'to@example.com'
    })
    await settings.setSetting('appriseConfig', { ...config('first'), lastSyncStatus: 'failed' })
    const gate = blockNext()
    const pending = channels.sendForgotPasswordVerificationCode({
      username: 'test', code: 'fixture', expiresInMinutes: 1
    }, { locale: 'en-US' })
    await gate.ready
    try {
      expect((await save({ appriseConfig: config('second') })).appriseConfig.lastSyncStatus).toBe('synced')
    } finally {
      gate.release()
    }
    const results = await pending
    expect(history).toEqual(['/emails', 'add-second'])
    expect(results.find(item => item.channel === 'apprise')?.status).toBe('failed')
  })

  it('does not re-add or retry a disabled target when notify returns 204', async () => {
    const gate = blockNext(204)
    const pending = apprise.sendAppriseWithConfig(message, config('first'))
    await gate.ready
    try {
      await save({ appriseNotificationsEnabled: false })
    } finally {
      gate.release()
    }
    await expect(pending).rejects.toThrow()
    expect(history).toEqual(['/notify/stable'])
  })

  it('waits for an in-flight add, skips its obsolete notify and synchronizes the replacement last', async () => {
    await settings.setSetting('appriseConfig', { ...config('first'), lastSyncStatus: 'failed' })
    const gate = blockNext()
    const pending = apprise.sendAppriseWithConfig(message, config('first'), { syncBeforeSend: true })
    await gate.ready
    const replacement = save({ appriseConfig: config('second') })
    try {
      await vi.waitFor(async () => {
        expect((await settings.getAppSettings()).appriseConfig.targets[0]?.url).toBe('mailto://second@example.com')
      })
      expect(history).toEqual(['/add/stable'])
    } finally {
      gate.release()
      await Promise.allSettled([pending, replacement])
    }
    await expect(pending).rejects.toThrow()
    expect((await replacement).appriseConfig.lastSyncStatus).toBe('synced')
    expect(history).toEqual(['/add/stable', 'add-second'])
  })

  it('uses the sync that finishes while a notification is queued, even after an idle snapshot', async () => {
    const gate = blockNext()
    const saving = save({ appriseConfig: config('second') })
    await gate.ready
    const { appriseConfig } = await settings.getAppSettings()
    expect(appriseConfig.lastSyncStatus).toBe('idle')
    const pending = apprise.sendAppriseWithConfig(message, appriseConfig, { syncBeforeSend: true })
    gate.release()
    await Promise.all([saving, pending])
    expect(history).toEqual(['/add/stable', '/notify/stable'])
  })

  it('reports the committed settings as idle when only the sync status update fails', async () => {
    await db.$executeRaw`CREATE TRIGGER fail_status BEFORE UPDATE ON "Setting"
      WHEN NEW."key" = 'appriseConfig' AND json_extract(NEW."valueJson", '$.lastSyncStatus') = 'synced'
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`
    try {
      const result = await save({ appriseConfig: config('second'), monthlyBudgetBase: 23 })
      expect(result.monthlyBudgetBase).toBe(23)
      expect(result.appriseConfig.lastSyncStatus).toBe('idle')
      await apprise.sendAppriseWithConfig(message, config('second'))
      expect(history).toEqual(['add-second', 'add-second', '/notify/stable'])
    } finally {
      await db.$executeRaw`DROP TRIGGER fail_status`
    }
  })

  it('rechecks failed sync status even if the caller still holds a synced snapshot', async () => {
    await settings.setSetting('appriseConfig', { ...config('first'), lastSyncStatus: 'failed' })
    await apprise.sendAppriseWithConfig(message, config('first'))
    expect(history).toEqual(['add-first', '/notify/stable'])
  })

  it('allows one 204 recovery when the saved destination has not changed', async () => {
    transport.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await apprise.sendAppriseWithConfig(message, config('first'))
    expect(transport).toHaveBeenCalledTimes(3)
    expect(history).toEqual(['add-first', '/notify/stable'])
  })
})
