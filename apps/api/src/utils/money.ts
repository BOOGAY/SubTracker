export function roundMoney(value: number): number {
  return Number(value.toFixed(2))
}

export function convertAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  baseCurrency: string,
  rates: Record<string, number>
): number {
  const result = tryConvertAmount(amount, fromCurrency, toCurrency, baseCurrency, rates)
  if (result === null) {
    throw new Error(`Unsupported currency conversion: ${fromCurrency.toUpperCase()} -> ${toCurrency.toUpperCase()}`)
  }
  return result
}

/** Missing or unsafe quotes cannot be recorded as zero or as a 1:1 exchange. */
export function tryConvertAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  baseCurrency: string,
  rates: Record<string, number>
): number | null {
  const from = fromCurrency.toUpperCase()
  const to = toCurrency.toUpperCase()
  const base = baseCurrency.toUpperCase()

  if (!Number.isFinite(amount)) return null
  if (from === to) return roundMoney(amount)

  const fromRate = from === base ? 1 : rates[from]
  const toRate = to === base ? 1 : rates[to]
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) return null

  const inBase = amount / fromRate
  const converted = inBase * toRate
  return Number.isFinite(converted) ? roundMoney(converted) : null
}
