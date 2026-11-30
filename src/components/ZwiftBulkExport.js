'use client'
// Calendar header action: export the planned rides of a date range as .zwo files in one zip.
// The rider and the rider's active coach can use it; planned workouts and thresholds are read with the
// signed-in client, so the database decides who may export whose calendar.
import { useState } from 'react'
import Portal from './Portal'
import Icon from './Icon'
import { supabase } from '../lib/supabase'
import { fetchPlannedInRange } from '../lib/plannedWorkouts'
import { buildZwiftBundle } from '../lib/zwiftWorkout'
import { downloadZwiftZip, readZwiftMode, ZWIFT_IMPORT_HINT } from '../lib/zwiftDownload'
import { dayKey } from '../lib/calendar'
import { shiftDayKey } from '../lib/plannedWorkouts'
import { ZwiftModeSelect } from './ZwiftExportControls'

const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 hover:border-emerald-500 disabled:opacity-60 transition'
const field = 'mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm font-normal text-slate-900 dark:text-white'
export const ZWIFT_BULK_MAX_DAYS = 92

function Dialog({ riderId, loadContext, onClose }) {
  const today = dayKey(new Date())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(shiftDayKey(today, 6))
  const [mode, setMode] = useState(() => readZwiftMode())
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)

  const days = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 : 0
  const rangeError = !from || !to ? 'Pick both dates.' : days < 1 ? 'The end date is before the start date.' : days > ZWIFT_BULK_MAX_DAYS ? `Export at most ${ZWIFT_BULK_MAX_DAYS} days at once.` : null

  const run = async () => {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const { data, error: e } = await fetchPlannedInRange(supabase, { riderId, startDay: from, endDay: to })
      if (e) throw new Error('Could not load the planned workouts.')
      const out = buildZwiftBundle(data, { bundle: loadContext, mode })
      setResult(out)
      if (out.files.length) await downloadZwiftZip(out.files, `Zwift workouts ${from} to ${to}.zip`)
    } catch (err) {
      setError(err.message || 'Export failed.')
    }
    setBusy(false)
  }

  return (
    <Portal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
        <div role="dialog" aria-modal="true" aria-label="Export to Zwift" className="w-full max-w-md rounded-2xl bg-white dark:bg-surface-darkCard border border-slate-200 dark:border-surface-darkBorder p-4 space-y-3 text-xs" onClick={(e) => e.stopPropagation()} data-testid="zwift-bulk-dialog">
          <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Export to Zwift</h3>
          <p className="text-slate-500 dark:text-slate-400">Downloads the planned rides in this range as .zwo files in one zip. Skipped workouts and workouts without intervals are left out.</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="font-bold text-slate-600 dark:text-slate-300">From<input type="date" className={field} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="font-bold text-slate-600 dark:text-slate-300">To<input type="date" className={field} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <label className="block font-bold text-slate-600 dark:text-slate-300">Targets <div className="mt-1"><ZwiftModeSelect mode={mode} onChange={setMode} /></div></label>
          {rangeError && <p className="text-amber-600">{rangeError}</p>}
          {error && <p className="text-rose-500 font-semibold" role="alert">{error}</p>}
          {result && (
            <div className="space-y-1" role="status">
              <p className={result.files.length ? 'text-emerald-600' : 'text-slate-500'}>{result.files.length ? `Downloaded ${result.files.length} workout${result.files.length === 1 ? '' : 's'}.` : 'No planned rides with intervals in this range.'}</p>
              {result.skipped.map(({ workout, reason }) => <p key={workout.id} className="text-amber-600"><Icon name="alert" size="1em" /> {workout.workout_date} {workout.title}: {reason}</p>)}
              {result.warnings.map((w) => <p key={w} className="text-amber-600"><Icon name="alert" size="1em" /> {w}</p>)}
            </div>
          )}
          <p className="text-slate-400">{ZWIFT_IMPORT_HINT}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} onClick={onClose}>Close</button>
            <button type="button" className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-60" disabled={busy || !!rangeError || !riderId} onClick={run} data-testid="zwift-bulk-download">
              {busy ? 'Exporting…' : 'Download zip'}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  )
}

export default function ZwiftBulkExport({ riderId, loadContext, className = '' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={`${btn} ${className}`} onClick={() => setOpen(true)} title="Export planned rides to Zwift" data-testid="zwift-bulk-open">Zwift ↓</button>
      {open && <Dialog riderId={riderId} loadContext={loadContext} onClose={() => setOpen(false)} />}
    </>
  )
}
