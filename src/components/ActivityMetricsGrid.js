'use client'

// Complete set of activity metrics (issue #11): time, distance, power (incl. averages across
// different windows), heart rate, cadence, torque, elevation and load indicators.
//
// issue #20: these metrics used to be duplicated by a separate BenchmarkCards block above
// this grid (Peak Power/Max Watts, Max Cadence/Cadence Peak, Peak Torque, Max Speed/Top Speed).
// Instead of two visually similar sections next to each other, the comparison with the
// historical maximum (PB) is now part of the relevant card here (badge + hint), and the
// BenchmarkCards section has been removed.
// Metric groups are additionally color-coded (label color + left card border) to make
// the compact grid easier to scan.
//
// issue #17: a user can hide individual metrics via the "Manage metrics" menu. The selection
// is stored in the profiles.hidden_activity_metrics column (the same place as other
// user preferences - theme_preference, ftp_w, ...), not in localStorage.

import { useEffect, useMemo, useRef, useState } from 'react'
import { formatTime } from '../lib/dateFormat'
import { supabase } from '../lib/supabase'
import { activityLtSummary, fetchLtHistory } from '../lib/lactateThresholds'
import { formatZoneRange, zoneBreakdown, zonesFromActivity } from '../lib/powerZones'
import { weightFromActivity } from '../lib/weightHistory'
import { ftpFromActivity } from '../lib/ftpHistory'
import { wattsPerKg } from '../lib/wkg'
import Icon from './Icon'
import { activityLoad } from '../lib/fitnessForm'
import { formatSwimDistance, formatSwimPace } from '../lib/swim'

const HR_LOAD_TYPES = ['run', 'swim', 'ski', 'skate', 'other']

