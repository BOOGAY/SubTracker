type Usage = { status: string; ratio: number | null; spent: number; name: string }

// An explicit zero limit can be exceeded but has no meaningful percentage.
// Keep breached limits ahead of warnings when selecting a short list.
export function compareBudgetUsage(a: Usage, b: Usage) {
  return Number(b.status === 'over') - Number(a.status === 'over') ||
    (b.ratio ?? -1) - (a.ratio ?? -1) ||
    b.spent - a.spent ||
    a.name.localeCompare(b.name, 'zh-CN')
}
