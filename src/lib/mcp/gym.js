// Gym details for the MCP tools (docs/mcp.md): exercises, sets, reps and weight of completed gym sessions
// (gym_exercises / gym_sets, docs in 20270114000000_gym_sets.sql and 20270116000000_gym_editing.sql) and of
// planned gym workouts (planned_workouts.gym_exercises, 20270196000000_mcp_gym.sql). Pure: input
// normalisation and output views, no I/O.

import { buildSavePayload, toEditable, gymSummary, bestSet, bodyweightPct, VELOCITY_FIELDS, MAX_EXERCISES } from '../gymDetail.js'

export const MAX_PLANNED_EXERCISES = 50
export const MAX_PLANNED_SETS = 300
export const MAX_SHORTHAND_SETS = 50

// Set fields a tool caller may give per set (or once on the exercise as the default for all its sets).
export const SET_FIELDS = Object.freeze(['kind', 'reps', 'weight_kg', 'duration_s', 'rest_s', 'rpe', 'rir', 'tempo', 'side', 'load_mode', 'notes'])
const PLANNED_SET_FIELDS = Object.freeze([...SET_FIELDS, 'reps_max'])
const EXERCISE_FIELDS = Object.freeze(['name', 'notes', 'sets'])
// Completed sessions only: the share of body weight a bodyweight / assisted set moves (push-up ~65).
const SESSION_EXERCISE_FIELDS = Object.freeze([...EXERCISE_FIELDS, 'bodyweight_pct'])

class GymInputError extends Error {}
const fail = (m) => { throw new GymInputError(m) }

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)

/**
 * Tool input -> list of { name, notes, sets: [setFields] }. `sets` is either a list of set objects or a count
 * (shorthand: "3 sets of 5 @ 100 kg" = { name, sets: 3, reps: 5, weight_kg: 100 }). Set fields given on the
 * exercise are the defaults of every set (a set's own value wins).
 */
function expandExercises(list, { planned }) {
  if (!Array.isArray(list)) fail('exercises must be a list')
  const setFields = planned ? PLANNED_SET_FIELDS : SET_FIELDS
  const exerciseFields = planned ? EXERCISE_FIELDS : SESSION_EXERCISE_FIELDS
  return list.map((ex, i) => {
    if (!isPlainObject(ex)) fail(`exercises[${i}] must be an object`)
    for (const k of Object.keys(ex)) {
      if (!exerciseFields.includes(k) && !setFields.includes(k)) fail(`exercises[${i}]: unknown field ${k}`)
    }
    if (typeof ex.name !== 'string' || !ex.name.trim()) fail(`exercises[${i}] needs a name`)
    if (ex.notes != null && typeof ex.notes !== 'string') fail(`${ex.name}: notes must be a string`)
    if (ex.bodyweight_pct != null && (typeof ex.bodyweight_pct !== 'number' || !Number.isFinite(ex.bodyweight_pct))) fail(`${ex.name}: bodyweight_pct must be a number`)
    const defaults = {}
    // `notes` on the exercise are the exercise's notes, never copied to its sets.
    for (const k of setFields) if (k !== 'notes' && ex[k] !== undefined) defaults[k] = ex[k]
    let sets
    if (ex.sets == null) sets = Object.keys(defaults).length ? [{}] : []
    else if (typeof ex.sets === 'number') {
      if (!Number.isInteger(ex.sets) || ex.sets < 1 || ex.sets > MAX_SHORTHAND_SETS) fail(`${ex.name}: sets must be a list or a count between 1 and ${MAX_SHORTHAND_SETS}`)
      sets = Array.from({ length: ex.sets }, () => ({}))
    } else if (Array.isArray(ex.sets)) sets = ex.sets
    else fail(`${ex.name}: sets must be a list or a count`)
    return {
      name: ex.name,
      notes: ex.notes ?? null,
      ...(planned ? {} : { bodyweight_pct: ex.bodyweight_pct ?? null }),
      sets: sets.map((s, j) => {
        if (!isPlainObject(s)) fail(`${ex.name}, set ${j + 1} must be an object`)
        for (const k of Object.keys(s)) if (!setFields.includes(k)) fail(`${ex.name}, set ${j + 1}: unknown field ${k}`)
        for (const k of ['reps', 'reps_max', 'weight_kg', 'duration_s', 'rest_s', 'rpe', 'rir']) {
          const v = s[k] !== undefined ? s[k] : defaults[k]
          if (v != null && (typeof v !== 'number' || !Number.isFinite(v))) fail(`${ex.name}, set ${j + 1}: ${k} must be a number`)
        }
        return { ...defaults, ...s }
      }),
    }
  })
}

