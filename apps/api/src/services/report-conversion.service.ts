import { tryConvertAmount } from '../utils/money'
import { ensureExchangeRates, ExchangeRateProviderUnavailable } from './exchange-rate.service'

type Amount = { currency: string; amount: number }

// Reports can still show dates, counts and original amounts when the
// provider is offline. Never turn an unknown conversion into a zero cost.
export async function prepareReportConversion(baseCurrency: string, items: readonly Amount[]) {
  const needsRate = (item: Amount) => item.amount !== 0 && item.currency.toUpperCase() !== baseCurrency
  let rates: Record<string, number> = {}
  let isStale = false
  if (items.some(needsRate)) {
    try {
      const snapshot = await ensureExchangeRates(baseCurrency)
      rates = snapshot.rates
      isStale = snapshot.isStale
    } catch (error) {
      if (!(error instanceof ExchangeRateProviderUnavailable)) throw error
    }
  }

  return {
    convert(item: Amount) {
      return item.amount === 0 ? 0 : tryConvertAmount(item.amount, item.currency, baseCurrency, baseCurrency, rates)
    },
    usesStaleRate(item: Amount) {
      return isStale && needsRate(item) && rates[item.currency.toUpperCase()] > 0
    }
  }
}
