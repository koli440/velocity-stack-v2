'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Icon from './Icon'
import SegmentedTabs from './SegmentedTabs'
import MorningCheckForm from './MorningCheckForm'
import MorningStatusChip from './MorningStatusChip'
import { HrvRhrChart, ScoresChart, MORNING_COLORS } from './MorningCheckTrend'
import { supabase } from '../lib/supabase'
import { dayKey } from '../lib/calendar'
import { formatDate } from '../lib/dateFormat'
import { fetchMorningChecks, checksByDay, isDay, sleepSummary, needsScores, SOURCE_LABELS } from '../lib/morningCheck'
import { readinessByDay, trendSeries, addDaysKey, LOOKBACK_DAYS, GUIDANCE_NOTE, BASELINE_MIN_ENTRIES } from '../lib/morningReadiness'

const RANGES = [['30', '30 days'], ['60', '60 days'], ['90', '90 days']]
const card = 'glass-dense rounded-2xl bg-white dark:bg-surface-darkCard border border-slate-200 dark:border-surface-darkBorder p-4 space-y-3'
const h2 = 'text-sm font-black uppercase tracking-wide text-slate-900 dark:text-white'

function Protocol() {
  return (
    <details className="text-xs text-slate-600 dark:text-slate-300">
      <summary className="cursor-pointer font-bold text-slate-700 dark:text-slate-200">How to do the morning check</summary>
      <ol className="mt-2 list-decimal pl-5 space-y-1">
        <li>Right after waking (after the toilet is fine), lie on your back with the chest strap on.</li>
        <li>1 minute to settle, then measure for 1–2 minutes while breathing normally.</li>
        <li>Record resting HR and HRV (rMSSD), then rate sleep, legs and mood from 1 to 5.</li>
        <li>Same time and position every day: trends only work when mornings are comparable.</li>
      </ol>
    </details>
  )
}

function Today({ r, check, readOnly }) {
  if (!check) {
    return <p className="text-sm text-slate-500 dark:text-slate-400">{readOnly ? 'No morning check today.' : 'No morning check today yet.'}</p>
  }
  return (
    <div className="space-y-1.5" data-testid="morning-today">
      <div className="flex flex-wrap items-center gap-2">
        <MorningStatusChip r={r} />
        <span className="text-xs text-slate-600 dark:text-slate-300">
          {check.resting_hr_bpm != null && <>RHR <b>{check.resting_hr_bpm}</b> bpm</>}
          {check.rmssd_ms != null && <> · rMSSD <b>{Number(check.rmssd_ms)}</b> ms</>}
          {needsScores(check) ? (readOnly ? ' · not rated yet' : ' · rate sleep, legs and mood below') : ` · sleep ${check.sleep_score} · legs ${check.legs_score} · mood ${check.mood_score}`}
        </span>
      </div>
      {sleepSummary(check) && <p className="text-xs text-slate-600 dark:text-slate-300">{sleepSummary(check)}{check.source === 'whoop' ? ' (WHOOP)' : ''}</p>}
      {r && <p className="text-xs text-slate-600 dark:text-slate-300">{r.hint}</p>}
      {r?.flags.length > 0 && (
        <ul className="text-xs text-slate-600 dark:text-slate-300 list-disc pl-5">
          {r.flags.map((f) => <li key={f.code}>{f.label}</li>)}
        </ul>
      )}
      {r?.status === 'building' && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">{r.baseline.entries} of {BASELINE_MIN_ENTRIES} checks for your baseline.</p>
      )}
    </div>
  )
}

