// src/lib/zwiftWorkout.js
//
// Pure converter from a planned workout (see plannedWorkouts.js) to a Zwift workout file (.zwo). Zwift does not
// read workouts from Garmin, so riders download the file and drop it into Documents/Zwift/Workouts/<Zwift ID>
// (FulGaz imports the same file). Like the other converters nothing is dropped silently: whatever .zwo cannot
// express becomes a warning, and the step keeps its length as a free ride.
//
// .zwo targets are always fractions of FTP. Two export modes:
//  - 'pct_ftp': fractions of the rider's FTP, so Zwift scales them with the FTP set in Zwift.
//    %FTP bands are written as they are; %LT1, %LT2, zones and W are converted to watts from the rider's
//    Velocity Stack numbers (pushPower.js) and divided by the Velocity Stack FTP.
//  - 'watts': the same fractions plus <ftpOverride> with the Velocity Stack FTP, so Zwift rides the exact
//    watts computed from our thresholds, whatever FTP is set in Zwift.
//
// Mapping:
//  - A band becomes its mid-point (single-sided bands use their bound); cadence bands set Cadence.
//  - A repeated work/recovery pair becomes IntervalsT; other repeats are unrolled; sets are written one after another.
//  - Warm-up / cool-down (duration only in our DSL) become Zwift's usual ramps.
//  - Heart-rate, speed, W/kg and best-effort targets have no .zwo power target: FreeRide of the same length.
//  - Distance steps cannot be timed for a bike workout in Zwift: left out with a warning.
//  - Workouts without steps (free text, fixed track patterns) cannot be exported.

import { bandToWatts, basisFromFtp, buildPowerBasis, MISSING_POWER_NOTE } from './pushPower.js'
import { parseStructure, loadContextAt } from './plannedWorkouts.js'

export const ZWIFT_EXPORT_MODES = Object.freeze(['pct_ftp', 'watts'])
export const DEFAULT_ZWIFT_EXPORT_MODE = 'pct_ftp'
export const ZWIFT_DISCIPLINES = ['ride', 'track']
export const ZWIFT_AUTHOR = 'Velocity Stack'

const WARMUP_RAMP = [0.45, 0.7]
const COOLDOWN_RAMP = [0.65, 0.4]
const MAX_DESCRIPTION = 2000

export const normalizeZwiftMode = (mode) => (ZWIFT_EXPORT_MODES.includes(mode) ? mode : DEFAULT_ZWIFT_EXPORT_MODE)

const r3 = (n) => Math.round(n * 1000) / 1000
const mid = (lo, hi) => (lo != null && hi != null ? (lo + hi) / 2 : hi ?? lo)

export function xmlEscape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
    // Control characters other than tab/newline are not allowed in XML 1.0.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
}

/** Power of a step as a fraction of FTP, or { power: null, note } when it has none. */
function stepPower(step, ctx) {
  const { bandType: t, powerMin: lo, powerMax: hi } = step
  if (t === 'cadence_rpm') return { power: null, cadence: Math.round(mid(lo, hi)) || null }
  if (t === 'pct_ftp') {
    const m = mid(lo, hi)
    return m == null ? { power: null } : { power: m / 100 }
  }
  if (['pct_lt1', 'pct_lt2', 'zone', 'watts'].includes(t)) {
    if (!ctx.basis.ftp) return { power: null, note: MISSING_POWER_NOTE }
    if (t === 'watts') {
      const m = mid(lo, hi)
      return m == null ? { power: null } : { power: m / ctx.basis.ftp }
    }
    const w = bandToWatts(step, ctx.basis)
    const m = w ? mid(w.min, w.max) : null
    if (m == null) return { power: null, note: MISSING_POWER_NOTE }
    return { power: m / ctx.basis.ftp, warning: w.warning ? w.warning.replace(/were sent as/, 'were exported as') : null }
  }
  if (t == null) return { power: null }
  return { power: null, note: 'Heart-rate, speed, W/kg and best-effort targets cannot be set in a Zwift workout: those steps are free rides.' }
}

