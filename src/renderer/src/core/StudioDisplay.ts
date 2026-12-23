/** Recent entries use local time. Never expose file paths as a fallback. */
export function recentDate(value: string | number): string {
  const d = new Date(value)
  if (!Number.isFinite(d.getTime())) return '—'
  const pad = (x: number) => String(x).padStart(2, '0')
  return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '  ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** Mark subsecond ticks without repeating the same MM:SS label. */
export function rulerTick(seconds: number, step: number): string {
  const ticks = Math.round(Math.max(0, seconds) * 100)
  const pad = (x: number) => String(x).padStart(2, '0')
  const time = pad(Math.floor(ticks / 6000)) + ':' + pad(Math.floor(ticks / 100) % 60)
  return step < 1 ? time + '.' + pad(ticks % 100) : time
}
