'use client'

// "Longest time at or above X" (the v1 duration model, src/lib/sustainedCurves.js), shown next to
// the durational (best-average) curves. Axes match the durational chart: X axis = time held (log
// scale), Y axis = the value (W, rpm, km/h, ...), i.e. the highest bucket held continuously for at
// least that long, for this ride and for a baseline period.

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import Icon from './Icon'
import useContextHref from './useContextHref'
import ChartTooltip from '@/components/ChartTooltip'
import { TOOLTIP_CURSOR_LINE } from '@/lib/chartTooltip'
import { wattsPerKg } from '../lib/wkg'
import { BASELINE_PERIODS } from '../lib/baselineCurves'
import {
  computeSustainedCurves,
  sustainedPoints,
  formatSustained,
  formatDurationTick,
  sustainedByDuration,
  sustainedValueAt,
  SUSTAINED_BUCKETS,
  SUSTAINED_GRACE_FRACTION,
} from '../lib/sustainedCurves'
import { curveOverlays, hasOverlay } from '../lib/curveOverlays'
import { curveOverlayElements } from './curveOverlayElements'
import { PERIOD_OPTIONS } from './DurationalCurvesChart'
import ZonesToggle from './ZonesToggle'

const METRICS = [
  { key: 'Power', label: 'Power', unit: 'W', color: '#a855f7' },
  { key: 'PowerWkg', label: 'W/kg', unit: 'W/kg', color: '#c084fc', source: 'Power', perKg: true },
  { key: 'Cadence', label: 'Cadence', unit: 'RPM', color: '#f97316' },
  { key: 'Speed', label: 'Speed', unit: 'km/h', color: '#38bdf8' },
  { key: 'Torque', label: 'Torque', unit: 'Nm', color: '#eab308' },
  { key: 'HeartRate', label: 'HeartRate', unit: 'BPM', color: '#ef4444' },
]

const STEP_UNITS = { Power: 'W', Cadence: 'rpm', Speed: 'km/h', Torque: 'Nm', HeartRate: 'bpm' }

// Spaced so the labels still fit on a phone-width log axis.
const LOG_TICKS = [1, 10, 60, 300, 1200, 3600, 7200, 14400]

