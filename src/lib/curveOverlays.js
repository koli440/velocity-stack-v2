// src/lib/curveOverlays.js
//
// Athlete zones and thresholds projected onto the curve charts (durational and sustained):
// power zones Z1-Z6 as shaded bands, FTP / LT1 / LT2 power and LT1 / LT2 heart rate as lines.
// Everything comes from the activity's own snapshots (FTP, LT, zone percentages and weight valid
// on the ride's date), the same source as the zones elsewhere on the activity page.
// Cadence, speed and torque have no athlete thresholds yet, so they get no overlay.

import { zonesFromActivity, zoneRanges } from './powerZones.js'
import { ltFromActivity } from './lactateThresholds.js'
import { wattsPerKg } from './wkg.js'

// Bright enough to read as bands on the dark theme as well as the light one.
export const ZONE_COLORS = ['#60a5fa', '#22c55e', '#facc15', '#fb923c', '#f43f5e', '#d946ef']

/**
 * @param {string} metric - chart metric key: Power | PowerWkg | HeartRate | Cadence | Speed | Torque
 * @param {object|null} activity - activity row (snapshot columns)
 * @param {{ weightKg?: number|null }} [options] - weight for the W/kg view
 * @returns {{ bands: { label: string, from: number, to: number|null, color: string }[],
 *   lines: { label: string, value: number }[], estimated: boolean }}
 */
export function curveOverlays(metric, activity, { weightKg = null } = {}) {
  const empty = { bands: [], lines: [], estimated: false }
  if (!activity) return empty
  const lt = ltFromActivity(activity) || {}

  if (metric === 'Power' || metric === 'PowerWkg') {
    const perKg = metric === 'PowerWkg'
    const conv = (w) => (w == null ? null : perKg ? wattsPerKg(w, weightKg) : Math.round(w))
    if (perKg && !weightKg) return empty
    const zones = zonesFromActivity(activity, lt)
    const bands = zoneRanges(zones).map((r) => ({
      label: r.label,
      from: conv(r.minW ?? 0),
      to: r.maxW == null ? null : conv(r.maxW),
      color: ZONE_COLORS[r.zone - 1],
    }))
    const lines = [
      ['FTP', activity.ftp_at_activity_w],
      ['LT1', lt.lt1Power],
      ['LT2', lt.lt2Power],
    ]
      .map(([label, w]) => ({ label, value: Number(w) > 0 ? conv(Number(w)) : null }))
      .filter((l) => l.value != null)
    // FTP and LT2 often coincide; keep one line per value.
    const seen = new Set()
    const unique = lines.filter((l) => (seen.has(l.value) ? false : seen.add(l.value)))
    return { bands, lines: unique, estimated: !!zones?.estimated }
  }

  if (metric === 'HeartRate') {
    const lines = [
      ['LT1', lt.lt1Hr],
      ['LT2', lt.lt2Hr],
    ]
      .filter(([, v]) => Number(v) > 0)
      .map(([label, v]) => ({ label, value: Math.round(Number(v)) }))
    return { bands: [], lines, estimated: false }
  }

  return empty
}

/** True when the metric has anything to show. */
export function hasOverlay(o) {
  return !!o && (o.bands.length > 0 || o.lines.length > 0)
}
