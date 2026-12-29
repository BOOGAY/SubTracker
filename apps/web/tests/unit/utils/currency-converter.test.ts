import { describe, expect, it } from 'vitest'
import { conversionRate, swapCurrencyPair } from '@/utils/currency-converter'
import { buildCurrencyOptions, isRecordCurrency } from '@/utils/currency'

describe('currency converter utils', () => {
  const snapshot = { baseCurrency: 'CNY', rates: { EUR: 0.125, JPY: 20 } }

  it('requires real rates for both sides and recognizes an implicit base', () => {
    expect(conversionRate('USD', 'CNY', undefined)).toBeNull()
    expect(conversionRate('USD', 'CNY', snapshot)).toBeNull()
    expect(conversionRate('EUR', 'USD', snapshot)).toBeNull()
    expect(conversionRate('EUR', 'CNY', snapshot)).toBe(8)
    expect(conversionRate('CNY', 'EUR', snapshot)).toBe(0.125)
    expect(conversionRate('eur', 'JPY', snapshot)).toBe(160)
    expect(conversionRate('USD', 'USD', undefined)).toBe(1)
  })

  it.each([0, -1, Infinity, NaN, Number.MIN_VALUE])('does not show an unsafe quote %s', USD => {
    expect(conversionRate('USD', 'CNY', { ...snapshot, rates: { USD } })).toBeNull()
  })

  it('keeps custom currency codes selectable without passing them to Intl.DisplayNames', () => {
    expect(buildCurrencyOptions(['USDT'])).toEqual([{ value: 'USDT', label: 'USDT' }])
    expect(['USDT', 'USD', 'CNY', '12X'].filter(isRecordCurrency)).toEqual(['USD', 'CNY'])
  })

  it('swaps source and target currencies', () => {
    expect(
      swapCurrencyPair({
        sourceCurrency: 'USD',
        targetCurrency: 'CNY'
      })
    ).toEqual({
      sourceCurrency: 'CNY',
      targetCurrency: 'USD'
    })
  })
})
