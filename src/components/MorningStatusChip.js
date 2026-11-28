'use client'

import Icon from './Icon'

// Calm styles on purpose: guidance, not alarms (no red, no single-day colour drama).
export const MORNING_STATUS_STYLES = Object.freeze({
  building: 'border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400',
  normal: 'border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200',
  easy: 'border-amber-400/70 text-amber-800 dark:text-amber-200',
  recovery: 'border-amber-500/80 bg-amber-400/15 text-amber-900 dark:text-amber-100',
})

/** Small "Morning: <status>" chip. `r` = readinessByDay entry; `as` = 'span' | Link-like component props. */
export default function MorningStatusChip({ r, compact = false, title }) {
  if (!r) return null
  return (
    <span
      data-testid="morning-status"
      data-status={r.status}
      title={title || [r.label, ...r.flags.map((f) => f.label), r.hint].join('\n')}
      className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-[10px] font-bold leading-tight ${MORNING_STATUS_STYLES[r.status]}`}
    >
      <Icon name="sun" size={11} />
      <span className="truncate">{compact ? r.label.replace('suggested', '').trim() : r.label}</span>
    </span>
  )
}