function formatDuration(totalSeconds) {
  if (totalSeconds == null) return '—'
  const s = Math.round(totalSeconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}h ${m}m ${sec}s`
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
}

function formatDistance(meters) {
  if (meters == null) return '—'
  return `${(meters / 1000).toFixed(2)} km`
}

function formatValue(value, unit, decimals = 0) {
  if (value == null) return '—'
  const num = decimals > 0 ? Number(value).toFixed(decimals) : Math.round(value)
  return `${num} ${unit}`
}

// Color-coded metric groups - same palette as the former BenchmarkCards
// (purple for power, amber for torque/load, sky blue for speed/time).
const GROUP_COLORS = {
  'Time & Distance': { border: 'border-l-sky-400', label: 'text-sky-500 dark:text-sky-400' },
  Power: { border: 'border-l-purple-400', label: 'text-purple-500 dark:text-purple-400' },
  Load: { border: 'border-l-amber-400', label: 'text-amber-500 dark:text-amber-400' },
  'Heart Rate & Cadence': { border: 'border-l-rose-400', label: 'text-rose-500 dark:text-rose-400' },
}
const DEFAULT_GROUP_COLOR = { border: 'border-l-slate-300 dark:border-l-slate-700', label: 'text-slate-600 dark:text-slate-300' }

function MetricCard({ label, value, hint, badge, accent = DEFAULT_GROUP_COLOR }) {
  return (
    <div
      className={`p-3 rounded-xl bg-white dark:bg-surface-darkCard border border-slate-200 dark:border-surface-darkBorder border-l-4 ${accent.border} space-y-0.5`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className={`text-xs uppercase font-bold block ${accent.label}`}>{label}</span>
        {badge}
      </div>
      <div className="text-base font-black text-slate-900 dark:text-white break-words">{value}</div>
      {hint && <div className="text-xs text-slate-600 dark:text-slate-300">{hint}</div>}
    </div>
  )
}

// For activities without a speed sensor we indicate directly under the metric how the speed/
// distance was derived - see issue #12 discussion (fixed-gear cadence vs. GPS vs. road bike
// with freewheel). A compact "hint" under the value is more precise and economical than one
// big badge in the page header.
const SPEED_SOURCE_HINTS = {
  sensor: 'Speed sensor',
  gps: 'Estimated from GPS',
  derived_from_cadence: 'Estimated from cadence',
  unavailable: 'Data not available',
}

function speedSourceHint(speedSource) {
  return SPEED_SOURCE_HINTS[speedSource]
}

// Badge comparing the current value with the rider's historical maximum (formerly BenchmarkCards).
// New All-time PB -> green badge, otherwise percentage of the personal maximum.
function pbBadge(current, master) {
  if (current == null || master == null) return null
  const pct = Math.round((current / master) * 100)
  const isPB = current >= master

  if (isPB) {
    return (
      <span className="text-[9px] font-black py-0.5 px-1.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 whitespace-nowrap">
        <Icon name="trophy" size={12} /> PB
      </span>
    )
  }

  return (
    <span className="text-[9px] font-bold py-0.5 px-1.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 whitespace-nowrap">
      {pct}% PB
    </span>
  )
}

// Lactate thresholds valid on the activity's date (issue #121) and time spent around them.
function ltMetrics(summary) {
  if (!summary) return []
  const { lt, power, hr } = summary
  const pair = (a, b, unit) => (a == null && b == null ? null : `${a ?? '—'} / ${b ?? '—'} ${unit}`)
  const out = []
  const powerPair = pair(lt.lt1Power, lt.lt2Power, 'W')
  const hrPair = pair(lt.lt1Hr, lt.lt2Hr, 'bpm')
  if (powerPair) out.push({ id: 'lt_power', group: 'Power', label: 'LT1 / LT2 Power', value: powerPair, hint: 'Thresholds at activity date' })
  if (hrPair) out.push({ id: 'lt_hr', group: 'Heart Rate & Cadence', label: 'LT1 / LT2 HR', value: hrPair, hint: 'Thresholds at activity date' })
  power.forEach((z) =>
    out.push({ id: `lt_power_${z.id}`, group: 'Power', label: `Time ${z.label} (power)`, value: formatDuration(z.seconds) })
  )
  hr.forEach((z) =>
    out.push({ id: `lt_hr_${z.id}`, group: 'Heart Rate & Cadence', label: `Time ${z.label} (HR)`, value: formatDuration(z.seconds) })
  )
  return out
}

// Power zones (issue #194): time in Z1-Z6 from the activity's own zone snapshot (LT, FTP, boundaries).
function zoneMetrics(activity, ltSummary) {
  const zones = zonesFromActivity(activity, ltSummary?.lt)
  if (!zones) return []
  return zoneBreakdown(activity?.time_series?.watts, zones).map((z) => ({
    id: `zone_${z.zone}`,
    group: 'Power',
    label: `Time ${z.label} ${z.name}`,
    value: formatDuration(z.seconds),
    hint: `${formatZoneRange(z)} · ${z.pct}%${zones.estimated ? ' · est. from FTP' : ''}`,
  }))
}

// Power-to-weight (issue #143): uses the activity's own weight / FTP / LT snapshots; empty without a weight.
function wkgMetrics(activity, ltSummary, powerCurve, windows) {
  const kg = weightFromActivity(activity)
  if (!kg) return []
  const fmt = (w) => {
    const v = wattsPerKg(w, kg)
    return v == null ? '—' : `${v.toFixed(2)} W/kg`
  }
  const hint = `At ${kg} kg`
  const out = [
    { id: 'weight', group: 'Power', label: 'Body Weight', value: `${kg} kg`, hint: 'Weight at activity date' },
    { id: 'avg_wkg', group: 'Power', label: 'Avg W/kg', value: fmt(activity?.avg_power_w), hint },
    { id: 'np_wkg', group: 'Power', label: 'Normalized W/kg', value: fmt(activity?.normalized_power_w), hint },
    ...windows.map((win) => ({ id: `avg_wkg_${win}`, group: 'Power', label: `Avg W/kg @${win}`, value: fmt(powerCurve[win]), hint })),
  ]
  const ftp = ftpFromActivity(activity)
  if (ftp) out.push({ id: 'ftp_wkg', group: 'Power', label: 'FTP W/kg', value: fmt(ftp), hint: `${ftp} W at activity date` })
  const lt = ltSummary?.lt
  if (lt?.lt1Power) out.push({ id: 'lt1_wkg', group: 'Power', label: 'LT1 W/kg', value: fmt(lt.lt1Power), hint: `${lt.lt1Power} W` })
  if (lt?.lt2Power) out.push({ id: 'lt2_wkg', group: 'Power', label: 'LT2 W/kg', value: fmt(lt.lt2Power), hint: `${lt.lt2Power} W` })
  return out
}

function pbHint(master, unit) {
  return master != null ? `Historical max: ${master} ${unit}` : undefined
}

export default function ActivityMetricsGrid({ activity, curvesMap = {}, masterCurves = {} }) {
  const powerCurve = useMemo(() => curvesMap?.Power || {}, [curvesMap])
  const powerWindows = ['15s', '30s', '1m', '5m', '15m', '30m']

  const startTime = activity?.start_time || activity?.activity_date
  const hasFtp = activity?.intensity_factor != null && activity?.training_load != null
  const speedHint = speedSourceHint(activity?.speed_source)
  const ltSummary = useMemo(() => activityLtSummary(activity), [activity])
  // LT history for the heart-rate load estimate when the activity has no LT2 snapshot (threshold set later),
  // exactly what the Fitness page uses. RLS returns nothing for activities the viewer may not see thresholds of.
  const [ltHistory, setLtHistory] = useState([])
  const needsLtHistory = Boolean(activity?.user_id) && activity?.activity_type !== 'gym' && activity?.training_load == null && activity?.lt2_hr_at_activity == null
  useEffect(() => {
    if (!needsLtHistory) return undefined
    let cancelled = false
    fetchLtHistory(supabase, activity.user_id)
      .then(({ history }) => { if (!cancelled) setLtHistory(history || []) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [needsLtHistory, activity?.user_id])

  // Historical maxima for the comparison badge (see former BenchmarkCards)
  const powerMaster5s = masterCurves?.Power?.['5s'] ?? null
  const cadenceMaster1s = masterCurves?.Cadence?.['1s'] ?? null
  const speedMaster5s = masterCurves?.Speed?.['5s'] ?? null
  const torqueMaster1s = masterCurves?.Torque?.['1s'] ?? null

  const [userId, setUserId] = useState(null)
  const [hiddenIds, setHiddenIds] = useState([])
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)

  // Load the signed-in user and their stored preference for hidden metrics from profiles.
  useEffect(() => {
    let cancelled = false

    const loadPreference = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (cancelled || !user) return

      setUserId(user.id)

      const { data } = await supabase
        .from('profiles')
        .select('hidden_activity_metrics')
        .eq('id', user.id)
        .maybeSingle()

      if (!cancelled && Array.isArray(data?.hidden_activity_metrics)) {
        setHiddenIds(data.hidden_activity_metrics)
      }
    }

    loadPreference()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const toggleMetric = async (id) => {
    const next = hiddenIds.includes(id) ? hiddenIds.filter((x) => x !== id) : [...hiddenIds, id]
    setHiddenIds(next)

    if (!userId) return
    const { error } = await supabase
      .from('profiles')
      .update({ hidden_activity_metrics: next, updated_at: new Date().toISOString() })
      .eq('id', userId)

    if (error) {
      console.warn('Failed to save hidden metrics preference:', error.message)
    }
  }

  // Flat array of metric definitions - allows simple filtering by hidden IDs
  // and is also the single place where "what is a metric" is defined (for menu and render).
  const metrics = useMemo(() => {
    return [
      {
        id: 'start_time',
        group: 'Time & Distance',
        label: 'Start Time',
        value: startTime
          ? formatTime(startTime)
          : '—',
      },
      { id: 'distance', group: 'Time & Distance', label: 'Distance', value: formatDistance(activity?.distance_m), hint: speedHint },
      { id: 'moving_time', group: 'Time & Distance', label: 'Moving Time', value: formatDuration(activity?.moving_time_s), hint: speedHint },
      { id: 'elapsed_time', group: 'Time & Distance', label: 'Elapsed Time', value: formatDuration(activity?.elapsed_time_s) },
      { id: 'avg_speed', group: 'Time & Distance', label: 'Avg Speed', value: formatValue(activity?.avg_speed_kmh, 'km/h', 1), hint: speedHint },
      {
        id: 'max_speed',
        group: 'Time & Distance',
        label: 'Max Speed',
        value: formatValue(activity?.max_speed_kmh, 'km/h', 1),
        hint: pbHint(speedMaster5s, 'km/h') || speedHint,
        badge: pbBadge(activity?.max_speed_kmh, speedMaster5s),
      },

      { id: 'avg_power', group: 'Power', label: 'Avg Power', value: formatValue(activity?.avg_power_w, 'W') },
      { id: 'normalized_power', group: 'Power', label: 'Normalized Power', value: formatValue(activity?.normalized_power_w, 'W') },
      {
        id: 'max_power',
        group: 'Power',
        label: 'Peak Power',
        value: formatValue(activity?.max_power_w, 'W'),
        hint: pbHint(powerMaster5s, 'W'),
        badge: pbBadge(activity?.max_power_w, powerMaster5s),
      },
      ...powerWindows.map((win) => ({
        id: `avg_power_${win}`,
        group: 'Power',
        label: `Avg Power @${win}`,
        value: formatValue(powerCurve[win], 'W'),
      })),

      {
        id: 'intensity_factor',
        group: 'Load',
        label: 'Intensity Factor',
        value: hasFtp ? activity.intensity_factor.toFixed(2) : '—',
        hint: !hasFtp ? 'Set FTP in settings' : undefined,
      },
      {
        id: 'training_load',
        group: 'Load',
        label: 'Training Load',
        value: hasFtp ? Math.round(activity.training_load) : '—',
        hint: !hasFtp ? 'Set FTP in settings' : undefined,
      },
      { id: 'elevation_gain', group: 'Load', label: 'Elevation Gain', value: formatValue(activity?.elevation_gain_m, 'm') },
      { id: 'elevation_loss', group: 'Load', label: 'Elevation Loss', value: formatValue(activity?.elevation_loss_m, 'm') },

      { id: 'avg_hr', group: 'Heart Rate & Cadence', label: 'Avg HR', value: formatValue(activity?.avg_hr, 'bpm') },
      { id: 'max_hr', group: 'Heart Rate & Cadence', label: 'Max HR', value: formatValue(activity?.max_hr, 'bpm') },
      { id: 'avg_cadence', group: 'Heart Rate & Cadence', label: 'Avg Cadence', value: formatValue(activity?.avg_cadence_rpm, 'RPM') },
      {
        id: 'max_cadence',
        group: 'Heart Rate & Cadence',
        label: 'Max Cadence',
        value: formatValue(activity?.max_cadence_rpm, 'RPM'),
        hint: pbHint(cadenceMaster1s, 'RPM'),
        badge: pbBadge(activity?.max_cadence_rpm, cadenceMaster1s),
      },
      { id: 'avg_torque', group: 'Heart Rate & Cadence', label: 'Avg Torque', value: formatValue(activity?.avg_torque_nm, 'Nm', 1) },
      {
        id: 'peak_torque',
        group: 'Heart Rate & Cadence',
        label: 'Peak Torque',
        value: formatValue(activity?.peak_torque_nm, 'Nm', 1),
        hint: pbHint(torqueMaster1s, 'Nm'),
        badge: pbBadge(activity?.peak_torque_nm, torqueMaster1s),
      },
      ...ltMetrics(ltSummary),
      ...zoneMetrics(activity, ltSummary),
      ...wkgMetrics(activity, ltSummary, powerCurve, powerWindows),
    ]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity, ltSummary, hasFtp, powerCurve, speedHint, startTime, powerMaster5s, cadenceMaster1s, speedMaster5s, torqueMaster1s])

  if (!activity) return null

  const isSwim = activity.activity_type === 'swim'
  // Runs, swims, Nordic skiing, skating and Other have no cycling FTP load: show the load the
  // Fitness page and calendar count (activityLoad), never the "Set FTP" hint.
  // Rides without a power load (no FTP, no power) fall back to the same estimate.
  const hrLoaded = HR_LOAD_TYPES.includes(activity.activity_type) || (activity.activity_type !== 'gym' && activity.training_load == null)
  const hrLoad = hrLoaded ? activityLoad(activity, ltHistory) : null
  const hrLoadMetric = (m) => ({
    ...m,
    value: hrLoad ? `${hrLoad.estimated ? '~' : ''}${Math.round(hrLoad.load)}` : '—',
    hint: hrLoad ? (hrLoad.estimated ? 'Estimated from heart rate' : undefined) : 'Needs heart rate and an LT2 heart rate (or FTP for power)',
  })
  const swimIds = ['start_time', 'distance', 'swim_pace', 'moving_time', 'elapsed_time', 'training_load', 'avg_hr', 'max_hr']
  const swimDist = isSwim ? formatSwimDistance(activity.distance_m) : null
  const swimPace = isSwim ? formatSwimPace(activity.distance_m, activity.moving_time_s) : null
  const withLoad = hrLoaded ? metrics.map((m) => (m.id === 'training_load' ? hrLoadMetric(m) : m)) : metrics
  const shown = isSwim
    ? withLoad
        .filter((m) => swimIds.includes(m.id))
        .map((m) => (m.id === 'distance' ? { ...m, value: swimDist ? `${swimDist.value} ${swimDist.unit}` : '—' } : m))
    : withLoad
  if (isSwim) {
    const at = shown.findIndex((m) => m.id === 'distance')
    shown.splice(at + 1, 0, { id: 'swim_pace', group: 'Time & Distance', label: 'Pace /100 m', value: swimPace || '—' })
  }
  const visibleMetrics = shown.filter((m) => !hiddenIds.includes(m.id))
  const groups = []
  visibleMetrics.forEach((m) => {
    let group = groups.find((g) => g.name === m.group)
    if (!group) {
      group = { name: m.group, items: [] }
      groups.push(group)
    }
    group.items.push(m)
  })

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 dark:text-white flex items-center gap-2">
          <Icon name="chart" /> Activity Metrics
        </h3>

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="min-h-[44px] lg:min-h-0 py-1.5 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs uppercase tracking-wider transition flex items-center gap-1.5"
          >
            <Icon name="settings" /> Manage Metrics
            {hiddenIds.length > 0 && (
              <span className="text-[9px] font-black py-0.5 px-1.5 rounded-full bg-orange-500/10 text-orange-500">
                {hiddenIds.length} hidden
              </span>
            )}
          </button>

          {menuOpen && (
            <div className="glass-popover absolute right-0 mt-2 w-64 max-w-[calc(100vw-2rem)] max-h-80 overflow-y-auto rounded-2xl bg-white dark:bg-surface-darkCard border border-slate-200 dark:border-surface-darkBorder shadow-lg z-20 p-2 space-y-1">
              {metrics.map((m) => {
                const isHidden = hiddenIds.includes(m.id)
                return (
                  <label
                    key={m.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-xs"
                  >
                    <input type="checkbox" checked={!isHidden} onChange={() => toggleMetric(m.id)} className="rounded" />
                    <span className={isHidden ? 'text-slate-400' : 'text-slate-800 dark:text-slate-200 font-semibold'}>
                      {m.label}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {groups.length === 0 && (
        <p className="text-xs text-slate-400 italic">All metrics are hidden. Reveal them via “Manage Metrics”.</p>
      )}

      {groups.map((group) => {
        const accent = GROUP_COLORS[group.name] || DEFAULT_GROUP_COLOR
        return (
          <div key={group.name} className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {group.items.map((m) => (
              <MetricCard key={m.id} label={m.label} value={m.value} hint={m.hint} badge={m.badge} accent={accent} />
            ))}
          </div>
        )
      })}
    </div>
  )
}
