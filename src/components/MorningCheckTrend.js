'use client'

import { ResponsiveContainer, ComposedChart, Area, Line, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import ChartTooltip from '@/components/ChartTooltip'
import { TOOLTIP_CURSOR_LINE } from '@/lib/chartTooltip'

export const MORNING_COLORS = { hrv: '#10b981', band: '#10b981', rhr: '#f43f5e', rhrBase: '#f43f5e', sleep: '#6366f1', legs: '#f59e0b', mood: '#0ea5e9' }

const shortDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const grid = '#334155'
const axis = { fill: '#94a3b8', fontSize: 11, fontWeight: 600 }

function renderPoint(p) {
  return (
    <>
      {p.hrv7 != null && <div style={{ color: MORNING_COLORS.hrv }}>HRV 7-day avg: <b>ln {p.hrv7}</b> ({Math.round(Math.exp(p.hrv7))} ms)</div>}
      {p.band && <div className="text-slate-500 dark:text-slate-400">Normal range: ln {p.band[0]}–{p.band[1]}</div>}
      {p.rmssd != null && <div className="text-slate-600 dark:text-slate-300">rMSSD today: <b>{p.rmssd} ms</b></div>}
      {p.rhr != null && <div style={{ color: MORNING_COLORS.rhr }}>Resting HR: <b>{p.rhr} bpm</b>{p.rhrBase != null ? ` (baseline ${p.rhrBase})` : ''}</div>}
      {p.sleep != null && <div className="text-slate-600 dark:text-slate-300">Sleep {p.sleep} · Legs {p.legs} · Mood {p.mood}</div>}
      {p.hrv7 == null && p.rhr == null && <div className="text-slate-500">No check</div>}
    </>
  )
}

function TrendTooltip(props) {
  return <ChartTooltip {...props} render={({ payload }) => renderPoint(payload[0].payload)} />
}

/** HRV (7-day ln rMSSD average with the normal band) and resting HR; `series` from trendSeries(). */
export function HrvRhrChart({ series, label }) {
  return (
    <div role="img" aria-label={label} className="w-full h-64 sm:h-80">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={series} margin={{ top: 8, right: 0, left: -16, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} opacity={0.2} />
          <XAxis dataKey="day" tickFormatter={shortDay} tickLine={false} axisLine={{ stroke: '#cbd5e1', opacity: 0.6 }} tick={axis} minTickGap={32} />
          <YAxis yAxisId="hrv" tickLine={false} axisLine={false} tick={axis} domain={['auto', 'auto']} width={44} tickFormatter={(v) => Number(v).toFixed(1)} />
          <YAxis yAxisId="rhr" orientation="right" tickLine={false} axisLine={false} tick={axis} domain={['auto', 'auto']} width={36} />
          <Tooltip cursor={TOOLTIP_CURSOR_LINE} content={<TrendTooltip labelFormatter={(_, pl) => shortDay(pl[0].payload.day)} />} />
          <Area yAxisId="hrv" dataKey="band" stroke="none" fill={MORNING_COLORS.band} fillOpacity={0.12} isAnimationActive={false} name="Normal range" connectNulls={false} />
          <Line yAxisId="hrv" type="monotone" dataKey="hrv7" stroke={MORNING_COLORS.hrv} strokeWidth={2.5} dot={false} isAnimationActive={false} name="HRV 7-day avg" connectNulls />
          <Line yAxisId="hrv" type="monotone" dataKey="lnRmssd" stroke={MORNING_COLORS.hrv} strokeOpacity={0} dot={{ r: 2, fill: MORNING_COLORS.hrv, fillOpacity: 0.45 }} isAnimationActive={false} name="ln rMSSD" />
          <Line yAxisId="rhr" type="monotone" dataKey="rhr" stroke={MORNING_COLORS.rhr} strokeWidth={1.5} dot={{ r: 1.5 }} isAnimationActive={false} name="Resting HR" connectNulls />
          <Line yAxisId="rhr" type="monotone" dataKey="rhrBase" stroke={MORNING_COLORS.rhrBase} strokeWidth={1} strokeDasharray="4 3" strokeOpacity={0.6} dot={false} isAnimationActive={false} name="RHR baseline" connectNulls />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Sleep / legs / mood (1-5) as grouped bars. */
export function ScoresChart({ series, label }) {
  return (
    <div role="img" aria-label={label} className="w-full h-36">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={series} margin={{ top: 4, right: 36, left: -16, bottom: 0 }} barGap={0}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={grid} opacity={0.2} />
          <XAxis dataKey="day" tickFormatter={shortDay} tickLine={false} axisLine={{ stroke: '#cbd5e1', opacity: 0.6 }} tick={axis} minTickGap={32} />
          <YAxis domain={[0, 5]} ticks={[1, 3, 5]} tickLine={false} axisLine={false} tick={axis} width={44} />
          <Tooltip cursor={TOOLTIP_CURSOR_LINE} content={<TrendTooltip labelFormatter={(_, pl) => shortDay(pl[0].payload.day)} />} />
          <Bar dataKey="sleep" fill={MORNING_COLORS.sleep} fillOpacity={0.75} isAnimationActive={false} name="Sleep" />
          <Bar dataKey="legs" fill={MORNING_COLORS.legs} fillOpacity={0.75} isAnimationActive={false} name="Legs" />
          <Bar dataKey="mood" fill={MORNING_COLORS.mood} fillOpacity={0.75} isAnimationActive={false} name="Mood" />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}