export default function SustainedCurvesChart({
  timeSeries = null,
  activity = null,
  baseline = null, // { period, pending, curves: { [metric]: { [bucket]: { value: seconds, activityId, activityTitle, activityDate } } } }
  baselineLoading = false,
  backfillRemaining = 0, // rides whose curve is still being computed
  weightKg = null,
  onPeriodChange,
}) {
  const contextHref = useContextHref()
  const [activeMetric, setActiveMetric] = useState('Power')
  const [showBaseline, setShowBaseline] = useState(true)
  const [showZones, setShowZones] = useState(true)
  const [period, setPeriod] = useState(BASELINE_PERIODS.ALL_TIME)
  const [customRange, setCustomRange] = useState({ start: '', end: '' })

  const current = useMemo(() => computeSustainedCurves(timeSeries), [timeSeries])

  const visibleMetrics = METRICS.filter((m) => (!m.perKg || weightKg) && current[m.source || m.key])
  const metric = visibleMetrics.find((m) => m.key === activeMetric) || visibleMetrics[0]
  const dataKey = metric ? metric.source || metric.key : null
  const toValue = (bucket) => (metric?.perKg ? wattsPerKg(bucket, weightKg) : bucket)

  const overlay = useMemo(
    () => (metric ? curveOverlays(metric.key, activity, { weightKg }) : null),
    [metric, activity, weightKg]
  )

  const chartData = useMemo(() => {
    if (!dataKey) return []
    const convert = (points) =>
      points.map((p) => ({ ...p, value: toValue(p.value) })).filter((p) => p.value != null)
    const currentFront = sustainedByDuration(convert(sustainedPoints(current[dataKey])))
    const basePoints = Object.values(
      Object.entries(baseline?.curves?.[dataKey] || {}).reduce((acc, [k, point]) => {
        const bucket = Number(k)
        const secs = Number(point?.value)
        if (Number.isFinite(bucket) && secs > 0) {
          acc[k] = {
            value: bucket,
            seconds: secs,
            activityId: point.activityId ?? null,
            activityTitle: point.activityTitle ?? null,
          }
        }
        return acc
      }, {})
    )
    const baselineFront = sustainedByDuration(convert(basePoints))
    // Corner points of both staircases (plus 1 s so each line starts at the left edge).
    const times = new Set([1])
    for (const p of currentFront) times.add(p.seconds)
    for (const p of baselineFront) times.add(p.seconds)
    return [...times]
      .sort((a, b) => a - b)
      .map((t) => {
        const cur = sustainedValueAt(currentFront, t)
        const base = sustainedValueAt(baselineFront, t)
        return {
          t,
          current: cur ? cur.value : null,
          baseline: base ? base.value : null,
          baselineActivityId: base?.activityId ?? null,
          baselineActivityTitle: base?.activityTitle ?? null,
        }
      })
      .filter((r) => r.current != null || r.baseline != null)
  }, [current, baseline, dataKey, metric?.perKg, weightKg])

  if (!metric) return null

  const periodLabel = PERIOD_OPTIONS.find((p) => p.key === period)?.label || 'Baseline'
  const yMax = chartData.reduce((m, d) => Math.max(m, d.current ?? 0, showBaseline ? d.baseline ?? 0 : 0), 0)
  const tMax = chartData.reduce(
    (m, d) => (d.current != null || (showBaseline && d.baseline != null) ? Math.max(m, d.t) : m),
    1
  )
  const xTop = LOG_TICKS.find((t) => t >= tMax) || tMax
  const xTicks = LOG_TICKS.filter((t) => t <= xTop)
  const step = SUSTAINED_BUCKETS[dataKey]

  const changePeriod = (next, range) => {
    setPeriod(next)
    if (!onPeriodChange) return
    if (next === BASELINE_PERIODS.CUSTOM) {
      const r = range || customRange
      if (r.start && r.end) onPeriodChange(next, r)
      return
    }
    onPeriodChange(next)
  }
  const changeCustom = (field, value) => {
    const next = { ...customRange, [field]: value }
    setCustomRange(next)
    if (next.start && next.end) changePeriod(BASELINE_PERIODS.CUSTOM, next)
  }

  return (
    <div className="glass-dense w-full bg-white dark:bg-surface-darkCard p-6 rounded-3xl border border-slate-200 dark:border-surface-darkBorder shadow-xs">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wider text-slate-900 dark:text-white">
            Longest time at or above
          </h2>
          <p className="text-[10px] text-slate-400 max-w-md">
            The highest value held continuously for at least that long, in {step} {STEP_UNITS[dataKey]} steps
            (not an average). Short drops below count if they add up to at most {Math.round(SUSTAINED_GRACE_FRACTION * 100)}% of the interval.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overlay && hasOverlay(overlay) && (
            <ZonesToggle on={showZones} onToggle={() => setShowZones(!showZones)} estimated={overlay.estimated} />
          )}
          {onPeriodChange && (
            <button
              type="button"
              onClick={() => setShowBaseline(!showBaseline)}
              className={`px-2.5 py-1.5 rounded-xl text-[10px] font-bold border transition ${
                showBaseline
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 border-transparent'
                  : 'bg-transparent text-slate-400 border-slate-200 dark:border-slate-800'
              }`}
            >
              {showBaseline ? <><Icon name="check" /> {periodLabel} enabled</> : `+ Show ${periodLabel}`}
            </button>
          )}
          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900/60 rounded-xl border border-slate-200/60 dark:border-slate-800">
            {visibleMetrics.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setActiveMetric(m.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  metric.key === m.key
                    ? 'bg-orange-500 text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {onPeriodChange && (
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900/60 rounded-xl border border-slate-200/60 dark:border-slate-800">
            {PERIOD_OPTIONS.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => changePeriod(option.key)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition ${
                  period === option.key
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          {period === BASELINE_PERIODS.CUSTOM && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customRange.start}
                onChange={(e) => changeCustom('start', e.target.value)}
                className="px-2 py-1 text-[10px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
              />
              <span className="text-[10px] text-slate-400">to</span>
              <input
                type="date"
                value={customRange.end}
                onChange={(e) => changeCustom('end', e.target.value)}
                className="px-2 py-1 text-[10px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
              />
            </div>
          )}
          {baselineLoading && <span className="text-[10px] font-semibold text-slate-400">Loading baseline…</span>}
          {!baselineLoading && backfillRemaining > 0 && (
            <span className="text-[10px] font-semibold text-slate-400">
              Calculating older rides… {backfillRemaining} left
            </span>
          )}
        </div>
      )}

      <div className="w-full h-72 sm:h-80">
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 10, right: 16, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
              <XAxis
                dataKey="t"
                type="number"
                scale="log"
                domain={[1, xTop]}
                allowDataOverflow
                ticks={xTicks}
                interval={0}
                tickFormatter={formatDurationTick}
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1', opacity: 0.6 }}
                tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 600 }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 600 }}
                domain={['auto', 'auto']}
              />
              {showZones && curveOverlayElements(overlay, 'y', yMax)}
              <Tooltip
                cursor={TOOLTIP_CURSOR_LINE}
                content={
                  <ChartTooltip
                    labelFormatter={(_, pl) => `Held for ${formatSustained(pl[0].payload.t)} or longer`}
                    render={({ payload }) => {
                      const d = payload[0].payload
                      return (
                        <>
                          {d.current != null && (
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-slate-600 dark:text-slate-300">This ride:</span>
                              <span className="font-black" style={{ color: metric.color }}>≥ {d.current} {metric.unit}</span>
                            </div>
                          )}
                          {showBaseline && d.baseline != null && (
                            <div className="flex items-center justify-between gap-4 text-slate-500 dark:text-slate-400">
                              <span>{periodLabel}:</span>
                              <span className="font-bold text-slate-800 dark:text-slate-200">≥ {d.baseline} {metric.unit}</span>
                            </div>
                          )}
                          {showBaseline && d.baseline != null && d.baselineActivityId && (
                            <div className="pt-1 border-t border-slate-200 dark:border-slate-700">
                              <Link
                                href={contextHref(`/activities/${d.baselineActivityId}`)}
                                className="text-[10px] font-bold text-orange-600 dark:text-orange-400 hover:text-orange-500 underline"
                              >
                                View activity{d.baselineActivityTitle ? `: ${d.baselineActivityTitle}` : ''}
                              </Link>
                            </div>
                          )}
                        </>
                      )
                    }}
                  />
                }
              />
              {showBaseline && (
                <Line
                  type="stepBefore"
                  dataKey="baseline"
                  stroke="#64748b"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={false}
                  name={periodLabel}
                />
              )}
              <Line
                type="stepBefore"
                dataKey="current"
                stroke={metric.color}
                strokeWidth={3}
                dot={false}
                activeDot={{ r: 5, fill: metric.color }}
                isAnimationActive={false}
                name="This ride"
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="h-full flex items-center justify-center text-xs font-semibold text-slate-400">
            No data is available for the selected metric ({metric.label}).
          </div>
        )}
      </div>
    </div>
  )
}
