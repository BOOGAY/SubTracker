import currencyNameMap from '@/data/currency-names.zh-CN.json'
import { getAppLocale } from '@/locales'

export function getCurrencyLabel(code: string) {
  const upper = code.toUpperCase()
  const locale = getAppLocale()
  if (isRecordCurrency(upper) && typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    const displayNames = new Intl.DisplayNames([locale], { type: 'currency' })
    const localizedName = displayNames.of(upper)
    if (localizedName && localizedName !== upper) {
      return `${localizedName} (${upper})`
    }
  }

  const name = (currencyNameMap as Record<string, string>)[upper]
  return name ? `${name} (${upper})` : upper
}

export function buildCurrencyOptions(currencies: string[]) {
  return currencies.map((currency) => ({
    label: getCurrencyLabel(currency),
    value: currency
  }))
}

// Providers may publish additional converter-only codes such as USDT.
// Settings and subscription records require a three-letter currency.
export function isRecordCurrency(code: string) {
  return /^[A-Z]{3}$/.test(code)
}