/** One step -> { tag, attrs } or null when it cannot be written. */
function stepElement(step, ctx) {
  if (step.keyBy === 'distance') {
    ctx.warnings.add('Distance steps cannot be timed in a Zwift workout, so they were left out.')
    return null
  }
  const duration = Math.round(Number(step.targetDurationSec) || 0)
  if (!(duration > 0)) return null
  const p = stepPower(step, ctx)
  if (p.note) ctx.warnings.add(p.note)
  if (p.warning) ctx.warnings.add(p.warning)
  if (p.power == null) return { tag: 'FreeRide', attrs: { Duration: duration, ...(p.cadence ? { Cadence: p.cadence } : {}) }, power: null }
  return { tag: 'SteadyState', attrs: { Duration: duration, Power: r3(p.power) }, power: r3(p.power) }
}

const leaves = (items) => items.flatMap((it) => (it.items ? Array.from({ length: it.repeat }, () => leaves(it.items)).flat() : [it]))

/** Repeat `steps` `times`: a work/recovery pair with power targets becomes IntervalsT, everything else is unrolled. */
function repeatElements(steps, times, ctx) {
  const els = steps.map((s) => stepElement(s, ctx)).filter(Boolean)
  if (!els.length) return []
  if (times > 1 && els.length === 2 && els.every((e) => e.tag === 'SteadyState')) {
    const [on, off] = els
    return [{ tag: 'IntervalsT', attrs: { Repeat: times, OnDuration: on.attrs.Duration, OffDuration: off.attrs.Duration, OnPower: on.power, OffPower: off.power } }]
  }
  return Array.from({ length: Math.max(1, times) }, () => els).flat()
}

function mainElements(manifest, ctx) {
  const reps = Math.max(1, Number(manifest.repeat_count) || 1)
  const sets = Math.max(1, Number(manifest.set_count) || 1)
  const out = []
  for (let set = 0; set < sets; set++) {
    if (set > 0 && manifest.set_recovery) out.push(...repeatElements([manifest.set_recovery], 1, ctx))
    if (reps > 1 || !Array.isArray(manifest.structure) || !manifest.structure.length) {
      out.push(...repeatElements(manifest.steps, reps, ctx))
    } else {
      for (const it of manifest.structure) {
        out.push(...(it.items ? repeatElements(leaves(it.items), Math.max(1, it.repeat), ctx) : repeatElements([it], 1, ctx)))
      }
    }
  }
  return out
}

function manifestOf(workout, warnings) {
  const dsl = String(workout.structure_dsl ?? '').trim()
  let manifest = null
  if (dsl) {
    manifest = parseStructure(dsl).manifest
    if (!manifest) warnings.add('The workout definition could not be read.')
  }
  return manifest || (workout.structure_manifest && typeof workout.structure_manifest === 'object' ? workout.structure_manifest : null)
}

const elementSeconds = (e) => (e.tag === 'IntervalsT' ? e.attrs.Repeat * (e.attrs.OnDuration + e.attrs.OffDuration) : e.attrs.Duration)

function renderElement({ tag, attrs }) {
  const a = Object.entries(attrs).map(([k, v]) => `${k}="${xmlEscape(v)}"`).join(' ')
  return `        <${tag} ${a}/>`
}

