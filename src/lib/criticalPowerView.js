// Display helpers for the CP / W′ panel (src/components/CriticalPowerPanel.js).

/** 180 -> "3 min", 90 -> "1:30", 45 -> "45 s". */
export function formatDuration(sec) {
  const s = Math.round(Number(sec) || 0)
  if (s < 60) return `${s} s`
  if (s % 60 === 0) return `${s / 60} min`
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 18250 -> "18.3 kJ". */
export function formatKj(j) {
  const n = Number(j)
  return Number.isFinite(n) ? `${(n / 1000).toFixed(1)} kJ` : '—'
}

/**
 * History rows (newest first) -> one chart point per day, oldest first. A manual entry wins over the automatic
 * one of the same day, like in the estimate.
 */
export function cpHistorySeries(history) {
  const byDay = new Map()
  for (const h of history || []) {
    if (!h?.effective_from || !(Number(h.cp_w) > 0)) continue
    const cur = byDay.get(h.effective_from)
    if (cur && cur.source === 'manual') continue
    byDay.set(h.effective_from, h)
  }
  return [...byDay.values()]
    .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1))
    .map((h) => ({
      day: h.effective_from,
      cp: Number(h.cp_w),
      wPrimeKj: h.w_prime_j != null ? Math.round(Number(h.w_prime_j) / 100) / 10 : null,
      source: h.source,
    }))
}
