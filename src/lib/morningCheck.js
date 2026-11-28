// Morning check (readiness, docs/morning-check.md): validation and client helpers for public.morning_checks
// (supabase/migrations/20270194000000_morning_checks.sql). The database enforces access (rider read/write,
// active coach read-only), ranges and one row per day; this module gives friendly errors and builds rows.

export const RHR_MIN = 25
export const RHR_MAX = 150
export const RMSSD_MIN = 1
export const RMSSD_MAX = 300
export const SCORE_MIN = 1
export const SCORE_MAX = 5
export const MORNING_NOTE_MAX = 500
// 'whoop' rows are created by the WHOOP sync (src/lib/whoop.js); the rider adds the scores later.
export const MORNING_SOURCES = Object.freeze(['manual', 'ble', 'whoop'])
export const SOURCE_LABELS = Object.freeze({ manual: '', ble: 'strap', whoop: 'WHOOP' })
export const SCORE_FIELDS = Object.freeze([
  { key: 'sleep_score', label: 'Sleep', low: 'poor', high: 'great' },
  { key: 'legs_score', label: 'Legs', low: 'heavy', high: 'fresh' },
  { key: 'mood_score', label: 'Mood', low: 'low', high: 'great' },
])
export const MORNING_CHECK_COLUMNS =
  'id, rider_id, check_date, measured_at, resting_hr_bpm, rmssd_ms, ln_rmssd, sleep_score, legs_score, mood_score, note, source, ' +
  'sleep_duration_min, sleep_efficiency_pct, bedtime, wake_time, created_at, updated_at'