/** File name for a workout: "2027-01-12 Sweet spot.zwo" without characters that file systems reject. */
export function zwiftFileName(workout) {
  const day = String(workout?.workout_date ?? '').slice(0, 10)
  const title = String(workout?.title ?? '').replace(/[\\/:*?"<>|\u0000-\u001F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Workout'
  return `${day ? `${day} ` : ''}${title}.zwo`
}

/**
 * @param {object} workout planned workout row
 * @param {{ basis?: object|null, ftp?: number|null, mode?: 'pct_ftp'|'watts' }} [opts] rider power basis (buildPowerBasis)
 * @returns {{ xml: string|null, fileName: string, seconds: number, warnings: string[], error: string|null }}
 */
export function buildZwiftWorkout(workout, { basis = null, ftp = null, mode = DEFAULT_ZWIFT_EXPORT_MODE } = {}) {
  const warnings = new Set()
  const ctx = { basis: basis || basisFromFtp(ftp), warnings }
  const m = normalizeZwiftMode(mode)
  const fileName = zwiftFileName(workout)
  const fail = (error) => ({ xml: null, fileName, seconds: 0, warnings: [...warnings], error })

  if (workout?.discipline && !ZWIFT_DISCIPLINES.includes(workout.discipline)) return fail('Only ride and track workouts can be exported to Zwift.')
  if (m === 'watts' && !ctx.basis.ftp) return fail('Set your FTP in Velocity Stack to export watts targets.')

  const manifest = manifestOf(workout, warnings)
  if (!manifest || !Array.isArray(manifest.steps) || !manifest.steps.length) {
    if (manifest?.pattern) return fail(`The fixed pattern "${String(manifest.pattern).replace(/_/g, ' ')}" has no steps to export.`)
    return fail('This workout has no interval structure to export.')
  }

  const els = []
  if (manifest.warmup_sec > 0) els.push({ tag: 'Warmup', attrs: { Duration: Math.round(manifest.warmup_sec), PowerLow: WARMUP_RAMP[0], PowerHigh: WARMUP_RAMP[1] } })
  els.push(...mainElements(manifest, ctx))
  if (manifest.cooldown_sec > 0) els.push({ tag: 'Cooldown', attrs: { Duration: Math.round(manifest.cooldown_sec), PowerLow: COOLDOWN_RAMP[0], PowerHigh: COOLDOWN_RAMP[1] } })
  if (!els.length) return fail('This workout has no steps Zwift can play.')

  const name = String(workout.title ?? '').trim().slice(0, 80) || 'Workout'
  const description = String(workout.description ?? '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_DESCRIPTION)
  const lines = [
    '<workout_file>',
    `    <author>${xmlEscape(ZWIFT_AUTHOR)}</author>`,
    `    <name>${xmlEscape(name)}</name>`,
    `    <description>${xmlEscape(description)}</description>`,
    '    <sportType>bike</sportType>',
  ]
  if (m === 'watts') lines.push(`    <ftpOverride>${ctx.basis.ftp}</ftpOverride>`)
  lines.push('    <tags>', '        <tag name="VelocityStack"/>', '    </tags>', '    <workout>', ...els.map(renderElement), '    </workout>', '</workout_file>', '')
  return { xml: lines.join('\n'), fileName, seconds: els.reduce((s, e) => s + elementSeconds(e), 0), warnings: [...warnings], error: null }
}

/** Power basis of the rider on `day` from the calendar's load-context bundle ({ ftpHistory, ltHistory, zoneHistory }). */
export function zwiftBasisAt(bundle, day) {
  const c = loadContextAt(bundle, day)
  return buildPowerBasis({ ftp: c?.ftp ?? null, lt: c?.lt ?? null, pcts: c?.zonePcts ?? null })
}

/** Whether a planned workout has something to export (ride/track with steps); cheap check for showing the button. */
export function canExportToZwift(workout) {
  if (!workout || (workout.discipline && !ZWIFT_DISCIPLINES.includes(workout.discipline))) return false
  return Boolean(String(workout.structure_dsl ?? '').trim() || workout.structure_manifest?.steps?.length)
}

/**
 * Bulk export: the files of every exportable, not skipped workout, plus what was left out and why.
 * File names are made unique ("… (2).zwo") so two workouts with the same title on one day both survive.
 * @returns {{ files: { name: string, xml: string }[], skipped: { workout: object, reason: string }[], warnings: string[] }}
 */
export function buildZwiftBundle(workouts, { bundle = null, mode = DEFAULT_ZWIFT_EXPORT_MODE } = {}) {
  const files = []
  const skipped = []
  const warnings = new Set()
  const used = new Set()
  for (const w of workouts || []) {
    if (w.status === 'skipped') continue
    if (!canExportToZwift(w)) continue
    const r = buildZwiftWorkout(w, { basis: zwiftBasisAt(bundle, w.workout_date), mode })
    if (r.error) {
      skipped.push({ workout: w, reason: r.error })
      continue
    }
    r.warnings.forEach((x) => warnings.add(x))
    let name = r.fileName
    for (let i = 2; used.has(name.toLowerCase()); i++) name = r.fileName.replace(/\.zwo$/, ` (${i}).zwo`)
    used.add(name.toLowerCase())
    files.push({ name, xml: r.xml })
  }
  return { files, skipped, warnings: [...warnings] }
}
