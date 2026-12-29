import type { ExchangeRateSnapshotDto } from '@subtracker/shared'

export function conversionRate(
  source: string, target: string,
  snapshot: Pick<ExchangeRateSnapshotDto, 'baseCurrency' | 'rates'> | null | undefined
): number | null {
  const from = source.toUpperCase()
  const to = target.toUpperCase()
  if (from === to) return 1
  if (!snapshot) return null
  const { baseCurrency, rates } = snapshot
  const fromRate = from === baseCurrency ? 1 : rates[from]
  const toRate = to === baseCurrency ? 1 : rates[to]
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) return null
  const result = toRate / fromRate
  return Number.isFinite(result) && result > 0 ? result : null
}

export function swapCurrencyPair(pair: { sourceCurrency: string; targetCurrency: string }) {
  return {
    sourceCurrency: pair.targetCurrency,
    targetCurrency: pair.sourceCurrency
  }
}
