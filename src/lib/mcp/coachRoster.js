// Pure helpers of the coach tools get_compliance and get_roster (docs/mcp.md "AI coach tools"). No I/O: the tools
// feed them the views the other tools already return (plannedView, activitySummaryView, fitnessView, readiness).

/** Fixed warning limits of v1 (decided 2026-12-08; per-coach limits may follow). */
export const ROSTER_LIMITS = Object.freeze({
  formBelow: -30, // TSB
  rampAbovePerWeek: 8, // CTL points per week
  compliancePctBelow: 70, // % of the planned load done in the last 7 days
  inactiveDays: 5, // no activity for this many days
})

export const MAX_COMPLIANCE_DAYS = 92

const DAY_MS = 86400000
export const addDays = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)

/** Monday (YYYY-MM-DD) of the ISO week of a day. */
export function weekStart(key) {
  const d = new Date(`${key}T00:00:00Z`)
  return addDays(key, -((d.getUTCDay() + 6) % 7))
}

const sum = (list) => list.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0)
const pct = (done, planned) => (planned > 0 ? Math.round((done / planned) * 100) : null)

/**
 * Planned vs done between two days. `planned` = plannedView rows, `activities` = activitySummaryView rows (same
 * athlete, same range). Only days up to `today` count towards the totals; later planned workouts are listed as upcoming.
 */
export function complianceReport(planned, activities, { from, to, today }) {
  const byId = new Map((activities || []).map((a) => [a.id, a]))
  const linked = new Set()
  const workouts = (planned || [])
    .filter((w) => w.date >= from && w.date <= to)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((w) => {
      const a = w.completed_activity_id ? byId.get(w.completed_activity_id) : null
      if (a) linked.add(a.id)
      return {
        planned_workout_id: w.id,
        date: w.date,
        title: w.title,
        discipline: w.discipline,
        status: w.status,
        planned_load: w.estimated_load ?? null,
        planned_duration_s: w.estimated_duration_s ?? null,
        activity: a ? { id: a.id, title: a.title, training_load: a.training_load, moving_time_s: a.moving_time_s ?? a.elapsed_time_s ?? null } : null,
        load_pct: a ? pct(a.training_load ?? 0, w.estimated_load ?? 0) : null,
      }
    })
  const unplanned = (activities || [])
    .filter((a) => a.date >= from && a.date <= to && !linked.has(a.id))
    .map((a) => ({ id: a.id, date: a.date, title: a.title, type: a.type, training_load: a.training_load }))

  const due = workouts.filter((w) => w.date <= today)
  const doneActs = (activities || []).filter((a) => a.date >= from && a.date <= to && a.date <= today)
  const totals = totalsOf(due, doneActs)

  const weeks = new Map()
  for (const w of due) bucket(weeks, weekStart(w.date)).planned.push(w)
  for (const a of doneActs) bucket(weeks, weekStart(a.date)).acts.push(a)
  const weekly = [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([week, b]) => ({ week_start: week, ...totalsOf(b.planned, b.acts) }))

  return { from, to, today, totals, weekly, workouts, unplanned_activities: unplanned }
}

function bucket(map, key) {
  if (!map.has(key)) map.set(key, { planned: [], acts: [] })
  return map.get(key)
}

function totalsOf(due, acts) {
  const plannedLoad = Math.round(sum(due.map((w) => w.planned_load)))
  const doneLoad = Math.round(sum(acts.map((a) => a.training_load)))
  const completed = due.filter((w) => w.status === 'completed').length
  const skipped = due.filter((w) => w.status === 'skipped').length
  const missed = due.filter((w) => w.status === 'missed').length
  return {
    planned_workouts: due.length,
    completed,
    skipped,
    missed,
    completion_pct: pct(completed, due.length),
    planned_load: plannedLoad,
    done_load: doneLoad,
    load_pct: pct(doneLoad, plannedLoad),
  }
}

/**
 * Warnings of one athlete. fitness = fitnessView, last7 = complianceReport totals of the last 7 days,
 * readiness = { date, status } of the latest morning check (or null), lastActivityDate = YYYY-MM-DD or null.
 */
export function rosterWarnings({ fitness, last7, readiness, lastActivityDate, today }, limits = ROSTER_LIMITS) {
  const out = []
  if (fitness && !fitness.empty && fitness.form != null && fitness.form < limits.formBelow) {
    out.push({ code: 'form_low', message: `Form (TSB) ${Math.round(fitness.form)} is below ${limits.formBelow}` })
  }
  if (fitness && !fitness.empty && fitness.ramp_per_week != null && fitness.ramp_per_week > limits.rampAbovePerWeek) {
    out.push({ code: 'ramp_high', message: `Fitness ramp ${Math.round(fitness.ramp_per_week * 10) / 10} per week is above ${limits.rampAbovePerWeek}` })
  }
  if (last7 && last7.load_pct != null && last7.load_pct < limits.compliancePctBelow) {
    out.push({ code: 'compliance_low', message: `${last7.load_pct}% of the planned load done in the last 7 days (below ${limits.compliancePctBelow}%)` })
  }
  if (readiness && readiness.status === 'recovery' && daysBetween(readiness.date, today) <= 1) {
    out.push({ code: 'readiness_red', message: `Morning check on ${readiness.date}: consider recovery` })
  }
  const idle = lastActivityDate ? daysBetween(lastActivityDate, today) : null
  if (idle == null || idle >= limits.inactiveDays) {
    out.push({ code: 'inactive', message: idle == null ? 'No activity in the last 14 days' : `No activity for ${idle} days` })
  }
  return out
}
