'use client'
// Download one planned workout as a Zwift .zwo file (workout dialog section). Works for the rider and the
// rider's coach: everything is built in the browser from what the calendar already loaded for that rider.
import { useState } from 'react'
import Icon from './Icon'
import { buildZwiftWorkout, canExportToZwift, zwiftBasisAt } from '../lib/zwiftWorkout'
import { downloadZwo, readZwiftMode, saveZwiftMode, ZWIFT_MODE_LABELS, ZWIFT_IMPORT_HINT } from '../lib/zwiftDownload'

const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-300 dark:border-slate-600 hover:border-emerald-500 disabled:opacity-60'
const field = 'rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-white'

export function ZwiftModeSelect({ mode, onChange, id }) {
  return (
    <select id={id} className={field} value={mode} onChange={(e) => { saveZwiftMode(e.target.value); onChange(e.target.value) }} data-testid="zwift-mode">
      {Object.entries(ZWIFT_MODE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
    </select>
  )
}

export default function ZwiftExportControls({ workout, loadContext }) {
  const [mode, setMode] = useState(() => readZwiftMode())
  const [result, setResult] = useState(null)
  if (!canExportToZwift(workout)) return null

  const download = () => {
    const r = buildZwiftWorkout(workout, { basis: zwiftBasisAt(loadContext, workout.workout_date), mode })
    setResult(r)
    if (r.xml) downloadZwo(r.xml, r.fileName)
  }

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-2 text-xs space-y-2" data-testid="zwift-export">
      <div className="font-bold text-slate-900 dark:text-white">Zwift</div>
      <div className="flex flex-wrap items-center gap-2">
        <ZwiftModeSelect mode={mode} onChange={setMode} />
        <button type="button" className={btn} onClick={download} disabled={!loadContext && mode === 'watts'} data-testid="zwift-download">Download .zwo</button>
      </div>
      {result?.error && <p className="text-rose-500 font-semibold" role="alert">{result.error}</p>}
      {result?.xml && <p className="text-emerald-600" role="status">Downloaded {result.fileName}.</p>}
      {(result?.warnings || []).map((w) => <p key={w} className="text-amber-600"><Icon name="alert" size="1em" /> {w}</p>)}
      <p className="text-slate-400">{ZWIFT_IMPORT_HINT}</p>
    </div>
  )
}
