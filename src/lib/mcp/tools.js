// MCP tools of Velocity Stack (docs/mcp.md): definitions, input validation, scope checks and thin handlers over a
// `data` adapter (src/lib/server/mcpData.js for Supabase; in-memory fakes in the tests). No I/O of its own.

import {
  PLANNED_DISCIPLINES, PLANNED_TITLE_MAX, PLANNED_DESCRIPTION_MAX, isDayKey, parseStructure, validatePlanned,
  plannedStatus, plannedToEvent, workoutSummary,
} from '../plannedWorkouts.js'
import { RACE_DISCIPLINES, RACE_PRIORITIES, RACE_NAME_MAX, RACE_LOCATION_MAX, RACE_NOTES_MAX, validateRace } from '../calendarRaces.js'
import { NOTE_TITLE_MAX, NOTE_BODY_MAX, validateNote } from '../calendarNotes.js'
import { NOTE_TAGS as COACH_NOTE_TAGS, NOTE_TITLE_MAX as COACH_NOTE_TITLE_MAX, NOTE_BODY_MAX as COACH_NOTE_BODY_MAX, validateNote as validateCoachNote } from '../coachNotes.js'
import { validateMorningCheck, RHR_MIN, RHR_MAX, RMSSD_MIN, RMSSD_MAX, MORNING_NOTE_MAX } from '../morningCheck.js'
import { readinessByDay, baselineFor, addDaysKey, LOOKBACK_DAYS, STATUS_LABELS, GUIDANCE_NOTE } from '../morningReadiness.js'
import { validateFtpEntry } from '../ftpHistory.js'
import { validateWeightEntry, WEIGHT_MIN_KG, WEIGHT_MAX_KG } from '../weightHistory.js'
import { validateLtEntry } from '../lactateThresholds.js'
import { textResult } from './protocol.js'
import { gymSessionArg, plannedGymArg, plannedGymView, isGymInputError } from './gym.js'
import { CP_DEFAULT_DAYS, CP_MAX_DAYS } from '../criticalPower.js'
import { complianceReport, rosterWarnings, addDays, ROSTER_LIMITS, MAX_COMPLIANCE_DAYS } from './coachRoster.js'

export class ToolError extends Error {}
const fail = (message) => { throw new ToolError(message) }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const MAX_RANGE_DAYS = 366
export const MAX_ACTIVITY_RANGE_DAYS = 366
export const MAX_ACTIVITIES = 100
export const MAX_FITNESS_DAYS = 365
export const MESSAGE_MAX = 4000

// ---- Input helpers -----------------------------------------------------------------------------

/** Rejects unknown argument names (typos would otherwise silently do nothing). */
function onlyKeys(args, allowed) {
  for (const k of Object.keys(args || {})) if (!allowed.includes(k)) fail(`Unknown argument: ${k}`)
}

export function uuidArg(v, name, { optional = false } = {}) {
  if (v == null || v === '') {
    if (optional) return null
    fail(`${name} is required`)
  }
  if (typeof v !== 'string' || !UUID_RE.test(v)) fail(`${name} must be a UUID`)
  return v.toLowerCase()
}