/** Completed session input -> save_gym_session payload (the app editor's own validation). */
export function gymSessionArg(v) {
  if (v == null) fail('exercises is required')
  const list = expandExercises(v, { planned: false })
  if (!list.length) fail('Give at least one exercise')
  const out = buildSavePayload(list)
  if (out.error) fail(out.error)
  return out.exercises.map(({ catalogue_id, bodyweight_pct, ...ex }) => (bodyweight_pct != null ? { ...ex, bodyweight_pct } : ex))
}

/**
 * Planned gym input -> what planned_workouts.gym_exercises stores (null = clear, for [] or null). Same rules as a
 * completed session plus reps_max (a range "8-10 reps" = reps 8, reps_max 10); no timing or velocity fields.
 */
export function plannedGymArg(v) {
  if (v === null) return null
  const list = expandExercises(v, { planned: true })
  if (!list.length) return null
  if (list.length > MAX_PLANNED_EXERCISES) fail(`At most ${MAX_PLANNED_EXERCISES} exercises`)
  const total = list.reduce((n, ex) => n + ex.sets.length, 0)
  if (total > MAX_PLANNED_SETS) fail(`At most ${MAX_PLANNED_SETS} sets`)
  const out = buildSavePayload(list)
  if (out.error) fail(out.error)
  return out.exercises.map((ex, i) => {
    const cleaned = {
      name: ex.name,
      ...(ex.notes ? { notes: ex.notes } : {}),
      sets: ex.sets.map((s, j) => {
        const src = list[i].sets[j]
        const reps = s.reps
        const repsMax = src.reps_max ?? null
        if (repsMax != null) {
          if (!Number.isInteger(repsMax) || repsMax < 1 || repsMax >= 10000) fail(`${ex.name}, set ${j + 1}: reps_max must be a whole number`)
          if (reps == null || repsMax < reps) fail(`${ex.name}, set ${j + 1}: reps_max needs reps and must not be below it`)
        }
        return compactSet({ ...s, reps_max: repsMax === reps ? null : repsMax, start_time: null, metrics: null })
      }),
    }
    return cleaned
  })
}

export const isGymInputError = (err) => err instanceof GymInputError

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** Drops empty values and defaults so the output stays small ('working' / 'weighted' are implied). */
function compactSet(s) {
  const out = {}
  if (s.kind && s.kind !== 'working') out.kind = s.kind
  for (const k of ['reps', 'reps_max', 'weight_kg', 'duration_s', 'rest_s', 'rpe', 'rir']) {
    const v = num(s[k])
    if (v != null) out[k] = v
  }
  if (s.load_mode && s.load_mode !== 'weighted') out.load_mode = s.load_mode
  for (const k of ['tempo', 'side', 'notes']) if (s[k]) out[k] = s[k]
  const m = s.metrics && typeof s.metrics === 'object' ? s.metrics : null
  if (m) {
    const metrics = {}
    for (const f of VELOCITY_FIELDS) if (num(m[f.key]) != null) metrics[f.key] = num(m[f.key])
    if (num(m.height_cm) != null) metrics.height_cm = num(m.height_cm)
    if (Object.keys(metrics).length) out.metrics = metrics
  }
  return out
}

const kg = (v) => `${Math.round(v * 10) / 10} kg`

