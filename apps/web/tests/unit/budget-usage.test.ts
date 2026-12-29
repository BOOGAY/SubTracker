import { describe, expect, it } from 'vitest'
import { budgetBarPercentage, formatBudgetUsage } from '@/utils/budget-usage'

describe('budget usage at the configured boundaries', () => {
  it.each([
    [0, '0%'], [0.000001, '<0.01%'], [0.79999, '<80%'], [0.8, '80%'],
    [0.99999, '<100%'], [1, '100%'], [1.00001, '>100%'], [1.2522, '125.22%'],
    [null, '—']
  ] as const)('reports %s as %s', (ratio, label) => {
    expect(formatBudgetUsage(ratio)).toBe(label)
  })

  it('caps only the progress bar for an exceeded budget', () => {
    expect(budgetBarPercentage(2.25)).toBe(100)
    expect(formatBudgetUsage(2.25)).toBe('225%')
    expect(budgetBarPercentage(0.5)).toBe(50)
  })
})