/** Morning check page body: own (form + trends) or, for a coach, the athlete's checks read-only. */
export default function MorningCheckView({ riderId, readOnly = false, initialDay = null }) {
  const today = dayKey(new Date())
  const [rangeKey, setRangeKey] = useState('60')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [editDay, setEditDay] = useState(isDay(initialDay) && initialDay <= today ? initialDay : today)
  const days = Number(rangeKey)
  const from = addDaysKey(today, -(days - 1))

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!riderId) return
    if (!quiet) setLoading(true)
    // 90 days + lookback: the baseline and the multi-day rules need history before the shown range.
    const { data, error: err } = await fetchMorningChecks(supabase, { riderId, from: addDaysKey(today, -(90 + LOOKBACK_DAYS)), to: today })
    setRows(data)
    setError(err ? err.message || 'Could not load morning checks.' : null)
    setLoading(false)
  }, [riderId, today])

  useEffect(() => {
    load()
  }, [load])

  const byDay = useMemo(() => checksByDay(rows), [rows])
  const readiness = useMemo(() => readinessByDay(rows), [rows])
  const series = useMemo(() => trendSeries(rows, from, today), [rows, from, today])
  const recent = useMemo(() => [...rows].filter((r) => r.check_date >= from).reverse(), [rows, from])
  const hasData = series.some((p) => p.rhr != null)

  const onSaved = () => load({ quiet: true })
  const edit = (day) => {
    setEditDay(day)
    window.scrollTo?.({ top: 0, behavior: 'smooth' })
  }

  return (
    <div className="w-full space-y-4">
      <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
        <Icon name="sun" /> Morning check
      </h1>

      <section className={card} aria-labelledby="morning-today-h">
        <h2 id="morning-today-h" className={h2}>Today</h2>
        {loading ? <div className="h-6 rounded bg-slate-100 dark:bg-white/5 animate-pulse" /> : <Today r={readiness.get(today)} check={byDay[today]} readOnly={readOnly} />}
        <p className="text-[11px] text-slate-400">{GUIDANCE_NOTE}</p>
      </section>

      {!readOnly && (
        <section className={card} aria-labelledby="morning-entry-h">
          <h2 id="morning-entry-h" className={h2}>Log a morning check</h2>
          <Protocol />
          {(!loading || rows.length > 0) && <MorningCheckForm key={editDay} riderId={riderId} initialDay={editDay} checks={byDay} onSaved={onSaved} />}
        </section>
      )}

      <section className={card} aria-labelledby="morning-trend-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="morning-trend-h" className={h2}>Trend</h2>
          <SegmentedTabs label="Trend range" tabs={RANGES} value={rangeKey} onChange={setRangeKey} />
        </div>
        {error && <p className="text-sm text-rose-500">{error}</p>}
        {loading ? (
          <div role="status" aria-label="Loading morning checks" className="h-64 rounded-xl bg-slate-100 dark:bg-white/5 animate-pulse" />
        ) : !hasData ? (
          <p className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">No morning checks in this period yet.</p>
        ) : (
          <>
            <HrvRhrChart series={series} label={`HRV 7-day average with normal range and resting heart rate over the last ${days} days`} />
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300" aria-label="Legend">
              <li><span style={{ color: MORNING_COLORS.hrv }}>━</span> HRV 7-day avg (ln rMSSD, left)</li>
              <li><span style={{ color: MORNING_COLORS.band, opacity: 0.5 }}>▮</span> Normal range (mean ± 0.5 SD, 60 days)</li>
              <li><span style={{ color: MORNING_COLORS.rhr }}>━</span> Resting HR (bpm, right)</li>
              <li><span style={{ color: MORNING_COLORS.rhr }}>╌</span> RHR baseline</li>
            </ul>
            <ScoresChart series={series} label={`Sleep, legs and mood scores over the last ${days} days`} />
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300" aria-label="Scores legend">
              <li><span style={{ color: MORNING_COLORS.sleep }}>▮</span> Sleep</li>
              <li><span style={{ color: MORNING_COLORS.legs }}>▮</span> Legs</li>
              <li><span style={{ color: MORNING_COLORS.mood }}>▮</span> Mood</li>
            </ul>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Look at the 7-day average, not single days. A suggestion needs at least two signals (resting HR up 5+ bpm, HRV average outside the
              normal range for 2+ days in either direction, or a score of 2 or less).
            </p>
          </>
        )}
      </section>

      {recent.length > 0 && (
        <section className={card} aria-labelledby="morning-list-h">
          <h2 id="morning-list-h" className={h2}>Checks</h2>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {recent.map((c) => (
              <li key={c.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 dark:text-slate-200">
                <span className="w-24 font-bold">{formatDate(new Date(`${c.check_date}T00:00:00`), { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <MorningStatusChip r={readiness.get(c.check_date)} />
                <span>{c.resting_hr_bpm != null ? `RHR ${c.resting_hr_bpm}` : 'RHR –'}{c.rmssd_ms != null ? ` · rMSSD ${Number(c.rmssd_ms)}` : ''}</span>
                <span className="text-slate-500 dark:text-slate-400">
                  {needsScores(c) ? 'not rated' : `S${c.sleep_score} L${c.legs_score} M${c.mood_score}`}
                  {c.sleep_duration_min != null ? ` · ${Math.floor(c.sleep_duration_min / 60)}:${String(c.sleep_duration_min % 60).padStart(2, '0')} h sleep` : ''}
                  {SOURCE_LABELS[c.source] ? ` · ${SOURCE_LABELS[c.source]}` : ''}
                </span>
                {c.note && <span className="basis-full text-slate-500 dark:text-slate-400 break-words">{c.note}</span>}
                {!readOnly && (
                  <button type="button" onClick={() => edit(c.check_date)} className="ml-auto px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-200 dark:border-slate-700 hover:border-emerald-500">Edit</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {readOnly && <p className="text-[11px] text-slate-400">Read-only: only the athlete can log or change morning checks.</p>}
    </div>
  )
}