export function dayArg(v, name, { optional = false } = {}) {
  if (v == null || v === '') {
    if (optional) return null
    fail(`${name} is required (YYYY-MM-DD)`)
  }
  if (!isDayKey(v)) fail(`${name} must be a date YYYY-MM-DD`)
  const d = new Date(`${v}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail(`${name} is not a valid date`)
  if (v < '2000-01-01' || v > '2100-12-31') fail(`${name} is out of range`)
  return v
}

const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)

export function rangeArgs(args, maxDays) {
  const from = dayArg(args.from, 'from')
  const to = dayArg(args.to, 'to')
  if (to < from) fail('to must not be before from')
  if (dayDiff(from, to) > maxDays) fail(`The range is limited to ${maxDays} days`)
  return { from, to }
}

function intArg(v, name, { min, max, fallback }) {
  if (v == null || v === '') return fallback
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) fail(`${name} must be an integer between ${min} and ${max}`)
  return n
}

function stringArg(v, name, { max, optional = true } = {}) {
  if (v == null) {
    if (optional) return undefined
    fail(`${name} is required`)
  }
  if (typeof v !== 'string') fail(`${name} must be a string`)
  if (max != null && v.trim().length > max) fail(`${name} is limited to ${max} characters`)
  return v
}

/** Runs a gym input normaliser, turning its validation errors into tool errors. */
function gymArg(fn, v) {
  try {
    return fn(v)
  } catch (err) {
    if (isGymInputError(err)) fail(err.message.startsWith('exercises') ? err.message : `exercises: ${err.message}`)
    throw err
  }
}

/** DSL text -> { dsl, manifest } (both null for blank), with the parser's first error as the message. */
export function structureArg(v) {
  if (v == null) return undefined
  if (typeof v !== 'string') fail('structure must be a string in the interval DSL')
  const st = parseStructure(v)
  if (st.errors.length) {
    const e = st.errors[0]
    fail(`structure: ${e.line ? `line ${e.line}: ` : ''}${e.message}`)
  }
  return st.empty ? { dsl: null, manifest: null } : { dsl: st.dsl, manifest: st.manifest }
}

// ---- Output views ------------------------------------------------------------------------------

/**
 * A planned_workouts row -> tool output. `loadContext` is the RIDER's { ftpHistory, ltHistory, zoneHistory }
 * (data.loadContext). Summary, duration and load come from the calendar's own code path (workoutSummary /
 * plannedToEvent with the same load context as useRiderLoadContext), so `estimated_load` is the calendar's "~TL".
 */
export function plannedView(w, today = new Date(), loadContext = null) {
  if (!w) return null
  const summary = workoutSummary(w, loadContext)
  const event = plannedToEvent(w, today, loadContext)
  return {
    id: w.id,
    athlete_id: w.rider_id,
    date: w.workout_date,
    discipline: w.discipline,
    title: w.title,
    description: w.description || '',
    status: plannedStatus(w, today),
    structure: w.structure_dsl || null,
    structure_summary: summary ? summary.lines : null,
    estimated_duration_s: summary?.durationS ?? null,
    estimated_load: event.load,
    estimated_load_assumes_thresholds: event.load != null && !!summary?.loadAssumed,
    exercises: plannedGymView(w.gym_exercises),
    completed_activity_id: w.activity_id || null,
    planned_by_coach: !!w.set_by_coach,
  }
}

/**
 * Views of planned workouts returned by the (authorizing) wrappers. The load context is fetched for the rider
 * those rows belong to - a rider the wrapper already let the token user see - once per rider.
 */
export async function plannedViews(rows, { data, now }) {
  const list = (rows || []).filter(Boolean)
  const contexts = new Map()
  for (const id of new Set(list.map((w) => w.rider_id).filter(Boolean))) contexts.set(id, await riderLoadContext(data, id))
  return list.map((w) => plannedView(w, now, contexts.get(w.rider_id) || null))
}

async function riderLoadContext(data, riderId) {
  if (typeof data?.loadContext !== 'function') return null
  try {
    return (await data.loadContext(riderId)) || null
  } catch {
    // Like the calendar: estimates fall back (only %FTP bands) when the histories cannot be loaded.
    return null
  }
}

const plannedOne = async (row, ctx) => (row ? (await plannedViews([row], ctx))[0] : null)

export function raceView(r) {
  if (!r) return null
  return {
    id: r.id,
    athlete_id: r.rider_id,
    date: r.race_date,
    time: r.race_time ? String(r.race_time).slice(0, 5) : null,
    name: r.name,
    discipline: r.discipline,
    priority: r.priority,
    location: r.location || null,
    format: r.format_note || null,
    notes: r.notes || '',
    activity_id: r.activity_id || null,
    added_by_coach: !!r.set_by_coach,
  }
}

export function noteView(n) {
  if (!n) return null
  return {
    id: n.id,
    athlete_id: n.rider_id,
    date: n.note_date,
    title: n.title,
    text: n.body || '',
    written_by_coach: !!n.set_by_coach,
    updated_at: n.updated_at || null,
  }
}

/** A coach_notes row (the coach's private note about an athlete) -> tool output. */
export function coachNoteView(n) {
  if (!n) return null
  return {
    id: n.id,
    athlete_id: n.rider_id,
    date: n.note_date,
    title: n.title || '',
    text: n.body || '',
    tags: n.tags || [],
    pinned: !!n.pinned,
    shared_with_athlete: !!n.shared_with_rider,
    written_via_claude: n.via === 'claude',
    updated_at: n.updated_at || null,
  }
}

/** Coach note fields given (partial), validated like the app's notes page (coachNotes.validateNote). */
export function coachNoteFields(args, { create = false } = {}) {
  const out = {}
  if (args.text !== undefined) out.body = (stringArg(args.text, 'text') ?? '').trim()
  if (args.title !== undefined) out.title = (stringArg(args.title, 'title') ?? '').trim()
  if (args.date !== undefined) out.note_date = dayArg(args.date, 'date')
  if (args.pinned !== undefined) {
    if (typeof args.pinned !== 'boolean') fail('pinned must be true or false')
    out.pinned = args.pinned
  }
  if (args.tags !== undefined) {
    if (!Array.isArray(args.tags) || args.tags.some((t) => typeof t !== 'string')) fail(`tags must be a list of: ${COACH_NOTE_TAGS.join(', ')}`)
    out.tags = [...new Set(args.tags.map((t) => t.toLowerCase()))]
  }
  if ((create || out.body !== undefined) && !out.body) fail('text must not be empty')
  const problem = validateCoachNote({ title: out.title ?? '', body: out.body ?? 'x', tags: out.tags || [] })
  if (problem) fail(problem)
  return out
}

/** Race fields given (partial), validated with the app's validateRace against a valid baseline. */
export function raceFields(args, { create = false } = {}) {
  const draft = {}
  if (args.name !== undefined) draft.name = stringArg(args.name, 'name')
  if (args.discipline !== undefined) draft.discipline = args.discipline
  if (args.priority !== undefined) draft.priority = typeof args.priority === 'string' ? args.priority.toUpperCase() : args.priority
  if (args.location !== undefined) draft.location = stringArg(args.location, 'location')
  if (args.notes !== undefined) draft.notes = stringArg(args.notes, 'notes')
  if (create && draft.name === undefined) fail('name is required')
  const v = validateRace({ name: 'x', discipline: 'ride', priority: 'B', ...draft })
  if (v.error) fail(v.error)
  const out = {}
  for (const [k, col] of [['name', 'name'], ['discipline', 'discipline'], ['priority', 'priority'], ['location', 'location'], ['notes', 'notes']]) {
    if (draft[k] !== undefined) out[col] = v.value[col]
  }
  return out
}

/**
 * Note fields: the app's notes have a title (<= 80) and a text (<= 1000). Without a title the first line of
 * the text becomes the title (cut at 80 characters); the full text is kept when it is longer than that.
 */
export function noteFields(args, { create = false } = {}) {
  const draft = {}
  const text = args.text !== undefined ? stringArg(args.text, 'text') : undefined
  if (args.title !== undefined) draft.title = stringArg(args.title, 'title')
  if (text !== undefined) {
    const t = text.trim()
    if (draft.title === undefined && create) {
      const first = t.split('\n')[0].trim()
      if (!first) fail('text must not be empty')
      draft.title = first.length > NOTE_TITLE_MAX ? `${first.slice(0, NOTE_TITLE_MAX - 1).trimEnd()}…` : first
      draft.body = t === draft.title ? '' : t
    } else draft.body = t
  }
  if (create && draft.title === undefined) fail('text is required')
  const v = validateNote({ title: 'x', body: '', ...draft })
  if (v.error) fail(v.error)
  const out = {}
  if (draft.title !== undefined) out.title = v.value.title
  if (draft.body !== undefined) out.body = v.value.body
  return out
}

/** A morning_checks row (+ its readiness of readinessByDay, if known) -> tool output. */
export function morningCheckView(m, readiness = null) {
  if (!m) return null
  const num = (v) => (v == null ? null : Number(v))
  const out = {
    id: m.id,
    date: m.check_date,
    measured_at: m.measured_at || null,
    resting_hr_bpm: num(m.resting_hr_bpm),
    rmssd_ms: num(m.rmssd_ms),
    ln_rmssd: num(m.ln_rmssd),
    sleep: num(m.sleep_score),
    legs: num(m.legs_score),
    mood: num(m.mood_score),
    note: m.note || '',
    source: m.source || 'manual',
    // Device sleep data (WHOOP sync; null for manual checks). WHOOP's own recovery score is never stored.
    sleep_duration_min: num(m.sleep_duration_min),
    sleep_efficiency_pct: num(m.sleep_efficiency_pct),
    bedtime: m.bedtime || null,
    wake_time: m.wake_time || null,
  }
  if (readiness) {
    out.status = readiness.status
    out.status_label = readiness.label
    out.flags = readiness.flags
    out.hrv_7d_ln = readiness.hrv_7d_ln
    out.hrv_7d_vs_normal = readiness.hrv_7d_state
    out.rhr_vs_baseline_bpm = readiness.rhr_delta_bpm
  }
  return out
}

// Tool argument -> column of public.morning_checks.
const MORNING_ARGS = [['resting_hr_bpm', 'resting_hr_bpm'], ['rmssd_ms', 'rmssd_ms'], ['sleep', 'sleep_score'], ['legs', 'legs_score'], ['mood', 'mood_score'], ['note', 'note'], ['measured_at', 'measured_at']]
const MORNING_VALID_BASE = { check_date: '2026-01-01', resting_hr_bpm: 50, rmssd_ms: null, sleep_score: 3, legs_score: 3, mood_score: 3, note: '', measured_at: null }

/**
 * Morning-check fields given, validated with the app's validateMorningCheck (partial for updates: checked
 * against a valid baseline). rmssd_ms: null clears it on update. `today` bounds the date (no future days).
 */
export function morningFields(args, { create = false, today = null } = {}) {
  const draft = {}
  for (const [arg, col] of MORNING_ARGS) {
    if (args[arg] === undefined) continue
    if (arg === 'note') draft.note = stringArg(args.note, 'note')
    else if (arg === 'measured_at') {
      if (args.measured_at !== null && typeof args.measured_at !== 'string') fail('measured_at must be an ISO date-time')
      draft.measured_at = args.measured_at
    } else {
      if (args[arg] !== null && typeof args[arg] !== 'number') fail(`${arg} must be a number`)
      if (args[arg] === null && arg !== 'rmssd_ms') fail(`${arg} must be a number`)
      draft[col] = args[arg]
    }
  }
  if (create) for (const k of ['resting_hr_bpm', 'sleep', 'legs', 'mood']) if (args[k] == null) fail(`${k} is required`)
  const v = validateMorningCheck({ ...MORNING_VALID_BASE, ...draft, check_date: args.date ?? MORNING_VALID_BASE.check_date, source: 'manual' }, { today })
  if (v.error) fail(v.error)
  const out = {}
  for (const k of Object.keys(draft)) out[k] = v.value[k]
  return out
}

/** estimate_cp output: the estimate without the internal power-source keys. */
export function cpToolView(r) {
  if (!r) return null
  return {
    cp_w: r.cp_w ?? null,
    w_prime_j: r.w_prime_j ?? null,
    confidence: r.confidence,
    source: r.source ?? null,
    warnings: (r.warnings || []).map((w) => w.message),
    reasons: r.reasons || [],
    recommendation: r.recommend_test ? r.recommendation : null,
    days: r.days,
    ftp_w: r.ftp_w ?? null,
    r2: r.r2 ?? null,
    points: (r.points || []).map((p) => ({ duration_s: p.duration_s, power_w: p.power_w, activity_id: p.activity_id, activity_date: p.activity_date })),
    fit: r.fit,
    test: r.test || null,
    manual: r.manual || null,
    automatic: r.automatic || null,
  }
}

// ---- Tool definitions --------------------------------------------------------------------------

const athleteIdProp = { type: 'string', description: 'Coaches only: the athlete whose calendar to use (see get_athlete -> coached_athletes). Omit for your own calendar.' }
// Coach evaluation tools (flag coach_ai): same argument, reading the athlete's training instead of the calendar.
const athleteReadProp = { type: 'string', description: 'Coaches only: the athlete whose data to read (see get_athlete -> coached_athletes; needs AI coach tools on your account). Omit for your own account.' }
const athleteArg = (args) => uuidArg(args.athlete_id, 'athlete_id', { optional: true })
const dateProp = (d) => ({ type: 'string', format: 'date', description: d })
const STRUCTURE_HELP =
  'Optional interval structure in the Velocity Stack interval DSL, one step per line, e.g. ' +
  '"warmup 15min\\n5x\\nwork 4min @ 105-120%FTP\\nrecovery 4min @ <55%FTP\\ncooldown 10min". ' +
  'Bands: %FTP, W, Z1-Z6, %LT1/%LT2, bpm, %HRmax, rpm, km/h. Durations h/min/sec, distances km/m. ' +
  'Full guide: https://www.velocity-stack.app/dsl-guide'

// JSON schema of one set / exercise for the gym tools (src/lib/mcp/gym.js validates the values).
const SET_PROPS = {
  kind: { type: 'string', enum: ['working', 'warmup', 'drop', 'failure'], description: 'Default working' },
  reps: { type: 'integer', minimum: 0 },
  weight_kg: { type: 'number', minimum: 0, description: 'Load in kg (external load; for bodyweight sets the added weight)' },
  duration_s: { type: 'number', minimum: 0, description: 'For timed sets (planks, carries)' },
  rest_s: { type: 'number', minimum: 0, description: 'Rest after the set' },
  rpe: { type: 'number', minimum: 1, maximum: 10, description: '1-10 in steps of 0.5' },
  rir: { type: 'number', minimum: 0, maximum: 10, description: 'Reps in reserve, 0-10 in steps of 0.5' },
  tempo: { type: 'string', description: 'e.g. 3-1-1-0' },
  side: { type: 'string', enum: ['left', 'right'] },
  load_mode: { type: 'string', enum: ['weighted', 'bodyweight', 'assisted'], description: 'Default weighted. bodyweight: load = body weight (x bodyweight_pct) + weight_kg; assisted: body weight (x bodyweight_pct) - weight_kg' },
  notes: { type: 'string', maxLength: 500 },
}
const PLANNED_SET_PROPS = { ...SET_PROPS, reps_max: { type: 'integer', minimum: 1, description: 'Upper end of a rep range (reps 8 + reps_max 10 = 8-10 reps)' } }
const exercisesSchema = (setProps, description, exerciseProps = {}) => ({
  type: 'array',
  maxItems: 100,
  description,
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 120, description: 'e.g. Back squat' },
      notes: { type: 'string', maxLength: 1000 },
      ...exerciseProps,
      sets: {
        description: 'Either the list of sets, or a number of identical sets described by the set fields on the exercise (e.g. {"name": "Back squat", "sets": 3, "reps": 5, "weight_kg": 100}). Set fields on the exercise are defaults for every set.',
        type: ['integer', 'array'],
        minimum: 1,
        maximum: 50,
        items: { type: 'object', properties: setProps, additionalProperties: false },
      },
      ...setProps,
    },
    required: ['name'],
    additionalProperties: false,
  },
})
const PLANNED_EXERCISES_HELP = 'Gym workouts only: the prescribed exercises with their sets, reps (or a rep range with reps_max), weight, RPE / RIR and rest. Shown in the planned workout in the app.'

// Private coach notes: coach_ai flag, the coach module (where coach notes live) and at least one athlete.
const coachNotesAvailable = (caps) => !!caps?.coach_ai && !!caps?.coach_notes && (caps?.athletes || []).length > 0

const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
// Every tool that changes stored data is marked destructive (directory review rule), so Claude confirms it.
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

/**
 * name -> { scope, title, description, inputSchema, annotations, write, when?(caps), run(args, ctx) }
 * ctx: { data, caps, now }
 */
export const TOOLS = {
  get_athlete: {
    scope: 'profile:read',
    title: 'Get athlete profile',
    description: 'The athlete\'s current FTP, weight, W/kg, lactate thresholds, Critical Power and W′ (cp_w, w_prime_j, cp_confidence high/medium/low/insufficient, cp_warnings, cp_source fit/test/manual/ftp_fallback; details in estimate_cp), power zones (watts), upcoming races (goals) and, for coaches, the athletes they coach (ai_access = false: the athlete turned off AI access for their coach). Coaches pass athlete_id for an athlete\'s profile.',
    inputSchema: { type: 'object', properties: { athlete_id: athleteReadProp }, additionalProperties: false },
    annotations: RO,
    async run(args, { data, caps }) {
      onlyKeys(args, ['athlete_id'])
      const riderId = athleteArg(args)
      const athlete = await data.getAthlete({ riderId })
      if (riderId) return athlete
      return { ...athlete, coached_athletes: caps?.athletes || [], ai_coach_tools: !!caps?.coach_ai }
    },
  },

  list_planned_workouts: {
    scope: 'plans:read',
    title: 'List planned workouts',
    description: 'Planned workouts in the calendar between two dates (inclusive, max 366 days) with status (planned, completed, skipped, missed), structure and estimates.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), athlete_id: athleteIdProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, ctx) {
      onlyKeys(args, ['from', 'to', 'athlete_id'])
      const { from, to } = rangeArgs(args, MAX_RANGE_DAYS)
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      const rows = await ctx.data.listPlanned({ riderId, from, to })
      return { workouts: await plannedViews(rows, ctx) }
    },
  },

  create_planned_workout: {
    scope: 'plans:write',
    title: 'Plan a workout',
    description: 'Adds a workout to the athlete\'s calendar on a day. Structured ride workouts are pushed automatically to Garmin, Wahoo or Intervals.icu when the athlete enabled that.',
    inputSchema: {
      type: 'object',
      properties: {
        date: dateProp('Day of the workout, YYYY-MM-DD'),
        discipline: { type: 'string', enum: [...PLANNED_DISCIPLINES], description: 'ride, track, gym, run or other' },
        title: { type: 'string', maxLength: PLANNED_TITLE_MAX },
        description: { type: 'string', maxLength: PLANNED_DESCRIPTION_MAX, description: 'Notes for the athlete (purpose, cues, fuelling).' },
        structure: { type: 'string', description: STRUCTURE_HELP },
        exercises: exercisesSchema(PLANNED_SET_PROPS, PLANNED_EXERCISES_HELP),
        athlete_id: athleteIdProp,
      },
      required: ['date', 'discipline', 'title'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, ctx) {
      const { data } = ctx
      onlyKeys(args, ['date', 'discipline', 'title', 'description', 'structure', 'exercises', 'athlete_id'])
      const date = dayArg(args.date, 'date')
      const st = structureArg(args.structure) || { dsl: null, manifest: null }
      const v = validatePlanned({ title: stringArg(args.title, 'title', { optional: false }), description: stringArg(args.description, 'description') ?? '', discipline: args.discipline ?? 'ride', day: date })
      if (v.error) fail(v.error)
      const exercises = args.exercises !== undefined ? gymArg(plannedGymArg, args.exercises) : null
      if (exercises && v.value.discipline !== 'gym') fail('exercises are only for gym workouts (discipline gym)')
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      let row = await data.createPlanned({ riderId, date, discipline: v.value.discipline, title: v.value.title, description: v.value.description, dsl: st.dsl, manifest: st.manifest })
      if (exercises && row?.id) row = await data.setPlannedGym(row.id, exercises)
      return { workout: await plannedOne(row, ctx) }
    },
  },

  update_planned_workout: {
    scope: 'plans:write',
    title: 'Edit a planned workout',
    description: 'Changes title, notes, discipline, day, structure or (gym workouts) exercises of a planned workout. structure "" removes the structure, exercises [] removes the exercises.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Planned workout id' },
        title: { type: 'string', maxLength: PLANNED_TITLE_MAX },
        description: { type: 'string', maxLength: PLANNED_DESCRIPTION_MAX },
        discipline: { type: 'string', enum: [...PLANNED_DISCIPLINES] },
        date: dateProp('New day, YYYY-MM-DD'),
        structure: { type: 'string', description: STRUCTURE_HELP },
        exercises: exercisesSchema(PLANNED_SET_PROPS, `${PLANNED_EXERCISES_HELP} Replaces all exercises; [] removes them.`),
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, ctx) {
      const { data } = ctx
      onlyKeys(args, ['id', 'title', 'description', 'discipline', 'date', 'structure', 'exercises'])
      const id = uuidArg(args.id, 'id')
      const fields = plainFields(args)
      const st = structureArg(args.structure)
      const hasExercises = args.exercises !== undefined
      const exercises = hasExercises ? gymArg(plannedGymArg, args.exercises) : null
      if (!Object.keys(fields).length && !st && !hasExercises) fail('Nothing to update')
      let row = null
      if (Object.keys(fields).length) row = await data.updatePlanned(id, fields)
      if (st) row = await data.setStructure(id, st)
      if (hasExercises) row = await data.setPlannedGym(id, exercises)
      return { workout: await plannedOne(row, ctx) }
    },
  },

  move_planned_workout: {
    scope: 'plans:write',
    title: 'Move a planned workout',
    description: 'Moves a planned workout to another day.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, date: dateProp('New day, YYYY-MM-DD') }, required: ['id', 'date'], additionalProperties: false },
    annotations: WRITE,
    write: true,
    async run(args, ctx) {
      onlyKeys(args, ['id', 'date'])
      const id = uuidArg(args.id, 'id')
      const row = await ctx.data.updatePlanned(id, { workout_date: dayArg(args.date, 'date') })
      return { workout: await plannedOne(row, ctx) }
    },
  },

  skip_planned_workout: {
    scope: 'plans:write',
    title: 'Skip or un-skip a planned workout',
    description: 'Marks a planned workout as skipped (skipped=true, default) or planned again (skipped=false). Completed workouts cannot be skipped.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, skipped: { type: 'boolean', default: true } }, required: ['id'], additionalProperties: false },
    annotations: WRITE,
    write: true,
    async run(args, ctx) {
      onlyKeys(args, ['id', 'skipped'])
      const id = uuidArg(args.id, 'id')
      if (args.skipped != null && typeof args.skipped !== 'boolean') fail('skipped must be true or false')
      const row = await ctx.data.updatePlanned(id, { status: args.skipped === false ? 'planned' : 'skipped' })
      return { workout: await plannedOne(row, ctx) }
    },
  },

  delete_planned_workout: {
    scope: 'plans:write',
    title: 'Delete a planned workout',
    description: 'Deletes a planned workout from the calendar (also removes it from connected devices on the next push).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { ...WRITE, idempotentHint: true },
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['id'])
      const id = uuidArg(args.id, 'id')
      await data.deletePlanned(id)
      return { deleted: id }
    },
  },

  list_activities: {
    scope: 'activities:read',
    title: 'List activities',
    description: 'Completed activities (rides, track, runs, swims, Nordic skiing, skating, gym, other sports) between two dates with duration, distance, power, heart rate, training load (training_load_estimated = true when it is the heart-rate estimate) and the linked planned workout. Gym sessions also list their exercises with sets, reps and weight in one line each (gym_exercises). Newest first.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), limit: { type: 'integer', minimum: 1, maximum: MAX_ACTIVITIES, default: 50 }, athlete_id: athleteReadProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['from', 'to', 'limit', 'athlete_id'])
      const riderId = athleteArg(args)
      const { from, to } = rangeArgs(args, MAX_ACTIVITY_RANGE_DAYS)
      const limit = intArg(args.limit, 'limit', { min: 1, max: MAX_ACTIVITIES, fallback: 50 })
      return { activities: await data.listActivities({ riderId, from, to, limit }) }
    },
  },

  get_activity: {
    scope: 'activities:read',
    title: 'Get activity details',
    description: 'One activity: summary, power/heart-rate peaks, time in power zones, splits (average power, HR, cadence, speed per block), the linked planned workout and analysis-template results (intervals found). For gym sessions: every exercise with each set (reps, weight kg, kind, RPE / RIR, rest, tempo, velocity when recorded), an estimated 1RM and session totals (gym). No GPS.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Activity id' }, split_minutes: { type: 'integer', minimum: 1, maximum: 60, default: 5, description: 'Block length of the splits' }, athlete_id: athleteReadProp },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['id', 'split_minutes', 'athlete_id'])
      const id = uuidArg(args.id, 'id')
      const riderId = athleteArg(args)
      const splitMinutes = intArg(args.split_minutes, 'split_minutes', { min: 1, max: 60, fallback: 5 })
      const activity = await data.getActivity(id, { riderId, splitMinutes })
      if (!activity) fail('Activity not found')
      return activity
    },
  },

  update_gym_session: {
    scope: 'plans:write',
    title: 'Log exercises and sets of a gym session',
    description:
      'Replaces the exercises and sets (reps, weight, RPE, rest, ...) of a completed gym session (an activity of type gym, see list_activities), ' +
      'e.g. to log what was lifted or correct an imported session. The whole list is replaced: include every exercise. ' +
      'Marks the session as edited by hand (later re-imports keep it) and recomputes its gym load. Own sessions, or an athlete\'s as their coach.',
    inputSchema: {
      type: 'object',
      properties: {
        activity_id: { type: 'string', description: 'Gym activity id' },
        exercises: exercisesSchema(SET_PROPS, 'All exercises of the session in order, each with its sets.', {
          bodyweight_pct: {
            type: 'number', minimum: 5, maximum: 150,
            description: 'Share of body weight that bodyweight / assisted sets of this exercise move, in % (push-up ~65, pull-up / squat 100). Omit for the default (known partial exercises such as push-ups and sit-ups have one, else 100).',
          },
        }),
      },
      required: ['activity_id', 'exercises'],
      additionalProperties: false,
    },
    annotations: { ...WRITE, idempotentHint: true },
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['activity_id', 'exercises'])
      const id = uuidArg(args.activity_id, 'activity_id')
      const exercises = gymArg(gymSessionArg, args.exercises)
      const saved = await data.saveGymSession(id, exercises)
      return { activity_id: id, saved: { exercises: saved?.exercises ?? exercises.length, sets: saved?.sets ?? null }, gym: (await data.gymSessionAfterSave(id)) || null }
    },
  },

  list_templates: {
    scope: 'activities:read',
    title: 'List analysis templates',
    description: 'Analysis templates the athlete can run on an activity (own, public and system templates): id, name, category and DSL. With athlete_id (coaches): the templates you may run on that athlete\'s activities (your own and system templates).',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional name filter' }, athlete_id: athleteReadProp }, additionalProperties: false },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['query', 'athlete_id'])
      const riderId = athleteArg(args)
      const query = stringArg(args.query, 'query', { max: 80 })
      return { templates: await data.listTemplates({ riderId, query: query?.trim() || null }) }
    },
  },

  run_template: {
    scope: 'activities:read',
    title: 'Run an analysis template on an activity',
    description: 'Runs an analysis template (see list_templates) on one of the athlete\'s activities and stores the result like the app does; returns the efforts found (e.g. each interval\'s power, HR, duration). Coaches pass athlete_id for an athlete\'s activity; the run is stored as "run by coach".',
    inputSchema: {
      type: 'object',
      properties: { activity_id: { type: 'string' }, template_id: { type: 'string' }, athlete_id: athleteReadProp },
      required: ['activity_id', 'template_id'],
      additionalProperties: false,
    },
    annotations: { ...WRITE, idempotentHint: true },
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['activity_id', 'template_id', 'athlete_id'])
      return data.runTemplate({ riderId: athleteArg(args), activityId: uuidArg(args.activity_id, 'activity_id'), templateId: uuidArg(args.template_id, 'template_id') })
    },
  },

  get_fitness: {
    scope: 'activities:read',
    title: 'Get fitness, fatigue and form',
    description: 'Today\'s fitness (CTL, 42-day), fatigue (ATL, 7-day) and form (TSB) from the platform\'s training load, the weekly ramp rate and the daily series of the last `days` days.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 7, maximum: MAX_FITNESS_DAYS, default: 42 }, athlete_id: athleteReadProp }, additionalProperties: false },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['days', 'athlete_id'])
      const riderId = athleteArg(args)
      return data.getFitness({ riderId, days: intArg(args.days, 'days', { min: 7, max: MAX_FITNESS_DAYS, fallback: 42 }) })
    },
  },

  estimate_cp: {
    scope: 'activities:read',
    title: 'Estimate Critical Power and W′',
    description: 'Critical Power (CP, W) and W′ (J) from the athlete\'s best 2-20 min efforts of the last `days` days (2-parameter work-time model W = CP·t + W′, '
      + 'with P = W′/t + CP for comparison): the points used (duration, watts, activity id and date), the fit, R², confidence (high / medium / low / insufficient), '
      + 'readable warnings, the source (fit, test = "CP test 3 + 12 min" in the last 6 weeks, manual, ftp_fallback = FTP x 1.02 without W′) and a test recommendation '
      + 'when confidence is low. Never invents W′. Read-only: nothing is stored. Coaches pass athlete_id.',
    inputSchema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 14, maximum: CP_MAX_DAYS, default: CP_DEFAULT_DAYS }, athlete_id: athleteReadProp },
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['days', 'athlete_id'])
      const riderId = athleteArg(args)
      const r = await data.estimateCp({ riderId, days: intArg(args.days, 'days', { min: 14, max: CP_MAX_DAYS, fallback: CP_DEFAULT_DAYS }) })
      return cpToolView(r)
    },
  },

  get_compliance: {
    scope: 'activities:read',
    title: 'Compare planned and completed training',
    description: 'Planned vs done between two days (max ' + MAX_COMPLIANCE_DAYS + '): each planned workout with its estimated load and duration next to the linked activity, '
      + 'activities without a plan, totals and a weekly breakdown (completed / skipped / missed workouts, planned vs done load). Only days up to today count. Coaches pass athlete_id.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), athlete_id: athleteReadProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, ctx) {
      onlyKeys(args, ['from', 'to', 'athlete_id'])
      const riderId = athleteArg(args)
      const { from, to } = rangeArgs(args, MAX_COMPLIANCE_DAYS)
      return complianceFor(ctx, { riderId, from, to })
    },
  },

  get_roster: {
    scope: 'activities:read',
    title: 'Overview of all coached athletes',
    description: 'Coaches: one line per athlete you coach with today\'s fitness, fatigue and form, ramp per week, planned vs done load of the last 7 days, '
      + 'the latest morning-check readiness, the next A race and warnings (form below ' + ROSTER_LIMITS.formBelow + ', ramp above ' + ROSTER_LIMITS.rampAbovePerWeek
      + ' per week, under ' + ROSTER_LIMITS.compliancePctBelow + '% of planned load done, a "consider recovery" morning check, no activity for '
      + ROSTER_LIMITS.inactiveDays + '+ days). Athletes who turned off AI access are listed without data. Start a weekly review here.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: RO,
    when: (caps) => !!caps?.coach_ai && (caps?.athletes || []).length > 0,
    async run(args, ctx) {
      onlyKeys(args, [])
      const today = dayKeyOf(ctx.now)
      const athletes = []
      for (const a of ctx.caps?.athletes || []) {
        if (a.ai_access === false) {
          athletes.push({ athlete_id: a.id, name: a.name, ai_access: false, note: 'The athlete turned off AI access for their coach' })
          continue
        }
        try {
          athletes.push({ athlete_id: a.id, name: a.name, ai_access: true, ...(await rosterLine(ctx, a.id, today)) })
        } catch (err) {
          athletes.push({ athlete_id: a.id, name: a.name, error: toolErrorMessage(err) })
        }
      }
      const warned = athletes.filter((x) => x.warnings?.length).length
      return { today, limits: ROSTER_LIMITS, athletes_with_warnings: warned, athletes }
    },
  },

  draft_athlete_message: {
    scope: 'plans:write',
    title: 'Draft a message to an athlete',
    description: 'Coaches: prepares a chat message to one of your athletes and returns it with a draft_id. Nothing is sent. '
      + 'Show the draft to the coach word for word and call send_athlete_message only after the coach confirms it. Drafts expire after 24 hours.',
    inputSchema: {
      type: 'object',
      properties: {
        athlete_id: { type: 'string', description: 'The athlete (see get_athlete -> coached_athletes)' },
        text: { type: 'string', description: `The message, up to ${MESSAGE_MAX} characters` },
      },
      required: ['athlete_id', 'text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    when: (caps) => !!caps?.coach_ai && (caps?.athletes || []).length > 0,
    async run(args, { data }) {
      onlyKeys(args, ['athlete_id', 'text'])
      const riderId = uuidArg(args.athlete_id, 'athlete_id')
      const text = stringArg(args.text, 'text', { max: MESSAGE_MAX, optional: false })
      if (!text.trim()) fail('text must not be empty')
      const draft = await data.draftMessage({ riderId, body: text.trim() })
      return { ...draft, sent: false, next: 'Show this draft to the coach. Send it with send_athlete_message(draft_id) only after they confirm.' }
    },
  },

  send_athlete_message: {
    scope: 'plans:write',
    title: 'Send a confirmed message to an athlete',
    description: 'Coaches: sends a draft from draft_athlete_message to the athlete\'s chat, as the coach and labelled "via Claude". '
      + 'Only call this after the coach has seen the draft and confirmed it. The athlete is notified; a sent message cannot be unsent here.',
    inputSchema: { type: 'object', properties: { draft_id: { type: 'string' } }, required: ['draft_id'], additionalProperties: false },
    annotations: WRITE,
    write: true,
    when: (caps) => !!caps?.coach_ai && (caps?.athletes || []).length > 0,
    async run(args, { data }) {
      onlyKeys(args, ['draft_id'])
      return { sent: true, ...(await data.sendMessage(uuidArg(args.draft_id, 'draft_id'))) }
    },
  },

  list_coach_notes: {
    scope: 'plans:read',
    title: 'List private coach notes about an athlete',
    description: 'Coaches: your own notes about one athlete (context, goals, injuries, feedback), newest first with pinned notes on top. '
      + 'Unless shared_with_athlete is true the athlete never sees them. Read them before planning or reviewing an athlete. '
      + 'Different from list_notes (calendar day notes shared with the athlete).',
    inputSchema: {
      type: 'object',
      properties: {
        athlete_id: { type: 'string', description: 'The athlete (see get_athlete -> coached_athletes)' },
        tag: { type: 'string', enum: [...COACH_NOTE_TAGS], description: 'Only notes with this tag' },
        query: { type: 'string', maxLength: 200, description: 'Only notes whose title or text contains this' },
      },
      required: ['athlete_id'],
      additionalProperties: false,
    },
    annotations: RO,
    when: coachNotesAvailable,
    async run(args, { data }) {
      onlyKeys(args, ['athlete_id', 'tag', 'query'])
      const riderId = uuidArg(args.athlete_id, 'athlete_id')
      if (args.tag !== undefined && !COACH_NOTE_TAGS.includes(args.tag)) fail(`tag must be one of: ${COACH_NOTE_TAGS.join(', ')}`)
      const q = String(stringArg(args.query, 'query', { max: 200 }) ?? '').trim().toLowerCase()
      const notes = ((await data.listCoachNotes({ riderId })) || []).map(coachNoteView)
        .filter((n) => !args.tag || n.tags.includes(args.tag))
        .filter((n) => !q || `${n.title}\n${n.text}`.toLowerCase().includes(q))
      return { athlete_id: riderId, notes }
    },
  },

  create_coach_note: {
    scope: 'plans:write',
    title: 'Add a private coach note about an athlete',
    description: `Coaches: saves a private note about one athlete (e.g. goals, context, injury history, feedback). The athlete does not see it; it is never shared from here. `
      + `Text up to ${COACH_NOTE_BODY_MAX} characters, optional title (max ${COACH_NOTE_TITLE_MAX}), tags (${COACH_NOTE_TAGS.join(', ')}), pinned. Labelled "via Claude" in the app.`,
    inputSchema: {
      type: 'object',
      properties: {
        athlete_id: { type: 'string', description: 'The athlete (see get_athlete -> coached_athletes)' },
        text: { type: 'string', maxLength: COACH_NOTE_BODY_MAX },
        title: { type: 'string', maxLength: COACH_NOTE_TITLE_MAX },
        date: dateProp('Day the note is about, YYYY-MM-DD (default today)'),
        tags: { type: 'array', items: { type: 'string', enum: [...COACH_NOTE_TAGS] } },
        pinned: { type: 'boolean', description: 'Keep on top, e.g. for season goals' },
      },
      required: ['athlete_id', 'text'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    when: coachNotesAvailable,
    async run(args, { data }) {
      onlyKeys(args, ['athlete_id', 'text', 'title', 'date', 'tags', 'pinned'])
      const riderId = uuidArg(args.athlete_id, 'athlete_id')
      const fields = coachNoteFields(args, { create: true })
      return { note: coachNoteView(await data.saveCoachNote({ riderId, id: null, fields })) }
    },
  },

  update_coach_note: {
    scope: 'plans:write',
    title: 'Edit a private coach note',
    description: 'Coaches: changes the text, title, date, tags or pin of one of your private notes (see list_coach_notes). Fields left out stay as they are. '
      + 'Notes you shared with the athlete can only be edited in the app.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Note id (see list_coach_notes)' },
        text: { type: 'string', maxLength: COACH_NOTE_BODY_MAX },
        title: { type: 'string', maxLength: COACH_NOTE_TITLE_MAX },
        date: dateProp('New day, YYYY-MM-DD'),
        tags: { type: 'array', items: { type: 'string', enum: [...COACH_NOTE_TAGS] } },
        pinned: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    when: coachNotesAvailable,
    async run(args, { data }) {
      onlyKeys(args, ['id', 'text', 'title', 'date', 'tags', 'pinned'])
      const id = uuidArg(args.id, 'id')
      const fields = coachNoteFields(args)
      if (!Object.keys(fields).length) fail('Nothing to update')
      return { note: coachNoteView(await data.saveCoachNote({ riderId: null, id, fields })) }
    },
  },

  get_macro_plan: {
    scope: 'plans:read',
    title: 'Get the macro (season) plan',
    description: 'The long-term plan towards the A race: planned weeks with target training load, focus and hard/easy/rest shape. Athletes see the plan their coach published; coaches pass athlete_id.',
    inputSchema: { type: 'object', properties: { athlete_id: athleteIdProp }, additionalProperties: false },
    annotations: RO,
    when: (caps) => !!caps?.macro_planner || !!caps?.has_macro_plan,
    async run(args, { data }) {
      onlyKeys(args, ['athlete_id'])
      const plan = await data.getMacroPlan({ riderId: uuidArg(args.athlete_id, 'athlete_id', { optional: true }) })
      return { plan: plan || null }
    },
  },
  list_races: {
    scope: 'plans:read',
    title: 'List races (goals)',
    description: 'Races and events in the calendar between two dates (inclusive, max 366 days): name, priority (A = main goal, B, C), discipline, location, notes.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), athlete_id: athleteIdProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['from', 'to', 'athlete_id'])
      const { from, to } = rangeArgs(args, MAX_RANGE_DAYS)
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      return { races: ((await data.listRaces({ riderId, from, to })) || []).map(raceView) }
    },
  },

  create_race: {
    scope: 'plans:write',
    title: 'Add a race (goal)',
    description: 'Adds a race or event to the athlete\'s calendar. priority A = main goal of the season, B = important, C = training race.',
    inputSchema: {
      type: 'object',
      properties: {
        date: dateProp('Race day, YYYY-MM-DD'),
        name: { type: 'string', maxLength: RACE_NAME_MAX },
        discipline: { type: 'string', enum: [...RACE_DISCIPLINES], default: 'ride', description: 'ride (road, gravel, MTB, ...), track or other' },
        priority: { type: 'string', enum: [...RACE_PRIORITIES], default: 'B' },
        location: { type: 'string', maxLength: RACE_LOCATION_MAX },
        notes: { type: 'string', maxLength: RACE_NOTES_MAX },
        athlete_id: athleteIdProp,
      },
      required: ['date', 'name'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['date', 'name', 'discipline', 'priority', 'location', 'notes', 'athlete_id'])
      const date = dayArg(args.date, 'date')
      const fields = { discipline: 'ride', priority: 'B', ...raceFields(args, { create: true }) }
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      return { race: raceView(await data.createRace({ riderId, date, fields })) }
    },
  },

  update_race: {
    scope: 'plans:write',
    title: 'Edit a race',
    description: 'Changes date, name, discipline, priority, location or notes of a race. Fields left out stay as they are.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Race id (see list_races)' },
        date: dateProp('New day, YYYY-MM-DD'),
        name: { type: 'string', maxLength: RACE_NAME_MAX },
        discipline: { type: 'string', enum: [...RACE_DISCIPLINES] },
        priority: { type: 'string', enum: [...RACE_PRIORITIES] },
        location: { type: 'string', maxLength: RACE_LOCATION_MAX },
        notes: { type: 'string', maxLength: RACE_NOTES_MAX },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['id', 'date', 'name', 'discipline', 'priority', 'location', 'notes'])
      const id = uuidArg(args.id, 'id')
      const fields = raceFields(args)
      if (args.date !== undefined) fields.race_date = dayArg(args.date, 'date')
      if (!Object.keys(fields).length) fail('Nothing to update')
      return { race: raceView(await data.updateRace(id, fields)) }
    },
  },

  delete_race: {
    scope: 'plans:write',
    title: 'Delete a race',
    description: 'Deletes a race from the calendar.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['id'])
      const id = uuidArg(args.id, 'id')
      await data.deleteRace(id)
      return { deleted: id }
    },
  },

  list_notes: {
    scope: 'plans:read',
    title: 'List calendar notes',
    description: 'Day notes in the calendar between two dates (inclusive, max 366 days), e.g. sickness, travel, availability. Notes are shared between the athlete and their coach. A coach\'s private notes about an athlete are in list_coach_notes.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), athlete_id: athleteIdProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['from', 'to', 'athlete_id'])
      const { from, to } = rangeArgs(args, MAX_RANGE_DAYS)
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      return { notes: ((await data.listNotes({ riderId, from, to })) || []).map(noteView) }
    },
  },

  create_note: {
    scope: 'plans:write',
    title: 'Add a calendar note',
    description: `Adds a note to a day of the calendar (visible to the athlete and their coach). Without a title the first line of the text is the title (max ${NOTE_TITLE_MAX} characters); text up to ${NOTE_BODY_MAX} characters.`,
    inputSchema: {
      type: 'object',
      properties: {
        date: dateProp('Day, YYYY-MM-DD'),
        text: { type: 'string', maxLength: NOTE_BODY_MAX },
        title: { type: 'string', maxLength: NOTE_TITLE_MAX, description: 'Optional short title shown in the calendar cell' },
        athlete_id: athleteIdProp,
      },
      required: ['date', 'text'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['date', 'text', 'title', 'athlete_id'])
      const date = dayArg(args.date, 'date')
      if (args.text == null) fail('text is required')
      const fields = { body: '', ...noteFields(args, { create: true }) }
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      return { note: noteView(await data.createNote({ riderId, date, fields })) }
    },
  },

  update_note: {
    scope: 'plans:write',
    title: 'Edit a calendar note',
    description: 'Changes the day, title or text of a calendar note. Fields left out stay as they are.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Note id (see list_notes)' },
        date: dateProp('New day, YYYY-MM-DD'),
        title: { type: 'string', maxLength: NOTE_TITLE_MAX },
        text: { type: 'string', maxLength: NOTE_BODY_MAX },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['id', 'date', 'title', 'text'])
      const id = uuidArg(args.id, 'id')
      const fields = noteFields(args)
      if (args.date !== undefined) fields.note_date = dayArg(args.date, 'date')
      if (!Object.keys(fields).length) fail('Nothing to update')
      return { note: noteView(await data.updateNote(id, fields)) }
    },
  },

  delete_note: {
    scope: 'plans:write',
    title: 'Delete a calendar note',
    description: 'Deletes a calendar note.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    write: true,
    async run(args, { data }) {
      onlyKeys(args, ['id'])
      const id = uuidArg(args.id, 'id')
      await data.deleteNote(id)
      return { deleted: id }
    },
  },

  list_morning_checks: {
    scope: 'plans:read',
    title: 'List morning checks (readiness)',
    description:
      'Morning readiness checks between two dates (inclusive, max 366 days): resting HR, HRV (rMSSD, ln rMSSD), sleep / legs / mood 1-5 (null when not rated yet), note, ' +
      'source (manual, ble strap, whoop), device sleep duration / efficiency / bedtime / wake time (WHOOP), ' +
      'and per day the status (building baseline, normal, easy day suggested, consider recovery) with its flags, plus the baseline ' +
      '(60 days, normal HRV range = mean +- 0.5 SD of ln rMSSD, resting HR). Guidance, not a verdict. Coaches can read an athlete\'s checks.',
    inputSchema: {
      type: 'object',
      properties: { from: dateProp('First day, YYYY-MM-DD'), to: dateProp('Last day, YYYY-MM-DD'), athlete_id: athleteIdProp },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    annotations: RO,
    async run(args, { data }) {
      onlyKeys(args, ['from', 'to', 'athlete_id'])
      const { from, to } = rangeArgs(args, MAX_RANGE_DAYS)
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })
      // History before `from` is read for the baseline and the multi-day rules, then left out of the list.
      const rows = (await data.listMorningChecks({ riderId, from: addDaysKey(from, -LOOKBACK_DAYS), to })) || []
      const readiness = readinessByDay(rows)
      return {
        checks: rows.filter((m) => m.check_date >= from && m.check_date <= to).map((m) => morningCheckView(m, readiness.get(m.check_date))),
        baseline: baselineFor(rows, addDaysKey(to, 1)),
        statuses: STATUS_LABELS,
        rules: 'Flags: resting HR >= baseline + 5 bpm; HRV 7-day average outside the normal range (either direction) for 2+ days; any of sleep/legs/mood <= 2. 0-1 flags = normal, 2+ = easy day suggested, 2+ on 3+ consecutive days = consider recovery. Needs 14 checks for a baseline.',
        guidance: GUIDANCE_NOTE,
      }
    },
  },

  create_morning_check: {
    scope: 'plans:write',
    title: 'Log a morning check',
    description:
      'Logs the athlete\'s morning readiness check for a day (own account only, one per day; use update_morning_check to change it): ' +
      'resting HR and optional HRV rMSSD measured lying down right after waking, and sleep, legs and mood rated 1 (bad) to 5 (good).',
    inputSchema: {
      type: 'object',
      properties: {
        date: dateProp('Day of the check, YYYY-MM-DD (not in the future)'),
        resting_hr_bpm: { type: 'number', minimum: RHR_MIN, maximum: RHR_MAX },
        rmssd_ms: { type: 'number', minimum: RMSSD_MIN, maximum: RMSSD_MAX, description: 'HRV rMSSD in milliseconds (e.g. from HRV4Training or Elite HRV)' },
        sleep: { type: 'integer', minimum: 1, maximum: 5 },
        legs: { type: 'integer', minimum: 1, maximum: 5 },
        mood: { type: 'integer', minimum: 1, maximum: 5 },
        note: { type: 'string', maxLength: MORNING_NOTE_MAX },
        measured_at: { type: 'string', format: 'date-time', description: 'Optional time of the measurement' },
      },
      required: ['date', 'resting_hr_bpm', 'sleep', 'legs', 'mood'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data, now }) {
      onlyKeys(args, ['date', 'resting_hr_bpm', 'rmssd_ms', 'sleep', 'legs', 'mood', 'note', 'measured_at'])
      const date = dayArg(args.date, 'date')
      const fields = { ...morningFields(args, { create: true, today: latestDay(now) }), source: 'manual' }
      return { morning_check: morningCheckView(await data.createMorningCheck({ date, fields })) }
    },
  },

  update_morning_check: {
    scope: 'plans:write',
    title: 'Edit a morning check',
    description: 'Changes a morning check (own account only). Fields left out stay as they are; rmssd_ms null removes the HRV value.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Morning check id (see list_morning_checks)' },
        date: dateProp('New day, YYYY-MM-DD'),
        resting_hr_bpm: { type: 'number', minimum: RHR_MIN, maximum: RHR_MAX },
        rmssd_ms: { type: ['number', 'null'], minimum: RMSSD_MIN, maximum: RMSSD_MAX },
        sleep: { type: 'integer', minimum: 1, maximum: 5 },
        legs: { type: 'integer', minimum: 1, maximum: 5 },
        mood: { type: 'integer', minimum: 1, maximum: 5 },
        note: { type: 'string', maxLength: MORNING_NOTE_MAX },
        measured_at: { type: ['string', 'null'], format: 'date-time' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data, now }) {
      onlyKeys(args, ['id', 'date', 'resting_hr_bpm', 'rmssd_ms', 'sleep', 'legs', 'mood', 'note', 'measured_at'])
      const id = uuidArg(args.id, 'id')
      const today = latestDay(now)
      const fields = morningFields(args, { today })
      if (args.date !== undefined) {
        fields.check_date = dayArg(args.date, 'date')
        if (fields.check_date > today) fail('A morning check cannot be in the future.')
      }
      if (!Object.keys(fields).length) fail('Nothing to update')
      return { morning_check: morningCheckView(await data.updateMorningCheck(id, fields)) }
    },
  },

  update_athlete_thresholds: {
    scope: 'plans:write',
    title: 'Update FTP, lactate thresholds or weight',
    description:
      'Sets the athlete\'s FTP, LT1 / LT2 (power and heart rate) and/or body weight, effective from a day (default today), e.g. after a test. ' +
      'Values are validated like in the app (FTP 1-2500 W, LT HR 30-250 bpm, LT1 below LT2, weight 20-300 kg). Thresholds left out stay; ' +
      'an entry on the same day is replaced. Coaches can pass athlete_id.',
    inputSchema: {
      type: 'object',
      properties: {
        effective_from: dateProp('First day the values apply, YYYY-MM-DD (default today)'),
        ftp_w: { type: 'integer', minimum: 1, maximum: 2500 },
        lt1_power_w: { type: 'integer', minimum: 1, maximum: 2500 },
        lt1_hr_bpm: { type: 'integer', minimum: 30, maximum: 250 },
        lt2_power_w: { type: 'integer', minimum: 1, maximum: 2500 },
        lt2_hr_bpm: { type: 'integer', minimum: 30, maximum: 250 },
        weight_kg: { type: 'number', minimum: WEIGHT_MIN_KG, maximum: WEIGHT_MAX_KG },
        athlete_id: athleteIdProp,
      },
      additionalProperties: false,
    },
    annotations: WRITE,
    write: true,
    async run(args, { data, now }) {
      const keys = ['ftp_w', 'lt1_power_w', 'lt1_hr_bpm', 'lt2_power_w', 'lt2_hr_bpm', 'weight_kg']
      onlyKeys(args, ['effective_from', 'athlete_id', ...keys])
      for (const k of keys) if (args[k] !== undefined && typeof args[k] !== 'number') fail(`${k} must be a number`)
      if (!keys.some((k) => args[k] !== undefined)) fail('Nothing to update')
      const today = latestDay(now)
      const date = args.effective_from == null ? utcDay(now) : dayArg(args.effective_from, 'effective_from')
      if (date > today) fail('effective_from must not be in the future')
      const riderId = uuidArg(args.athlete_id, 'athlete_id', { optional: true })

      let ftpW = null
      if (args.ftp_w !== undefined) {
        const v = validateFtpEntry({ effective_from: date, ftp_w: args.ftp_w })
        if (v.error) fail(v.error)
        ftpW = v.entry.ftp_w
      }
      let weightKg = null
      if (args.weight_kg !== undefined) {
        const v = validateWeightEntry({ effective_from: date, weight_kg: args.weight_kg })
        if (v.error) fail(v.error)
        weightKg = v.entry.weight_kg
      }
      const before = (await data.thresholdsAt({ riderId, date })) || {}
      let lt = null
      const ltArgs = { lt1_power_w: 'lt1_power_w', lt1_hr_bpm: 'lt1_hr', lt2_power_w: 'lt2_power_w', lt2_hr_bpm: 'lt2_hr' }
      if (Object.keys(ltArgs).some((k) => args[k] !== undefined)) {
        // An LT entry holds all four values: merge the new ones into the entry valid on that day (like the app).
        const raw = { effective_from: date }
        for (const [arg, col] of Object.entries(ltArgs)) raw[col] = args[arg] !== undefined ? args[arg] : before.lt?.[col] ?? null
        const v = validateLtEntry(raw)
        if (v.error) fail(v.error)
        lt = { lt1_power_w: v.entry.lt1_power_w, lt1_hr: v.entry.lt1_hr, lt2_power_w: v.entry.lt2_power_w, lt2_hr: v.entry.lt2_hr }
      }
      const after = (await data.updateThresholds({ riderId, date, ftpW, lt, weightKg })) || {}
      const replaced = []
      if (ftpW != null && before.ftp?.effective_from === date) replaced.push('ftp')
      if (lt && before.lt?.effective_from === date) replaced.push('lactate_thresholds')
      if (weightKg != null && before.weight?.effective_from === date) replaced.push('weight')
      return {
        effective_from: date,
        previous: thresholdsView(before),
        now: thresholdsView(after),
        replaced_entries_on_that_day: replaced,
      }
    },
  },
}

const utcDay = (now) => (now instanceof Date ? now : new Date()).toISOString().slice(0, 10)
// Riders ahead of UTC may already be on the next calendar day.
const latestDay = (now) => addDaysKey(utcDay(now), 1)

export function thresholdsView(t) {
  const n = (v) => (v == null ? null : Number(v))
  return {
    ftp_w: n(t?.ftp?.ftp_w),
    lactate_thresholds: t?.lt ? { lt1_power_w: n(t.lt.lt1_power_w), lt1_hr_bpm: n(t.lt.lt1_hr), lt2_power_w: n(t.lt.lt2_power_w), lt2_hr_bpm: n(t.lt.lt2_hr) } : null,
    weight_kg: n(t?.weight?.weight_kg),
  }
}

function plainFields(args) {
  const out = {}
  if (args.title !== undefined) {
    const t = stringArg(args.title, 'title', { max: PLANNED_TITLE_MAX }).trim()
    if (!t) fail('title must not be empty')
    out.title = t
  }
  if (args.description !== undefined) out.description = stringArg(args.description, 'description', { max: PLANNED_DESCRIPTION_MAX }).trim()
  if (args.discipline !== undefined) {
    if (!PLANNED_DISCIPLINES.includes(args.discipline)) fail(`discipline must be one of ${PLANNED_DISCIPLINES.join(', ')}`)
    out.discipline = args.discipline
  }
  if (args.date !== undefined) out.workout_date = dayArg(args.date, 'date')
  return out
}


// ---- Coach evaluation helpers (get_compliance, get_roster) ----------------------------------------

const dayKeyOf = (now) => (now instanceof Date ? now : new Date()).toISOString().slice(0, 10)

async function complianceFor(ctx, { riderId, from, to }) {
  const today = dayKeyOf(ctx.now)
  const [rows, activities] = await Promise.all([
    ctx.data.listPlanned({ riderId, from, to }),
    ctx.data.listActivities({ riderId, from, to, limit: MAX_ACTIVITIES }),
  ])
  return complianceReport(await plannedViews(rows, ctx), activities || [], { from, to, today })
}

async function rosterLine(ctx, riderId, today) {
  const { data } = ctx
  const weekFrom = addDays(today, -6)
  const [fitness, last7, recent, checks, races] = await Promise.all([
    data.getFitness({ riderId, days: 7 }),
    complianceFor(ctx, { riderId, from: weekFrom, to: today }),
    data.listActivities({ riderId, from: addDays(today, -13), to: today, limit: 1 }),
    data.listMorningChecks({ riderId, from: addDaysKey(today, -LOOKBACK_DAYS), to: today }),
    data.listRaces({ riderId, from: today, to: addDays(today, 365) }),
  ])
  const rows = checks || []
  const latest = rows.map((m) => m.check_date).sort().at(-1) || null
  const readiness = latest ? { date: latest, status: readinessByDay(rows).get(latest)?.status || null } : null
  const lastActivityDate = (recent || [])[0]?.date || null
  const nextA = (races || []).filter((r) => r.priority === 'A').sort((a, b) => (a.race_date < b.race_date ? -1 : 1))[0] || null
  return {
    fitness: fitness?.empty ? null : fitness?.fitness ?? null,
    fatigue: fitness?.empty ? null : fitness?.fatigue ?? null,
    form: fitness?.empty ? null : fitness?.form ?? null,
    form_status: fitness?.form_status ?? null,
    ramp_per_week: fitness?.ramp_per_week ?? null,
    last_7_days: last7.totals,
    last_activity_date: lastActivityDate,
    readiness: readiness ? { date: readiness.date, status: readiness.status, label: STATUS_LABELS[readiness.status] || null } : null,
    next_a_race: nextA ? { date: nextA.race_date, name: nextA.name, days_to_go: daysUntil(today, nextA.race_date) } : null,
    warnings: rosterWarnings({ fitness, last7: last7.totals, readiness, lastActivityDate, today }),
  }
}

const daysUntil = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)

// ---- Listing and dispatch ----------------------------------------------------------------------

const hasScope = (scopes, s) => Array.isArray(scopes) && scopes.includes(s)

/** Tools the token may use (scope granted and, where relevant, feature available). */
export function listTools(scopes, caps = null) {
  return Object.entries(TOOLS)
    .filter(([, t]) => hasScope(scopes, t.scope) && (!t.when || t.when(caps)))
    .map(([name, t]) => ({ name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } }))
}

/** Friendly text for database / data-layer errors (never leaks internals). */
export function toolErrorMessage(err) {
  if (err instanceof ToolError) return err.message
  const msg = String(err?.message || '')
  if (/insufficient_scope/.test(msg)) return 'The connection is missing a permission for this tool. Reconnect Velocity Stack and approve all requested permissions.'
  if (/invalid_token/.test(msg)) return 'The access token is no longer valid. Reconnect Velocity Stack.'
  const known = [
    'Planned workout not found', 'Rider not found', 'Too many planned workouts on this day', 'A completed workout cannot be skipped',
    'Invalid workout values', 'Structure is too long', 'Structure contains invalid characters', 'Invalid structure', 'Pick a range',
    'Macro planner is not enabled', 'You are not coaching this rider', 'Activity not found', 'Template not available', 'Not found',
    'Race not found', 'Too many races on this day', 'Invalid race values', 'Note not found', 'Too many notes on this day', 'Invalid note values',
    'Morning check not found', 'A morning check already exists for this day', 'Invalid morning check values', 'Invalid threshold values', 'Nothing to update',
    'Only gym sessions have exercises and sets', 'Only gym workouts have exercises', 'Invalid exercises', 'Too many exercises', 'Too many sets',
    'This athlete turned off AI access for their coach', 'AI coach tools are not enabled for your account',
    'Pick one of your athletes', 'Message must be 1 to 4000 characters', 'Too many unsent drafts', 'Draft not found or expired',
    'Draft was already sent', 'Chat is read-only', 'Too many messages, try again later',
    'Coach note not found', 'Notes shared with the athlete can only be edited in the app', 'Invalid coach note values',
    'Too many notes for this athlete', 'Too many notes, try again later', 'Note must be 1-4000 characters', 'Title is too long', 'Unknown tag',
    'Coach module is not enabled',
  ]
  const hit = known.find((k) => msg.includes(k))
  return hit ? msg.slice(msg.indexOf(hit)).split('\n')[0].slice(0, 200) : 'Something went wrong. Please try again.'
}

/**
 * Runs a tool for a token with `scopes`. Returns an MCP CallToolResult, or { unknownTool: true }.
 * ctx: { data, caps, now, onWrite?(name) }
 */
export async function callTool(name, args, { scopes, ...ctx }) {
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : null
  if (!tool) return { unknownTool: true }
  if (!hasScope(scopes, tool.scope)) return textResult(`This tool needs the ${tool.scope} permission. Reconnect Velocity Stack and approve it.`, { isError: true })
  if (tool.when && !tool.when(ctx.caps)) return textResult('This feature is not available for your account.', { isError: true })
  try {
    const value = await tool.run(args || {}, { now: new Date(), ...ctx })
    if (tool.write && ctx.onWrite) await ctx.onWrite(name)
    return textResult(value)
  } catch (err) {
    if (!(err instanceof ToolError)) console.warn(`mcp tool ${name} failed:`, err?.message)
    return textResult(toolErrorMessage(err), { isError: true })
  }
}