/** "7 h 25 min" for a sleep duration in minutes, or ''. */
export function formatSleepDuration(min) {
  const n = Number(min)
  if (min == null || !Number.isFinite(n) || n < 0) return ''
  const h = Math.floor(n / 60)
  const m = Math.round(n - h * 60)
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`
}

/** Short device sleep line of a check ("Slept 7 h 25 min · 91% efficiency"), or ''. */
export function sleepSummary(c) {
  const parts = []
  const d = formatSleepDuration(c?.sleep_duration_min)
  if (d) parts.push(`Slept ${d}`)
  if (c?.sleep_efficiency_pct != null) parts.push(`${Number(c.sleep_efficiency_pct)}% efficiency`)
  return parts.join(' · ')
}

/** Whether the rider still has to rate the day (a WHOOP row arrives without scores). */
export function needsScores(c) {
  return !!c && (c.sleep_score == null || c.legs_score == null || c.mood_score == null)
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDay(v) {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

function num(v) {
  if (v == null) return null
  const t = String(v).trim().replace(',', '.')
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}

/** Natural log of rMSSD (4 decimals, like the generated column), or null. */
export function lnRmssd(rmssd) {
  const n = Number(rmssd)
  return rmssd != null && Number.isFinite(n) && n > 0 ? Math.round(Math.log(n) * 10000) / 10000 : null
}

/**
 * Validates a draft (form strings or numbers). `today` (YYYY-MM-DD) rejects future days.
 * Returns { value } with the table's column names or { error }.
 */
export function validateMorningCheck(raw = {}, { today = null } = {}) {
  const date = String(raw.check_date ?? '')
  if (!isDay(date)) return { error: 'Pick a valid day.' }
  if (date < '2000-01-01' || date > '2100-12-31') return { error: 'Pick a valid day.' }
  if (today && date > today) return { error: 'A morning check cannot be in the future.' }

  const rhr = num(raw.resting_hr_bpm)
  if (rhr == null) return { error: 'Enter your resting heart rate.' }
  if (Number.isNaN(rhr) || Math.round(rhr) < RHR_MIN || Math.round(rhr) > RHR_MAX) return { error: `Resting HR must be between ${RHR_MIN} and ${RHR_MAX} bpm.` }

  const rm = num(raw.rmssd_ms)
  if (Number.isNaN(rm) || (rm != null && (rm < RMSSD_MIN || rm > RMSSD_MAX))) return { error: `rMSSD must be between ${RMSSD_MIN} and ${RMSSD_MAX} ms.` }

  const value = {
    check_date: date,
    resting_hr_bpm: Math.round(rhr),
    rmssd_ms: rm == null ? null : Math.round(rm * 10) / 10,
  }
  for (const f of SCORE_FIELDS) {
    const s = num(raw[f.key])
    if (s == null || Number.isNaN(s) || !Number.isInteger(s) || s < SCORE_MIN || s > SCORE_MAX) return { error: `Rate ${f.label.toLowerCase()} from ${SCORE_MIN} to ${SCORE_MAX}.` }
    value[f.key] = s
  }
  const note = String(raw.note ?? '').trim()
  if (note.length > MORNING_NOTE_MAX) return { error: `The note is limited to ${MORNING_NOTE_MAX} characters.` }
  value.note = note
  const source = raw.source == null || raw.source === '' ? 'manual' : raw.source
  if (!MORNING_SOURCES.includes(source)) return { error: 'Unknown source.' }
  value.source = source
  if (raw.measured_at != null && raw.measured_at !== '') {
    const t = new Date(raw.measured_at)
    if (Number.isNaN(t.getTime())) return { error: 'Invalid measurement time.' }
    value.measured_at = t.toISOString()
  } else value.measured_at = null
  return { value }
}

/** Form state for a row (or empty defaults for a new day). */
export function formFromCheck(row, day) {
  return {
    check_date: row?.check_date || day || '',
    resting_hr_bpm: row?.resting_hr_bpm != null ? String(row.resting_hr_bpm) : '',
    rmssd_ms: row?.rmssd_ms != null ? String(Number(row.rmssd_ms)) : '',
    sleep_score: row?.sleep_score ?? null,
    legs_score: row?.legs_score ?? null,
    mood_score: row?.mood_score ?? null,
    note: row?.note || '',
    source: row?.source || 'manual',
    measured_at: row?.measured_at || null,
  }
}

/** Rows -> { 'YYYY-MM-DD': row }. */
export function checksByDay(rows) {
  const out = {}
  for (const r of rows || []) if (r && isDay(r.check_date)) out[r.check_date] = r
  return out
}

// ---- Client (RLS applies: rider, or the rider's active coach for reads) -------------------------

export async function fetchMorningChecks(client, { riderId, from, to }) {
  if (!riderId || !isDay(from) || !isDay(to)) return { data: [], error: null }
  const { data, error } = await client
    .from('morning_checks')
    .select(MORNING_CHECK_COLUMNS)
    .eq('rider_id', riderId)
    .gte('check_date', from)
    .lte('check_date', to)
    .order('check_date', { ascending: true })
  return { data: error ? [] : data || [], error: error || null }
}

/** Inserts or updates the rider's check of `value.check_date` (`existingId` = row being edited, if any). */
export async function saveMorningCheck(client, { riderId, existingId = null, value }) {
  if (existingId) {
    const { data, error } = await client.from('morning_checks').update(value).eq('id', existingId).eq('rider_id', riderId).select(MORNING_CHECK_COLUMNS).maybeSingle()
    if (!error && !data) return { data: null, error: new Error('Morning check not found.') }
    return { data, error: friendly(error) }
  }
  const { data, error } = await client.from('morning_checks').insert({ rider_id: riderId, ...value }).select(MORNING_CHECK_COLUMNS).single()
  return { data, error: friendly(error) }
}

export async function deleteMorningCheck(client, { riderId, id }) {
  const { data, error } = await client.from('morning_checks').delete().eq('id', id).eq('rider_id', riderId).select('id')
  if (!error && !(data || []).length) return { error: new Error('Morning check not found.') }
  return { error: friendly(error) }
}

function friendly(error) {
  if (!error) return null
  if (error.code === '23505' || /morning_checks_one_per_day/.test(error.message || '')) return new Error('There is already a morning check for that day.')
  return error
}
