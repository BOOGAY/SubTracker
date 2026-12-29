import { createHash, randomInt } from 'node:crypto'
import type { AppLocale } from '@subtracker/shared'
import { getNotificationChannelSettings, getSetting, setSetting } from './settings.service'
import { prisma } from '../db'
import { CREDENTIALS_KEY, getStoredCredentials, resetPasswordForStoredUsername } from './auth.service'
import { sameRecoveryDestinations, sendForgotPasswordVerificationCode } from './channel-notification.service'
import { hasEnabledAppriseTargets } from './apprise-config.service'

const FORGOT_PASSWORD_CHALLENGE_KEY = 'authForgotPasswordChallenge'
const FORGOT_PASSWORD_IP_REQUEST_PREFIX = 'authForgotPasswordIpRequest'
const FORGOT_PASSWORD_IP_RESET_PREFIX = 'authForgotPasswordIpReset'
const REQUEST_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const REQUEST_RATE_LIMIT_MAX = 3
const RESET_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RESET_RATE_LIMIT_MAX = 5
const CHALLENGE_TTL_MS = 10 * 60 * 1000
const CHALLENGE_MAX_ATTEMPTS = 5
const REQUEST_COOLDOWN_MS = 60 * 1000

type StoredForgotPasswordChallenge = {
  username: string
  codeHash: string
  expiresAt: number
  attemptsRemaining: number
  requestedAt: number
}

type StoredRateLimitRecord = {
  count: number
  windowStartedAt: number
}

type ForgotPasswordError = {
  status: number
  code: string
  message: string
  retryAfterSeconds?: number
  messageParams?: Record<string, string | number | boolean | null | undefined>
}

type ForgotPasswordFailure = {
  ok: false
  error: ForgotPasswordError
}

type ForgotPasswordRequestResult =
  | {
      ok: true
      accepted: true
    }
  | ForgotPasswordFailure

type ForgotPasswordResetResult =
  | {
      ok: true
      result: NonNullable<Awaited<ReturnType<typeof resetPasswordForStoredUsername>>>
    }
  | ForgotPasswordFailure

function hashVerificationCode(code: string) {
  return createHash('sha256').update(code).digest('hex')
}

function buildRateLimitKey(prefix: string, remoteAddress: string) {
  return `${prefix}:${remoteAddress || 'unknown'}`
}

// Only serialize the read-modify-write of the same counter. A slow delivery
// must not hold the counter or exempt a second request from the limit.
const counters = new Map<string, Promise<number | null>>()

async function consumeRateLimit(prefix: string, remoteAddress: string, max: number, windowMs: number) {
  const key = buildRateLimitKey(prefix, remoteAddress)
  const previous = counters.get(key)
  const update = () => updateCounter(key, max, windowMs)
  const current = previous ? previous.then(update, update) : update()
  counters.set(key, current)
  try {
    return await current
  } finally {
    if (counters.get(key) === current) counters.delete(key)
  }
}

async function updateCounter(key: string, max: number, windowMs: number) {
  const now = Date.now()
  const existing = await getSetting<StoredRateLimitRecord | null>(key, null)

  if (!existing || now - existing.windowStartedAt >= windowMs) {
    await setSetting(key, {
      count: 1,
      windowStartedAt: now
    })
    return null
  }

  if (existing.count >= max) {
    return Math.max(1, Math.ceil((existing.windowStartedAt + windowMs - now) / 1000))
  }

  await setSetting(key, {
    count: existing.count + 1,
    windowStartedAt: existing.windowStartedAt
  })
  return null
}

async function recoveryChannels() {
  const featureEnabled = await getSetting('forgotPasswordEnabled', false)
  if (!featureEnabled) {
    return null
  }

  const settings = await getNotificationChannelSettings()
  return Boolean(
    settings.emailNotificationsEnabled ||
      settings.pushplusNotificationsEnabled ||
      settings.telegramNotificationsEnabled ||
      settings.serverchanNotificationsEnabled ||
      settings.gotifyNotificationsEnabled ||
      settings.barkNotificationsEnabled ||
      settings.notifyxNotificationsEnabled ||
      (settings.appriseNotificationsEnabled && hasEnabledAppriseTargets(settings.appriseConfig))
  ) ? settings : null
}

export async function isForgotPasswordEnabled() {
  return Boolean(await recoveryChannels())
}

function generateVerificationCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

