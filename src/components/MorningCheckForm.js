'use client'

import { useEffect, useState } from 'react'
import AutoTextarea from './AutoTextarea'
import MorningCheckLive from './MorningCheckLive'
import { supabase } from '../lib/supabase'
import { dayKey } from '../lib/calendar'
import {
  validateMorningCheck, formFromCheck, saveMorningCheck, deleteMorningCheck, SCORE_FIELDS, MORNING_NOTE_MAX,
  RHR_MIN, RHR_MAX, RMSSD_MIN, RMSSD_MAX, sleepSummary, needsScores,
} from '../lib/morningCheck'

const field = 'w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white'
const label = 'block text-xs font-bold text-slate-600 dark:text-slate-300'

// 1-5 taps (radio group): big touch targets, 1 = bad, 5 = good.
function ScoreTaps({ f, value, onChange }) {
  return (
    <fieldset>
      <legend className={label}>{f.label} <span className="font-normal text-slate-400">1 {f.low} · 5 {f.high}</span></legend>
      <div className="mt-1 flex gap-1.5" role="radiogroup" aria-label={f.label}>
        {[1, 2, 3, 4, 5].map((n) => {
          const on = value === n
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${f.label} ${n}`}
              onClick={() => onChange(n)}
              className={`h-11 w-11 rounded-xl text-sm font-black border transition ${on ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500'}`}
            >
              {n}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * Entry form of the rider's own morning check. `checks` = { day: row } already loaded; changing the date
 * loads that day's check into the form (past days can be filled in later).
 */
export default function MorningCheckForm({ riderId, initialDay, checks, onSaved }) {
  const today = dayKey(new Date())
  const [form, setForm] = useState(() => formFromCheck(checks?.[initialDay || today], initialDay || today))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [saved, setSaved] = useState(false)
  const existing = checks?.[form.check_date] || null

  // Re-fill when another day is picked (or its row arrives).
  useEffect(() => {
    setForm((f) => formFromCheck(checks?.[f.check_date], f.check_date))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing?.id, existing?.updated_at])

  const set = (k, v) => {
    setSaved(false)
    setForm((f) => ({ ...f, [k]: v }))
  }
  const pickDay = (day) => {
    setSaved(false)
    setError(null)
    setForm(formFromCheck(checks?.[day], day))
  }
  const onLive = ({ restingHr, rmssd, measuredAt }) => {
    setSaved(false)
    setForm((f) => ({
      ...f,
      resting_hr_bpm: restingHr ? String(restingHr) : f.resting_hr_bpm,
      rmssd_ms: rmssd ? String(rmssd) : f.rmssd_ms,
      source: rmssd ? 'ble' : f.source,
      measured_at: measuredAt,
    }))
  }

  const submit = async (e) => {
    e.preventDefault()
    const measuredAt = form.measured_at || (form.check_date === today && !existing ? new Date().toISOString() : existing?.measured_at || null)
    const v = validateMorningCheck({ ...form, measured_at: measuredAt }, { today })
    if (v.error) return setError(v.error)
    setBusy(true)
    setError(null)
    const { data, error: err } = await saveMorningCheck(supabase, { riderId, existingId: existing?.id || null, value: v.value })
    setBusy(false)
    if (err) return setError(err.message || 'Could not save the morning check.')
    setSaved(true)
    onSaved?.(data)
  }

  const remove = async () => {
    if (!existing || !window.confirm('Delete this morning check?')) return
    setBusy(true)
    const { error: err } = await deleteMorningCheck(supabase, { riderId, id: existing.id })
    setBusy(false)
    if (err) return setError(err.message)
    setForm(formFromCheck(null, form.check_date))
    onSaved?.(null)
  }

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="morning-check-form">
      <div className="flex flex-wrap items-end gap-3">
        <label className={label}>
          Day
          <input type="date" className={`${field} mt-1`} value={form.check_date} max={today} onChange={(e) => e.target.value && pickDay(e.target.value)} />
        </label>
        {existing && <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 pb-2">Saved check · editing</span>}
      </div>
      {existing?.source === 'whoop' && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 -mt-2" data-testid="morning-whoop-hint">
          Resting HR, HRV and sleep came from WHOOP{sleepSummary(existing) ? ` (${sleepSummary(existing)})` : ''}.
          {needsScores(existing) ? ' Rate sleep, legs and mood to complete the check.' : ''}
        </p>
      )}

      <MorningCheckLive onResult={onLive} />

      <div className="grid grid-cols-2 gap-3 max-w-md">
        <label className={label}>
          Resting HR (bpm)
          <input className={`${field} mt-1`} type="number" inputMode="numeric" min={RHR_MIN} max={RHR_MAX} step="1" value={form.resting_hr_bpm} onChange={(e) => set('resting_hr_bpm', e.target.value)} placeholder="e.g. 48" />
        </label>
        <label className={label}>
          HRV rMSSD (ms) <span className="font-normal text-slate-400">optional</span>
          <input className={`${field} mt-1`} type="number" inputMode="decimal" min={RMSSD_MIN} max={RMSSD_MAX} step="0.1" value={form.rmssd_ms} onChange={(e) => set('rmssd_ms', e.target.value)} placeholder="e.g. 72" />
        </label>
      </div>
      <p className="text-[11px] text-slate-500 dark:text-slate-400 -mt-2">Values from HRV4Training, Elite HRV or your strap app work. Use rMSSD in ms, not a 1-100 score.</p>

      <div className="flex flex-wrap gap-x-6 gap-y-3">
        {SCORE_FIELDS.map((f) => <ScoreTaps key={f.key} f={f} value={form[f.key]} onChange={(n) => set(f.key, n)} />)}
      </div>

      <label className={`${label} max-w-xl`}>
        Note <span className="font-normal text-slate-400">optional</span>
        <AutoTextarea className={`${field} mt-1 min-h-[3.5rem]`} value={form.note} maxLength={MORNING_NOTE_MAX} onChange={(e) => set('note', e.target.value)} placeholder="e.g. late dinner, travel, sore throat" />
      </label>

      {error && <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-2 text-xs font-semibold text-rose-500">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy} className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-60">
          {existing ? 'Save changes' : 'Save morning check'}
        </button>
        {existing && (
          <button type="button" disabled={busy} onClick={remove} className="px-3 py-2 rounded-lg text-xs font-bold text-rose-500 border border-rose-500/40 hover:bg-rose-500/10">Delete</button>
        )}
        {saved && <span className="text-xs font-semibold text-emerald-600 dark:text-brand-neon" role="status">Saved</span>}
      </div>
      <p className="text-[11px] text-slate-400">Only you and your active coach (read-only) can see your morning checks.</p>
    </form>
  )
}
