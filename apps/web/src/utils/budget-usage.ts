export function budgetBarPercentage(ratio: number | null) {
  return Math.min(100, Math.max(0, (ratio ?? 0) * 100))
}

// Keep the side of a warning threshold visible even if the displayed
// percentage rounds to that threshold.
export function formatBudgetUsage(ratio: number | null) {
  if (ratio == null || !Number.isFinite(ratio)) return '—'
  const rounded = Math.round(ratio * 10000) / 100
  if (rounded === 0 && ratio > 0) return '<0.01%'
  if (rounded === 80 && ratio < 0.8) return '<80%'
  if (rounded === 100 && ratio !== 1) return ratio > 1 ? '>100%' : '<100%'
  return rounded + '%'
}