async function getStoredChallenge() {
  const challenge = await getSetting<StoredForgotPasswordChallenge | null>(FORGOT_PASSWORD_CHALLENGE_KEY, null)
  if (!challenge) return null

  if (challenge.expiresAt < Date.now()) {
    await clearForgotPasswordChallenge()
    return null
  }

  return challenge
}

export async function clearForgotPasswordChallenge() {
  await setSetting(FORGOT_PASSWORD_CHALLENGE_KEY, null)
}

type DeliverySnapshot = {
  username: string
  passwordSalt: string
  channels: Awaited<ReturnType<typeof getNotificationChannelSettings>>
  startedAt: number
  sequence: number
}
let requestSequence = 0
const deliveries = new Map<string, { snapshot: DeliverySnapshot; result: Promise<ForgotPasswordRequestResult> }>()

function deliveryFailure(): ForgotPasswordFailure {
  return {
    ok: false,
    error: {
      status: 400,
      code: 'forgot_password_delivery_failed',
      message: 'api.errors.auth.forgotPasswordDeliveryFailed'
    }
  }
}

export async function requestForgotPasswordChallenge(
  username: string,
  remoteAddress: string,
  locale?: AppLocale
): Promise<ForgotPasswordRequestResult> {
  const sequence = ++requestSequence
  const channels = await recoveryChannels()
  if (!channels) {
    return {
      ok: false as const,
      error: {
        status: 403,
        code: 'forgot_password_disabled',
        message: 'api.errors.auth.forgotPasswordDisabled'
      } satisfies ForgotPasswordError
    }
  }

  const retryAfterSeconds = await consumeRateLimit(
    FORGOT_PASSWORD_IP_REQUEST_PREFIX,
    remoteAddress,
    REQUEST_RATE_LIMIT_MAX,
    REQUEST_RATE_LIMIT_WINDOW_MS
  )

  if (retryAfterSeconds) {
    return {
      ok: false as const,
      error: {
        status: 429,
        code: 'forgot_password_request_rate_limited',
        message: 'api.errors.auth.forgotPasswordRequestRateLimited',
        retryAfterSeconds
      } satisfies ForgotPasswordError
    }
  }

  const credentials = await getStoredCredentials()
  if (credentials.username !== username.trim()) {
    return {
      ok: true as const,
      accepted: true
    }
  }

  const active = deliveries.get(credentials.username)
  const startedAt = Date.now()
  if (active && startedAt - active.snapshot.startedAt < REQUEST_COOLDOWN_MS &&
      credentials.passwordSalt === active.snapshot.passwordSalt &&
      sameRecoveryDestinations(active.snapshot.channels, channels, 'queued')) return active.result

  // Counter updates for different addresses may finish in reverse order.
  if (active && active.snapshot.sequence > sequence) return deliveryFailure()
  const snapshot = { username: credentials.username, passwordSalt: credentials.passwordSalt, channels, startedAt, sequence }
  const result = deliverChallenge(snapshot, locale)
  deliveries.set(credentials.username, { snapshot, result })
  try {
    return await result
  } finally {
    if (deliveries.get(credentials.username)?.snapshot === snapshot) deliveries.delete(credentials.username)
  }
}

async function deliverChallenge(
  credentials: DeliverySnapshot,
  locale?: AppLocale
): Promise<ForgotPasswordRequestResult> {
  const existingChallenge = await getStoredChallenge()
  if (existingChallenge && existingChallenge.username === credentials.username) {
    const remainingCooldownMs = existingChallenge.requestedAt + REQUEST_COOLDOWN_MS - Date.now()
    if (remainingCooldownMs > 0) {
      return {
        ok: false as const,
        error: {
          status: 429,
          code: 'forgot_password_request_cooldown',
          message: 'api.errors.auth.forgotPasswordRequestCooldown',
          retryAfterSeconds: Math.max(1, Math.ceil(remainingCooldownMs / 1000))
        } satisfies ForgotPasswordError
      }
    }
  }

  if (deliveries.get(credentials.username)?.snapshot !== credentials) return deliveryFailure()
  const code = generateVerificationCode()
  const dispatchResults = await sendForgotPasswordVerificationCode({
    username: credentials.username,
    code,
    expiresInMinutes: CHALLENGE_TTL_MS / 60_000
  }, { locale }, credentials.channels)

  // Recheck the recipient and account in the transaction that publishes the
  // result. No channel operation runs inside the write transaction.
  const delivered = dispatchResults.some(item => item.status === 'success')
  const published = delivered && await prisma.$transaction(async tx => {
    const enabled = await getSetting('forgotPasswordEnabled', false, tx)
    if (!enabled) return false
    const account = await getSetting<{ username: string; passwordSalt: string } | null>(CREDENTIALS_KEY, null, tx)
    if (!account || account.username !== credentials.username || account.passwordSalt !== credentials.passwordSalt) return false
    const channels = await getNotificationChannelSettings(tx)
    if (deliveries.get(credentials.username)?.snapshot !== credentials ||
        !sameRecoveryDestinations(credentials.channels, channels, 'delivered')) return false

    const now = Date.now()
    await setSetting(FORGOT_PASSWORD_CHALLENGE_KEY, {
      username: credentials.username,
      codeHash: hashVerificationCode(code),
      expiresAt: now + CHALLENGE_TTL_MS,
      attemptsRemaining: CHALLENGE_MAX_ATTEMPTS,
      requestedAt: now
    } satisfies StoredForgotPasswordChallenge, tx)
    return true
  })

  if (!published) return deliveryFailure()

  return {
    ok: true as const,
    accepted: true
  }
}