function setLabel(s) {
  const reps = s.reps != null ? (s.reps_max != null && s.reps_max !== s.reps ? `${s.reps}-${s.reps_max}` : `${s.reps}`) : null
  const load = s.load_mode === 'bodyweight' ? (s.weight_kg ? `BW + ${kg(s.weight_kg)}` : 'BW')
    : s.load_mode === 'assisted' ? (s.weight_kg ? `assisted ${kg(s.weight_kg)}` : 'assisted')
      : s.weight_kg != null ? kg(s.weight_kg) : null
  const parts = []
  if (reps) parts.push(reps)
  else if (s.duration_s != null) parts.push(`${Math.round(s.duration_s)}s`)
  else parts.push('?')
  let label = parts.join('')
  if (load) label += ` @ ${load}`
  if (s.rpe != null) label += ` RPE ${s.rpe}`
  else if (s.rir != null) label += ` RIR ${s.rir}`
  return label
}

/** Sets -> "warm-up 1x5 @ 60 kg, 3x5 @ 100 kg, 1x3 @ 110 kg" (consecutive equal sets grouped). */
export function setsLine(sets) {
  const groups = []
  for (const s of sets || []) {
    const label = `${s.kind && s.kind !== 'working' ? `${s.kind === 'warmup' ? 'warm-up' : s.kind} ` : ''}${s.side ? `${s.side} ` : ''}${setLabel(s)}`
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.n++
    else groups.push({ label, n: 1 })
  }
  return groups.map((g) => {
    const m = g.label.match(/^((?:warm-up |drop |failure )?(?:left |right )?)(.*)$/)
    return `${m[1]}${g.n}x${m[2]}`
  }).join(', ')
}

/**
 * A loaded gym detail (fetchGymDetail) -> tool output: every exercise with its sets (rest folded into rest_s),
 * a one-line summary, the best estimated 1RM (Epley, an ESTIMATE, on the whole load: body weight x share + added
 * weight for bodyweight sets) and the session totals (volume counts bodyweight sets the same way).
 */
export function gymDetailView(detail, { edited = null } = {}) {
  if (!detail?.exercises?.length) return null
  const bodyKg = detail.bodyKg ?? null
  const editable = toEditable(detail)
  const totals = gymSummary({ exercises: editable }, { bodyKg })
  return {
    exercises: editable.map((ex) => {
      const sets = ex.sets.map(compactSet)
      const best = bestSet(ex, 'epley', { bodyKg })
      const usesBody = ex.sets.some((s) => s.load_mode === 'bodyweight' || s.load_mode === 'assisted')
      return {
        name: ex.name,
        ...(ex.category ? { category: ex.category } : {}),
        ...(ex.notes ? { notes: ex.notes } : {}),
        ...(usesBody ? { bodyweight_pct: bodyweightPct(ex) } : {}),
        summary: setsLine(sets),
        sets,
        ...(best ? { estimated_1rm_kg: best.e1rm } : {}),
      }
    }),
    totals: {
      exercises: totals.exercises, sets: totals.sets, reps: totals.reps, volume_kg: totals.volumeKg,
      ...(bodyKg ? { body_weight_kg: bodyKg } : {}),
      ...(totals.bodyweightMissing ? { note: 'No body weight known: bodyweight sets count their added weight only.' } : {}),
    },
    edited_by_hand: edited ? { at: edited.edited_at || null, by_coach: !!edited.edited_by_coach } : false,
  }
}

/** Compact per-exercise lines for list_activities: [{ name, sets }] with sets as setsLine. */
export function gymSummaryLines(detail) {
  if (!detail?.exercises?.length) return null
  return toEditable(detail).map((ex) => ({ name: ex.name, sets: setsLine(ex.sets.map(compactSet)) }))
}

/** planned_workouts.gym_exercises -> tool output (each exercise with its one-line summary). */
export function plannedGymView(list) {
  if (!Array.isArray(list) || !list.length) return null
  return list.map((ex) => ({
    name: ex.name,
    ...(ex.notes ? { notes: ex.notes } : {}),
    summary: setsLine(ex.sets || []),
    sets: (ex.sets || []).map(compactSet),
  }))
}

export { MAX_EXERCISES }
