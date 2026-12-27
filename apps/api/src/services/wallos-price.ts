import { getMessage, type AppLocale } from '@subtracker/shared'

const codes = new Set(Intl.supportedValuesOf('currency'))
const aliases = new Map([
  ['RMB', 'CNY'], ['YUAN', 'CNY'], ['YEN', 'JPY'], ['DOLLAR', 'USD'], ['DOLLARS', 'USD'],
  ['HK$', 'HKD'], ['US$', 'USD'], ['CA$', 'CAD'], ['A$', 'AUD'], ['NT$', 'TWD'], ['S$', 'SGD'],
  ['€', 'EUR'], ['£', 'GBP'], ['₹', 'INR'], ['₩', 'KRW'], ['₽', 'RUB']
])
const dollarCodes = new Set(['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'TWD', 'SGD', 'MXN'])

function parseAmount(raw: string) {
  // Wallos exports can contain either decimal separator. Only remove separators
  // that form complete thousands groups, never digits from a second amount.
  let value: string
  if (/^\d+(?:\.\d+)?$/.test(raw)) value = raw
  else if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) value = raw.replaceAll(',', '')
  else if (/^\d+,\d+$/.test(raw)) value = raw.replace(',', '.')
  else if (/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) value = raw.replaceAll('.', '').replace(',', '.')
  else if (/^[1-9]\d{0,2}(?: \d{3})+(?:[.,]\d+)?$/.test(raw)) value = raw.replaceAll(' ', '').replace(',', '.')
  else return null
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount > Number.MAX_SAFE_INTEGER) return null
  // Reject amounts whose significant decimal digits the storage type cannot
  // represent. This also catches cent changes below MAX_SAFE_INTEGER.
  const [integer, decimal = ''] = value.split('.')
  const fraction = decimal.replace(/0+$/, '')
  const normalized = integer.replace(/^0+(?=\d)/, '') + (fraction ? '.' + fraction : '')
  return String(amount) === normalized ? amount : null
}

function resolveCurrency(prefix: string, suffix: string, baseCurrency: string) {
  const parts = [prefix, suffix].join(' ').toUpperCase().trim()
  if (!parts) return { currency: baseCurrency, warning: 'priceCurrencyMissing' } as const
  const tokens = parts.match(/[A-Z]+\$?|[^\s]/g) ?? []
  const explicit = new Set<string>()
  const ambiguous = new Set<string>()
  for (const token of tokens) {
    if (token === '¥' || token === '￥' || token === '$') {
      ambiguous.add(token)
    } else if (aliases.has(token)) {
      explicit.add(aliases.get(token)!)
    } else if (codes.has(token)) {
      explicit.add(token)
    } else if (token.endsWith('$') && dollarCodes.has(token.slice(0, -1))) {
      explicit.add(token.slice(0, -1))
    } else return null
  }
  if (explicit.size > 1 || ambiguous.size > 1) return null
  const [currency] = explicit
  const [symbol] = ambiguous
  if (currency) {
    if (symbol === '$' && !dollarCodes.has(currency)) return null
    if (symbol && symbol !== '$' && currency !== 'JPY' && currency !== 'CNY') return null
    return { currency, warning: null }
  }
  if (symbol === '$') return { currency: 'USD', warning: 'priceCurrencyAmbiguousUsd' } as const
  if (symbol === '￥') return { currency: 'JPY', warning: 'priceCurrencyAmbiguousJpy' } as const
  return { currency: 'CNY', warning: 'priceCurrencyAmbiguousCny' } as const
}

export function parseWallosPrice(input: unknown, baseCurrency: string, locale: AppLocale) {
  if (input != null && typeof input !== 'number' && typeof input !== 'string') return null
  const text = String(input ?? '').trim()
  if (!text) {
    const warning = getMessage(locale, 'api.errors.wallosWarnings.priceEmptyFallback', { currency: baseCurrency })
    return { amount: 0, currency: baseCurrency, warning }
  }
  const match = /^([^\d.,]*)([\d.,][\d., ]*)([^\d.,]*)$/.exec(text.replace(/[\u00a0\u202f]/g, ' '))
  if (!match) return null
  const amount = parseAmount(match[2].trim())
  const resolved = resolveCurrency(match[1], match[3], baseCurrency)
  if (amount == null || !resolved || !codes.has(resolved.currency)) return null
  const { currency, warning } = resolved
  return {
    amount,
    currency,
    warning: warning ? getMessage(locale, 'api.errors.wallosWarnings.' + warning, { text, currency }) : null
  }
}

export function parseWallosDbPrice(input: unknown, code: string | null, baseCurrency: string, locale: AppLocale) {
  if (code != null && typeof code !== 'string') return null
  const currency = code?.trim().toUpperCase() || baseCurrency
  const amount = typeof input === 'number' ? input : typeof input === 'string' ? parseAmount(input.trim()) : null
  if (amount == null || amount < 0 || !Number.isFinite(amount) || amount > Number.MAX_SAFE_INTEGER || !codes.has(currency)) return null
  return {
    amount,
    currency,
    warning: code?.trim() ? null : getMessage(locale, 'api.errors.wallosWarnings.priceCurrencyMissing', { text: String(input), currency })
  }
}
