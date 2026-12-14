// src/lib/activityDuplicates.js
//
// Shared "unique activities per user" duplicate detection (issue #41), used by every
// ingestion path - manual .fit upload (FitUploader), Intervals.icu sync (IntervalsSyncModal),
// and bulk import (bulkImport.js) - so the same ride can't be inserted twice regardless of
// which path it came in through.
//
// An activity is considered a duplicate of an already-imported one (for the same user) if
// either:
//   1) its raw .fit file hash (file_sha256) matches exactly, or
//   2) its start_time and elapsed_time_s are both within a small tolerance of an existing
//      activity - the same ride re-imported from a different source (e.g. manually uploaded
//      after already being synced from Intervals.icu) won't produce a byte-identical file, so
//      the hash check alone isn't enough (per issue #41's own suggestion).

const START_TIME_TOLERANCE_S = 5
const DURATION_TOLERANCE_S = 5
const FINGERPRINT_COLUMNS = 'id, file_sha256, start_time, elapsed_time_s, source, external_source, external_id'
const ID_CHUNK = 200

/**
 * @param {{ fileSha256?: string|null, startTime?: string|null, elapsedTimeS?: number|null }} candidate
 * @param {{ file_sha256?: string|null, start_time?: string|null, elapsed_time_s?: number|null }} existing
 * @returns {boolean}
 */
export function isDuplicateActivity(candidate, existing) {
  if (!candidate || !existing) return false

  if (candidate.fileSha256 && existing.file_sha256 && candidate.fileSha256 === existing.file_sha256) {
    return true
  }

  if (!candidate.startTime || !existing.start_time) return false
  if (candidate.elapsedTimeS == null || existing.elapsed_time_s == null) return false

  const candidateStartMs = new Date(candidate.startTime).getTime()
  const existingStartMs = new Date(existing.start_time).getTime()
  if (Number.isNaN(candidateStartMs) || Number.isNaN(existingStartMs)) return false

  const startDiffS = Math.abs(candidateStartMs - existingStartMs) / 1000
  const durationDiffS = Math.abs(candidate.elapsedTimeS - existing.elapsed_time_s)

  return startDiffS <= START_TIME_TOLERANCE_S && durationDiffS <= DURATION_TOLERANCE_S
}

/**
 * Returns the first fingerprint in `existingFingerprints` that is a duplicate of `candidate`,
 * or `null` if none match.
 *
 * @param {object} candidate
 * @param {Array<object>} existingFingerprints
 * @returns {object|null}
 */
export function findDuplicate(candidate, existingFingerprints = []) {
  return existingFingerprints.find((existing) => isDuplicateActivity(candidate, existing)) || null
}

/**
 * Loads a lightweight projection of a user's existing activities (just the fields needed for
 * duplicate detection) so an entire import/sync can be de-duplicated without a DB round trip
 * per candidate activity.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} userId
 * @returns {Promise<Array<{ id: string, source: string|null, external_source: string|null, external_id: string|null, file_sha256: string|null, start_time: string|null, elapsed_time_s: number|null }>>}
 */
export async function loadExistingActivityFingerprints(supabase, userId) {
  const base = () =>
    supabase
      .from('activities')
      .select(FINGERPRINT_COLUMNS)
      .eq('user_id', userId)
  const first = base()
  // PostgREST caps a response at 1000 rows by default, so page through everything.
  if (typeof first?.order !== 'function') {
    const { data, error } = await first
    if (error) throw error
    return data || []
  }
  const PAGE = 1000
  const all = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await (from === 0 ? first : base()).order('id').range(from, from + PAGE - 1)
    if (error) throw error
    all.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return all
}


/**
 * Like loadExistingActivityFingerprints, but only the rows that can match the given candidates: the same
 * external id from `source`, or a start time inside [earliest, latest candidate start] widened by the duplicate
 * tolerance. planImport / selectNewRides give the same answer for those candidates as with the whole history,
 * without reading every activity of the rider on each sync run and each imported ride.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} userId
 * @param {{ source: string, externalIds?: Array<string|number>, startTimes?: Array<string|null> }} candidates
 */
export async function loadFingerprintsFor(supabase, userId, { source, externalIds = [], startTimes = [] } = {}) {
  const base = () => supabase.from('activities').select(FINGERPRINT_COLUMNS).eq('user_id', userId)
  const probe = base()
  // Minimal clients (tests) without filters: the whole list is a superset, still correct.
  if (typeof probe?.in !== 'function') {
    const { data, error } = await probe
    if (error) throw error
    return data || []
  }
  const byId = new Map()
  const add = (rows) => (rows || []).forEach((r) => byId.set(r.id, r))

  const ids = [...new Set(externalIds.filter((x) => x != null && x !== '').map(String))]
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await base().eq('external_source', source).in('external_id', ids.slice(i, i + ID_CHUNK))
    if (error) throw error
    add(data)
  }

  const ms = startTimes.map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite)
  if (ms.length) {
    const lo = new Date(Math.min(...ms) - START_TIME_TOLERANCE_S * 1000).toISOString()
    const hi = new Date(Math.max(...ms) + START_TIME_TOLERANCE_S * 1000).toISOString()
    const PAGE = 1000
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await base().gte('start_time', lo).lte('start_time', hi).order('id').range(from, from + PAGE - 1)
      if (error) throw error
      add(data)
      if (!data || data.length < PAGE) break
    }
  }
  return [...byId.values()]
}

const SOURCE_PRIORITY = { intervals: 3, wahoo: 3, garmin: 3, strava: 2, partner: 2 }

/** Intervals.icu = Wahoo = Garmin (all have the .fit file) > Strava = partner apps > manual / anything else. Mirrors SQL activity_source_priority(). */
export function sourcePriority(source) {
  return SOURCE_PRIORITY[source] ?? 1
}

/**
 * Decides what to do with an incoming activity that duplicates an existing one:
 * 'upgrade' when the incoming source outranks an existing auto-imported (Strava) copy (replace it), else 'skip'.
 * Manual and bot activities are never replaced: deleting them would also drop their kudos, comments and photos.
 *
 * @param {{ source?: string|null }} candidate
 * @param {{ source?: string|null }} existing
 * @returns {'upgrade'|'skip'}
 */
export function resolveDuplicate(candidate, existing) {
  const replaceable = existing?.source === 'strava'
  return replaceable && sourcePriority(candidate?.source) > sourcePriority(existing?.source) ? 'upgrade' : 'skip'
}