export async function resetPasswordWithForgotPasswordCode(input: {
  username: string
  code: string
  newPassword: string
  remoteAddress: string
}): Promise<ForgotPasswordResetResult> {
  if (!(await isForgotPasswordEnabled())) {
    return {
      ok: false as const,
      error: {
        status: 403,
        code: 'forgot_password_disabled',
        message: 'api.errors.auth.forgotPasswordDisabled'
      } satisfies ForgotPasswordError
    }
  }

  const retryAfterSeconds = await consumeRateLimit(
    FORGOT_PASSWORD_IP_RESET_PREFIX,
    input.remoteAddress,
    RESET_RATE_LIMIT_MAX,
    RESET_RATE_LIMIT_WINDOW_MS
  )

  if (retryAfterSeconds) {
    return {
      ok: false as const,
      error: {
        status: 429,
        code: 'forgot_password_reset_rate_limited',
        message: 'api.errors.auth.forgotPasswordResetRateLimited',
        retryAfterSeconds
      } satisfies ForgotPasswordError
    }
  }

  const credentials = await getStoredCredentials()
  const challenge = await getStoredChallenge()

  if (!challenge || challenge.username !== credentials.username || credentials.username !== input.username.trim()) {
    return {
      ok: false as const,
      error: {
        status: 400,
        code: 'forgot_password_challenge_not_found',
        message: 'api.errors.auth.forgotPasswordChallengeNotFound'
      } satisfies ForgotPasswordError
    }
  }

  if (challenge.attemptsRemaining <= 0) {
    await clearForgotPasswordChallenge()
    return {
      ok: false as const,
      error: {
        status: 400,
        code: 'forgot_password_attempts_exhausted',
        message: 'api.errors.auth.forgotPasswordAttemptsExhausted'
      } satisfies ForgotPasswordError
    }
  }

  if (hashVerificationCode(input.code) !== challenge.codeHash) {
    const nextAttempts = challenge.attemptsRemaining - 1
    if (nextAttempts <= 0) {
      await clearForgotPasswordChallenge()
    } else {
      await setSetting(FORGOT_PASSWORD_CHALLENGE_KEY, {
        ...challenge,
        attemptsRemaining: nextAttempts
      } satisfies StoredForgotPasswordChallenge)
    }

    return {
      ok: false as const,
      error: {
        status: 400,
        code: 'forgot_password_code_invalid',
        message:
          nextAttempts > 0
            ? 'api.errors.auth.forgotPasswordCodeInvalidWithAttempts'
            : 'api.errors.auth.forgotPasswordCodeInvalid',
        messageParams:
          nextAttempts > 0
            ? {
                attempts: nextAttempts
              }
            : undefined
      } satisfies ForgotPasswordError
    }
  }

  const authResult = await resetPasswordForStoredUsername(credentials.username, input.newPassword)
  if (!authResult) {
    return {
      ok: false as const,
      error: {
        status: 400,
        code: 'forgot_password_reset_failed',
        message: 'api.errors.auth.forgotPasswordResetFailed'
      } satisfies ForgotPasswordError
    }
  }

  await clearForgotPasswordChallenge()

  return {
    ok: true as const,
    result: authResult
  }
}
