'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis,
} from 'recharts'
import { supabase, getAuthHeader } from '../lib/supabase'
import CoachBadge, { useCoachNames } from './CoachBadge'
import {
  CP_CONFIDENCE_LABELS, CP_DEFAULT_DAYS, CP_SOURCE_LABELS, modelCurve, validateCpEntry,
} from '../lib/criticalPower'
import { cpHistorySeries, formatDuration, formatKj } from '../lib/criticalPowerView'

const today = () => new Date().toISOString().slice(0, 10)
const WINDOWS = [[42, '6 weeks'], [90, '90 days'], [180, '180 days']]
const MODEL_DURATIONS = [60, 90, 120, 150, 180, 240, 300, 420, 600, 900, 1200, 1500, 1800]

const CONFIDENCE_STYLES = {
  high: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  medium: 'bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300',
  low: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  insufficient: 'bg-slate-200 text-slate-700 dark:bg-slate-700/50 dark:text-slate-300',
}

const input =
  'w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono'
const axis = { fill: '#94a3b8', fontSize: 10, fontWeight: 600 }

// Critical Power and W′ (docs/critical-power.md): estimate with confidence and reasons, the power-duration
// points with the model curve, the history over time, and manual (coach) confirm / override.
// `activityHref(id)` builds the link to a source activity (the coach view passes the athlete path).
export default function CriticalPowerPanel({ userId, activityHref = (id) => `/activities/${id}` }) {
  const [days, setDays] = useState(CP_DEFAULT_DAYS)
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [form, setForm] = useState({ effective_from: today(), cp_w: '', w_prime_j: '' })
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const history = data?.history || []
  const coachNames = useCoachNames(history)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/critical-power?riderId=${encodeURIComponent(userId)}&days=${days}`, { headers: await getAuthHeader() })
      if (!res.ok) throw new Error(String(res.status))
      setData(await res.json())
      setLoadError(null)
    } catch {
      setLoadError('Could not load the CP estimate')
    }
  }, [userId, days])

  useEffect(() => {
    if (userId) load()
  }, [userId, load])

  const est = data?.estimate || null
  const chart = useMemo(() => {
    if (!est) return null
    const cp = est.cp_w
    const w = est.w_prime_j
    return {
      points: (est.points || []).map((p) => ({ x: p.duration_s, y: p.power_w })),
      model: w != null ? modelCurve(cp, w, MODEL_DURATIONS).map((p) => ({ x: p.duration_s, y: p.power_w })) : [],
      cp,
    }
  }, [est])
  const series = useMemo(() => cpHistorySeries(history), [history])

  if (!userId) return null

  const saveManual = async (values) => {
    const { entry, error } = validateCpEntry(values)
    if (error) return setStatus({ error })
    setBusy(true)
    const { error: err } = await supabase.from('cp_history').insert({ ...entry, user_id: userId, source: 'manual' })
    setBusy(false)
    if (err) return setStatus({ error: err.code === '23505' ? 'A manual value already exists for that date' : err.message })
    setStatus({ ok: 'Saved' })
    setForm({ effective_from: today(), cp_w: '', w_prime_j: '' })
    await load()
  }

  const confirmCurrent = () => {
    const auto = est?.source === 'manual' ? est.automatic : est
    if (!auto?.cp_w) return
    saveManual({ effective_from: today(), cp_w: String(auto.cp_w), w_prime_j: auto.w_prime_j != null ? String(auto.w_prime_j) : '' })
  }

  const removeManual = async (id) => {
    setBusy(true)
    const { error } = await supabase.from('cp_history').delete().eq('id', id).eq('user_id', userId).eq('source', 'manual')
    setBusy(false)
    if (error) return setStatus({ error: error.message })
    await load()
  }

  const auto = est?.source === 'manual' ? est.automatic : est

  return (
    <div data-testid="cp-panel" className="glass-dense p-4 rounded-2xl border bg-white dark:bg-surface-darkCard border-slate-200 dark:border-surface-darkBorder space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-black uppercase tracking-tight text-slate-900 dark:text-white">Critical Power (CP) and W′</h3>
          <p className="text-[11px] text-slate-500">
            2-parameter model from the best 2-20 min efforts. CP is the highest power you can hold for a long time without
            running out; W′ is the work you can do above it.
          </p>
        </div>
        <select aria-label="Window" value={days} onChange={(e) => setDays(Number(e.target.value))} className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-1 text-[11px]">
          {WINDOWS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {loadError && <p className="text-[11px] text-red-500">{loadError}</p>}
      {!est && !loadError && <p className="text-[11px] text-slate-500">Calculating…</p>}

      {est && (
        <>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            <div>
              <div className="text-[10px] uppercase font-bold text-slate-400">CP</div>
              <div data-testid="cp-value" className="text-2xl font-black text-slate-900 dark:text-white font-mono">{est.cp_w ? `${est.cp_w} W` : '—'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase font-bold text-slate-400">W′</div>
              <div data-testid="cp-wprime" className="text-2xl font-black text-slate-900 dark:text-white font-mono">{est.w_prime_j != null ? formatKj(est.w_prime_j) : 'unknown'}</div>
            </div>
            <div className="space-y-1">
              <span data-testid="cp-confidence" className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${CONFIDENCE_STYLES[est.confidence] || ''}`}>
                Confidence: {CP_CONFIDENCE_LABELS[est.confidence] || est.confidence}
              </span>
              <div className="text-[11px] text-slate-500">
                {est.source ? CP_SOURCE_LABELS[est.source] : 'No estimate'} · calculated {new Date(est.computed_at).toLocaleDateString()}
                {est.r2 != null && est.source === 'fit' ? ` · R² ${Number(est.r2).toFixed(3)}` : ''}
              </div>
            </div>
          </div>

          <ul className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
            {(est.reasons || []).map((r) => <li key={r}>{r}</li>)}
          </ul>
          {est.warnings?.length > 0 && (
            <ul data-testid="cp-warnings" className="text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5 list-disc pl-4">
              {est.warnings.map((w) => <li key={w.code}>{w.message}</li>)}
            </ul>
          )}
          {est.source === 'manual' && auto && (
            <p className="text-[11px] text-slate-500">
              Automatic estimate: {auto.cp_w ? `${auto.cp_w} W` : '—'}, W′ {auto.w_prime_j != null ? formatKj(auto.w_prime_j) : 'unknown'} ({CP_CONFIDENCE_LABELS[auto.confidence]}).
              Delete the manual value to use it.
            </p>
          )}
          {est.recommend_test && (
            <p data-testid="cp-recommendation" className="text-[11px] rounded-xl bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-200 p-2">
              {est.recommendation}{' '}
              <Link href="/templates?tab=system" className="font-bold underline">Find it in the templates</Link> and plan it in the calendar.
            </p>
          )}

          {chart && (chart.points.length > 0 || chart.model.length > 0) && (
            <div>
              <div className="text-[10px] uppercase font-bold text-slate-400 mb-1">Power-duration (W)</div>
              <div className="w-full h-56" role="img" aria-label="Best efforts and the CP model curve">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                    <XAxis dataKey="x" type="number" scale="log" domain={[60, 1800]} ticks={[60, 120, 180, 300, 600, 1200, 1800]}
                      tickFormatter={formatDuration} tick={axis} tickLine={false} allowDataOverflow />
                    <YAxis dataKey="y" type="number" domain={['auto', 'auto']} tick={axis} tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${Math.round(v)}`} />
                    <Tooltip formatter={(v) => `${Math.round(v)} W`} labelFormatter={(v) => formatDuration(v)} />
                    {chart.model.length > 0 && (
                      <Line data={chart.model} dataKey="y" type="monotone" stroke="#10b981" strokeWidth={2} dot={false} isAnimationActive={false} name="Model" />
                    )}
                    {chart.cp > 0 && (
                      <Line data={[{ x: 60, y: chart.cp }, { x: 1800, y: chart.cp }]} dataKey="y" stroke="#94a3b8" strokeDasharray="4 3" dot={false} isAnimationActive={false} name="CP" />
                    )}
                    <Scatter data={chart.points} dataKey="y" fill="#a855f7" name="Best effort" isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {est.points?.length > 0 && (
            <details>
              <summary className="text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">Efforts used ({est.points.length})</summary>
              <ul className="mt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300 space-y-0.5">
                {est.points.map((p) => (
                  <li key={p.duration_s}>
                    {formatDuration(p.duration_s)} · {Math.round(p.power_w)} W ·{' '}
                    {p.activity_id ? <Link className="text-emerald-600 underline" href={activityHref(p.activity_id)}>{p.activity_title || 'activity'}</Link> : 'activity'}{' '}
                    · {String(p.activity_date).slice(0, 10)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {est.test?.activity_id && (
            <p className="text-[11px] text-slate-600 dark:text-slate-300">
              Test ride: <Link className="text-emerald-600 underline" href={activityHref(est.test.activity_id)}>{est.test.activity_title || 'activity'}</Link>
            </p>
          )}
        </>
      )}

      {series.length > 1 && (
        <div>
          <div className="text-[10px] uppercase font-bold text-slate-400 mb-1">History · CP (W, green) and W′ (kJ, purple)</div>
          <div className="w-full h-40" role="img" aria-label="CP over time">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} vertical={false} />
                <XAxis dataKey="day" tick={axis} tickLine={false} minTickGap={24} />
                <YAxis yAxisId="w" domain={['auto', 'auto']} tick={axis} tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={(v) => `${Math.round(v)}`} />
                <YAxis yAxisId="kj" orientation="right" domain={['auto', 'auto']} tick={axis} tickLine={false} axisLine={false} width={32} tickFormatter={(v) => `${Math.round(v * 10) / 10}`} />
                <Tooltip />
                <Line yAxisId="w" dataKey="cp" name="CP (W)" stroke="#10b981" strokeWidth={2} dot isAnimationActive={false} connectNulls />
                <Line yAxisId="kj" dataKey="wPrimeKj" name="W′ (kJ)" stroke="#a855f7" strokeWidth={1.5} dot isAnimationActive={false} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
        <div className="text-[10px] uppercase font-bold text-slate-400">Confirm or override</div>
        <p className="text-[11px] text-slate-500">A manual value wins over the automatic estimate until you delete it.</p>
        {auto?.cp_w > 0 && (
          <button type="button" disabled={busy} onClick={confirmCurrent} className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 disabled:opacity-50">
            Confirm {auto.cp_w} W{auto.w_prime_j != null ? ` / ${formatKj(auto.w_prime_j)}` : ''}
          </button>
        )}
        <div className="grid grid-cols-3 gap-2">
          <label className="block"><span className="block text-[10px] uppercase font-bold text-slate-400 mb-1">From</span>
            <input type="date" value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} className={input} /></label>
          <label className="block"><span className="block text-[10px] uppercase font-bold text-slate-400 mb-1">CP (W)</span>
            <input type="number" inputMode="numeric" value={form.cp_w} placeholder="e.g. 300" onChange={(e) => setForm({ ...form, cp_w: e.target.value })} className={input} /></label>
          <label className="block"><span className="block text-[10px] uppercase font-bold text-slate-400 mb-1">W′ (J)</span>
            <input type="number" inputMode="numeric" value={form.w_prime_j} placeholder="optional, e.g. 18000" onChange={(e) => setForm({ ...form, w_prime_j: e.target.value })} className={input} /></label>
        </div>
        <button type="button" disabled={busy} onClick={() => saveManual(form)} className="px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950 text-[11px] font-bold disabled:opacity-50">
          Save manual value
        </button>
        {status?.error && <p className="text-[11px] text-red-500">{status.error}</p>}
        {status?.ok && <p className="text-[11px] text-emerald-600">{status.ok}</p>}
      </div>

      {history.length > 0 && (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {history.map((h) => (
            <li key={h.id} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono text-slate-600 dark:text-slate-300">
                {h.effective_from} · {h.cp_w} W · W′ {h.w_prime_j != null ? formatKj(h.w_prime_j) : 'unknown'} · {CP_SOURCE_LABELS[h.source] || h.source}
                {h.confidence ? ` · ${CP_CONFIDENCE_LABELS[h.confidence]}` : ''} <CoachBadge row={h} names={coachNames} />
              </span>
              {h.source === 'manual' && (
                <button type="button" disabled={busy} onClick={() => removeManual(h.id)} className="font-bold text-red-500 shrink-0">Delete</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
