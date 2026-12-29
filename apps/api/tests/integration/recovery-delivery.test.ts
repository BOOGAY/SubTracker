import Fastify from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTempDatabase } from './temp-database'

const { db, initialize, dispose } = createTempDatabase()
const app = Fastify()
const send = vi.fn()
const success = [{ channel: 'apprise', status: 'success' }]
const challengeKey = 'authForgotPasswordChallenge'
let request: typeof import('../../src/services/forgot-password.service').requestForgotPasswordChallenge
let settings: typeof import('../../src/services/settings.service')

beforeAll(async () => {
  await initialize()
  vi.doMock('../../src/db', () => ({ prisma: db }))
  vi.doMock('../../src/services/apprise-notification.service', () => ({ syncAppriseConfig: vi.fn() }))
  vi.doMock('../../src/services/channel-notification.service', async original => ({
    ...await original<typeof import('../../src/services/channel-notification.service')>(),
    sendForgotPasswordVerificationCode: send
  }))
  settings = await import('../../src/services/settings.service')
  request = (await import('../../src/services/forgot-password.service')).requestForgotPasswordChallenge
  const { settingsRoutes } = await import('../../src/routes/settings')
  await settingsRoutes(app)
}, 30000)

afterAll(async () => {
  await app.close()
  await dispose()
  vi.doUnmock('../../src/db')
  vi.doUnmock('../../src/services/apprise-notification.service')
  vi.doUnmock('../../src/services/channel-notification.service')
})

function apprise(name: string) {
  return {
    apiBaseUrl: 'https://fixture.invalid',
    key: 'example',
    targets: [{ id: name, name, url: 'mailto://' + name + '@example.invalid', enabled: true }]
  }
}

async function save(payload: object) {
  const result = await app.inject({ method: 'PATCH', url: '/settings', payload })
  expect(result.statusCode).toBe(200)
}

beforeEach(async () => {
  await db.setting.deleteMany()
  await settings.setSetting('authCredentials', { username: 'demo', passwordSalt: 'fixture', passwordHash: 'fixture' })
  send.mockReset().mockResolvedValue(success)
  await save({ appriseNotificationsEnabled: true, appriseConfig: apprise('first'), forgotPasswordEnabled: true })
})

async function holdFirst() {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  send.mockImplementationOnce(async () => {
    await gate
    return success
  })
  const pending = request('demo', '127.0.0.1')
  await vi.waitFor(() => expect(send.mock.calls.length).toBe(1))
  return { pending, release }
}

describe('recovery notification dispatch with isolated SQLite and simulated targets', () => {
  it.each(['last channel', 'destination', 'switch'])('does not publish if the %s changes during delivery', async change => {
    const first = await holdFirst()
    try {
      if (change === 'last channel') await save({ appriseNotificationsEnabled: false })
      else if (change === 'destination') await save({ appriseConfig: apprise('replacement') })
      else await save({ forgotPasswordEnabled: false })
    } finally {
      first.release()
    }
    expect((await first.pending).ok).toBe(false)
    expect(await settings.getSetting(challengeKey, null)).toBeNull()
  })

  it('accepts a delivery across unrelated saves and counts both requests', async () => {
    const first = await holdFirst()
    const other = request('demo', '127.0.0.1')
    try {
      await save({ monthlyBudgetBase: 22 })
      await vi.waitFor(async () => {
        expect(await settings.getSetting('authForgotPasswordIpRequest:127.0.0.1', null)).toMatchObject({ count: 2 })
      })
    } finally {
      first.release()
    }
    expect((await first.pending).ok).toBe(true)
    expect((await other).ok).toBe(true)
    expect(send.mock.calls.length).toBe(1)
    expect(await settings.getSetting(challengeKey, null)).toMatchObject({ username: 'demo' })
  })

  it('lets a new destination receive its own request while an older notification is still pending', async () => {
    const first = await holdFirst()
    let second: ReturnType<typeof request> | undefined
    try {
      await save({ appriseConfig: apprise('next') })
      second = request('demo', '::1')
      await vi.waitFor(() => expect(send.mock.calls.length).toBe(2))
      expect((await second).ok).toBe(true)
    } finally {
      first.release()
      await Promise.allSettled([first.pending, second])
    }
    expect((await first.pending).ok).toBe(false)
    expect(await settings.getSetting(challengeKey, null)).toMatchObject({ username: 'demo' })
  })
})
