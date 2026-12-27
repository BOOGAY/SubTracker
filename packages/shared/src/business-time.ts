const clocks = new Map<string, Intl.DateTimeFormat>()

export function businessClock(zone: string) {
  const cached = clocks.get(zone)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, calendar: 'iso8601', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  })
  if (clocks.size >= 64) clocks.delete(clocks.keys().next().value!)
  clocks.set(zone, formatter)
  return formatter
}

// Encode the configured clock's fields as a UTC number for calendar arithmetic
// only. Passing a wall time through the host's Date parser loses skipped hours.
export function businessWallTime(instant: number, formatter: Intl.DateTimeFormat) {
  if (!Number.isFinite(instant)) return NaN
  const fields: Record<string, number> = {}
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value)
  }
  const time = new Date(0)
  time.setUTCFullYear(fields.year, fields.month - 1, fields.day)
  time.setUTCHours(fields.hour, fields.minute, fields.second)
  return time.getTime()
}
