// Server side of the CP / W′ estimate (src/lib/criticalPower.js): loads a rider's inputs with the SERVICE client
// (callers check access first: owner, active coach, or the MCP rider resolution) and keeps cp_history up to date.
import {
  CP_DEFAULT_DAYS, CP_MAX_DAYS, CP_TEST_DAYS, CP_TEST_NAME, CP_TEST_SLUG,
  mmpPoints, cpTestFromStream, estimateCp, historyRow, historyChanged,
} from '../criticalPower.js'
import { fetchFtpHistory, ftpAt } from '../ftpHistory.js'

const DAY_MS = 86400000
const dayKey = (d) => new Date(d).toISOString().slice(0, 10)

export function clampDays(days) {
  const n = Number(days)
  if (!Number.isFinite(n)) return CP_DEFAULT_DAYS
  return Math.min(CP_MAX_DAYS, Math.max(14, Math.round(n)))
}

const check = (res) => {
  if (res.error) throw new Error(res.error.message)
  return res.data
}

/** Newest "CP 3 + 12 min" ride of the last 6 weeks: a completed planned workout from the template or a template run. */
async function findCpTest(service, riderId, now) {
  const since = new Date(now.getTime() - CP_TEST_DAYS * DAY_MS)
  const [planned, runs] = await Promise.all([
    service.from('planned_workouts').select('activity_id').eq('rider_id', riderId).eq('source_template_name', CP_TEST_NAME)
      .not('activity_id', 'is', null).gte('workout_date', dayKey(since)).limit(20),
    service.from('template_executions').select('activity_id').eq('template_slug', CP_TEST_SLUG)
      .gte('created_at', since.toISOString()).order('created_at', { ascending: false }).limit(50),
  ])
  const ids = [...new Set([...(planned.data || []), ...(runs.data || [])].map((r) => r.activity_id).filter(Boolean))]
  if (!ids.length) return null
  const acts = check(
    await service.from('activities').select('id, title, activity_date').eq('user_id', riderId).in('id', ids)
      .gte('activity_date', since.toISOString()).lte('activity_date', now.toISOString())
      .order('activity_date', { ascending: false }).limit(5),
  ) || []
  for (const a of acts) {
    const { data } = await service.from('activities').select('watts:time_series->watts').eq('id', a.id).maybeSingle()
    const t = cpTestFromStream(data?.watts)
    if (t) return { activity_id: a.id, activity_title: a.title ?? null, activity_date: a.activity_date, short_w: t.short_w, long_w: t.long_w }
  }
  return null
}

/** Newest manual (coach / rider) entry valid today, or null. */
async function latestManual(service, riderId, now) {
  const { data } = await service.from('cp_history').select('cp_w, w_prime_j, effective_from, set_by_coach, changed_at')
    .eq('user_id', riderId).eq('source', 'manual').lte('effective_from', dayKey(now))
    .order('effective_from', { ascending: false }).limit(1)
  return data?.[0] || null
}

/** The full estimate for a rider (nothing is stored). */
export async function computeCp(service, riderId, { days = CP_DEFAULT_DAYS, now = new Date() } = {}) {
  const window = clampDays(days)
  const since = new Date(now.getTime() - window * DAY_MS)
  const [acts, profile, ftp, manual, test] = await Promise.all([
    service.from('activities')
      .select('id, title, activity_date, activity_type, ride_type, source, external_source, power:curves_data->Power')
      .eq('user_id', riderId).gte('activity_date', since.toISOString()).lte('activity_date', now.toISOString())
      .order('activity_date', { ascending: false }).limit(1000),
    service.from('profiles').select('ftp_w').eq('id', riderId).maybeSingle(),
    fetchFtpHistory(service, riderId),
    latestManual(service, riderId, now),
    findCpTest(service, riderId, now),
  ])
  const activities = check(acts) || []
  const ftpW = ftpAt(ftp.history, dayKey(now)) ?? (Number(profile.data?.ftp_w) > 0 ? Number(profile.data.ftp_w) : null)
  return estimateCp({ points: mmpPoints(activities, { now, days: window }), ftpW, test, manual, now, days: window })
}

/**
 * Stores today's automatic estimate when it differs from the last automatic entry (one per day; the history only
 * grows on change). Only the default 90 day window is recorded. Best effort: returns false on any error.
 */
export async function recordCp(service, riderId, result, { now = new Date() } = {}) {
  try {
    if (result?.days !== CP_DEFAULT_DAYS) return false
    const auto = result.source === 'manual' && result.automatic ? { ...result, ...result.automatic, test: result.test } : result
    const row = historyRow(auto)
    if (!row) return false
    const { data: last } = await service.from('cp_history').select('effective_from, cp_w, w_prime_j, source, confidence')
      .eq('user_id', riderId).neq('source', 'manual').order('effective_from', { ascending: false }).limit(1)
    if (!historyChanged(last?.[0], row)) return false
    // One automatic entry per day (partial unique index, not usable as an upsert target): replace today's.
    await service.from('cp_history').delete().eq('user_id', riderId).eq('effective_from', dayKey(now)).neq('source', 'manual')
    const { error } = await service.from('cp_history').insert({ ...row, user_id: riderId, effective_from: dayKey(now) })
    if (error) return false
    return true
  } catch (err) {
    console.warn('cp history record failed:', err?.message)
    return false
  }
}

/** cp_history rows (newest first), readable with the caller's RLS client or the service client. */
export async function fetchCpHistory(client, riderId) {
  const { data, error } = await client.from('cp_history')
    .select('id, effective_from, source, cp_w, w_prime_j, confidence, r2, warnings, source_activity_id, changed_by, changed_at, set_by_coach')
    .eq('user_id', riderId).order('effective_from', { ascending: false }).limit(500)
  return { history: data || [], error }
}
