import dayjs from 'dayjs'
import type { ExchangeRateSnapshot } from '@prisma/client'
import { prisma } from '../db'
import { config } from '../config'
import { convertAmount } from '../utils/money'
import { getSetting } from './settings.service'
import { getMessage, DEFAULT_APP_LOCALE, type AppLocale, type ExchangeRateSnapshotDto } from '@subtracker/shared'

type ProviderResponse = {
  result?: string
  base_code?: string
  base?: string
  time_last_update_utc?: string
  rates: Record<string, number>
}

export class ExchangeRateProviderUnavailable extends Error {}

const pendingRefreshes = new Map<string, Promise<ExchangeRateSnapshot>>()

function validRates(rates: unknown, base: string): rates is Record<string, number> {
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) return false
  const pairs = Object.entries(rates)
  return pairs.some(([currency]) => currency !== base) && pairs.every(([currency, rate]) =>
    currency.length > 0 && currency.trim() === currency && currency === currency.toUpperCase()
    && Number.isFinite(rate) && rate > 0 && (currency !== base || rate === 1))
}

export async function getBaseCurrency(): Promise<string> {
  const baseCurrency = await getSetting('baseCurrency', config.baseCurrency)
  return String(baseCurrency).toUpperCase()
}

export async function getLatestSnapshot(baseCurrency?: string): Promise<ExchangeRateSnapshotDto> {
  const base = (baseCurrency ?? (await getBaseCurrency())).toUpperCase()
  let snapshot = await prisma.exchangeRateSnapshot.findUnique({ where: { baseCurrency: base } })

  if (!snapshot || !validRates(snapshot.ratesJson, base)) {
    snapshot = await refreshExchangeRates(base)
  }

  return snapshotDto(snapshot)
}

export function snapshotDto(snapshot: ExchangeRateSnapshot): ExchangeRateSnapshotDto {
  return {
    baseCurrency: snapshot.baseCurrency,
    rates: snapshot.ratesJson as Record<string, number>,
    fetchedAt: snapshot.fetchedAt.toISOString(),
    provider: snapshot.provider,
    providerUrl: config.exchangeRateUrl,
    isStale: snapshot.isStale
  }
}

export async function refreshExchangeRates(baseCurrency?: string, locale: AppLocale = DEFAULT_APP_LOCALE) {
  const base = (baseCurrency ?? (await getBaseCurrency())).toUpperCase()
  const pending = pendingRefreshes.get(base)
  if (pending) return pending
  const task = requestSnapshot(base, locale).finally(() => pendingRefreshes.delete(base))
  pendingRefreshes.set(base, task)
  return task
}

async function requestSnapshot(base: string, locale: AppLocale) {
  let rates: Record<string, number>
  try {
    const response = await fetch(`${config.exchangeRateUrl}/${base}`, { signal: AbortSignal.timeout(15000) })
    if (!response.ok) {
      throw new Error(`Rate provider failed with status ${response.status}`)
    }

    const payload = (await response.json()) as ProviderResponse
    // Custom providers may omit the base. If declared, it must agree with
    // the requested currency before any snapshot can be replaced.
    const wrongBase = [payload.base, payload.base_code].some(code =>
      code !== undefined && (typeof code !== 'string' || code.toUpperCase() !== base))
    if (wrongBase || (payload.result !== undefined && payload.result !== 'success')
        || !validRates(payload.rates, base)) {
      throw new Error('Invalid exchange-rate response')
    }
    rates = payload.rates
  } catch {
    const existing = await prisma.exchangeRateSnapshot.findUnique({ where: { baseCurrency: base } })
    if (!existing || !validRates(existing.ratesJson, base)) {
      throw new ExchangeRateProviderUnavailable(getMessage(locale, 'api.errors.exchangeRates.refreshFailed'))
    }
    return prisma.exchangeRateSnapshot.update({
      where: { baseCurrency: base },
      data: { isStale: true }
    })
  }
  const data = { ratesJson: rates, provider: config.exchangeRateProvider, fetchedAt: new Date(), isStale: false }
  return prisma.exchangeRateSnapshot.upsert({
    where: { baseCurrency: base },
    update: data,
    create: { baseCurrency: base, ...data }
  })
}

export async function ensureExchangeRates(baseCurrency?: string): Promise<ExchangeRateSnapshotDto> {
  const base = (baseCurrency ?? (await getBaseCurrency())).toUpperCase()
  const existing = await prisma.exchangeRateSnapshot.findUnique({ where: { baseCurrency: base } })

  if (existing && validRates(existing.ratesJson, base) && dayjs().diff(dayjs(existing.fetchedAt), 'hour') < 24) {
    return snapshotDto(existing)
  }
  return snapshotDto(await refreshExchangeRates(base))
}

export async function convertToBase(amount: number, sourceCurrency: string): Promise<number> {
  const snapshot = await ensureExchangeRates()
  return convertAmount(amount, sourceCurrency, snapshot.baseCurrency, snapshot.baseCurrency, snapshot.rates)
}
