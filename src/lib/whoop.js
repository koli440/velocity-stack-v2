// src/lib/whoop.js
// Pure WHOOP helpers (docs/integrations.md "WHOOP"): OAuth URL/tokens, webhook signature, rate limits and the
// mapping of WHOOP recovery + sleep records onto morning checks (docs/morning-check.md). No network or DB access.
//
// Deliberately NOT mapped: WHOOP's recovery score / colour, sleep performance, strain, SpO2, skin temperature.
// Only raw values (resting HR, rMSSD, sleep timing/duration/efficiency) are stored; Velocity Stack's own
// baseline and 7-day trend interpret them.

import { createHmac, timingSafeEqual } from 'node:crypto'

export const WHOOP_OAUTH_BASE = 'https://api.prod.whoop.com/oauth/oauth2'
export const WHOOP_API = 'https://api.prod.whoop.com/developer'
// offline = refresh token. read:profile only for the WHOOP user id (webhooks name the user by it).
export const WHOOP_SCOPES = ['offline', 'read:recovery', 'read:sleep', 'read:profile']
// Registered with WHOOP, so it is fixed (not derived from the request host).
export const WHOOP_REDIRECT_URI = 'https://www.velocity-stack.app/api/connections/whoop/callback'
export const WHOOP_BACKFILL_DAYS = 60
// Later runs re-read a few days: WHOOP re-scores sleep/recovery after the fact.
export const WHOOP_OVERLAP_DAYS = 3
export const WHOOP_PAGE_LIMIT = 25
export const WHOOP_TOKEN_REFRESH_SKEW_S = 120
export const WHOOP_SYNC_EVENTS = ['recovery.updated', 'sleep.updated']

// Device fields WHOOP may fill on a morning check. Subjective scores and the note are never touched.
export const WHOOP_DEVICE_FIELDS = Object.freeze([
  'resting_hr_bpm', 'rmssd_ms', 'sleep_duration_min', 'sleep_efficiency_pct', 'bedtime', 'wake_time', 'measured_at',
])

export function isWhoopConfigured(env = process.env) {
  return !!(env.WHOOP_CLIENT_ID && env.WHOOP_CLIENT_SECRET)
}

export function whoopRedirectUri(env = process.env) {
  return env.WHOOP_REDIRECT_URI || WHOOP_REDIRECT_URI
}

export function buildAuthorizeUrl({ clientId, redirectUri, state }) {
  if (!state || String(state).length < 8) throw new Error('WHOOP needs a state of at least 8 characters')
  const qs = new URLSearchParams({
    client_id: String(clientId),
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: WHOOP_SCOPES.join(' '),
    state,
  })
  return `${WHOOP_OAUTH_BASE}/auth?${qs}`
}

export function whoopReturnPath(returnTo) {
  return returnTo === 'home' ? '/' : '/connections'
}

// ---- Tokens ----

export function tokenNeedsRefresh(expiresAt, now = Date.now(), skewS = WHOOP_TOKEN_REFRESH_SKEW_S) {
  if (!expiresAt) return true
  const t = new Date(expiresAt).getTime()
  if (Number.isNaN(t)) return true
  return t - now <= skewS * 1000
}

/** WHOOP token response ({ access_token, refresh_token, expires_in }) -> connections columns, or null. */
export function tokensToColumns(resp, now = Date.now()) {
  if (!resp?.access_token || !resp?.refresh_token) return null
  const expiresIn = Number(resp.expires_in)
  return {
    access_token: resp.access_token,
    refresh_token: resp.refresh_token,
    token_expires_at: new Date(now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000).toISOString(),
  }
}

/** Refresh failures that mean the rider must reconnect (revoked / invalid / already rotated grant). */
export function isRevokedGrant(status, body) {
  if (status === 400 || status === 401) return true
  return body?.error === 'invalid_grant'
}

// ---- Rate limits (100 requests/min, 10,000/day per app) ----

/** X-RateLimit-* headers -> { limit, remaining, resetS } or null. */
export function parseRateLimit(headers) {
  const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k])
  const remaining = Number(get('x-ratelimit-remaining'))
  if (!Number.isFinite(remaining)) return null
  const limit = parseInt(String(get('x-ratelimit-limit') || ''), 10)
  const reset = Number(get('x-ratelimit-reset'))
  return { limit: Number.isFinite(limit) ? limit : null, remaining, resetS: Number.isFinite(reset) ? reset : null }
}

export function isRateLimitNear(rl, reserve = 5) {
  return !!rl && rl.remaining <= reserve
}

// ---- Webhooks ----

/**
 * WHOOP signs webhooks with base64(HMAC-SHA256(timestamp + raw body, client secret)) in X-WHOOP-Signature
 * (timestamp in X-WHOOP-Signature-Timestamp). Constant-time comparison.
 */
export function verifyWebhookSignature({ rawBody, signature, timestamp, secret }) {
  if (!secret || typeof signature !== 'string' || !signature || timestamp == null || timestamp === '') return false
  const expected = createHmac('sha256', secret).update(String(timestamp) + String(rawBody ?? '')).digest('base64')
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Webhook body -> { userId, type, id, traceId } or null. */
export function parseWebhookEvent(body) {
  if (!body || typeof body !== 'object') return null
  const userId = body.user_id != null && body.user_id !== '' ? String(body.user_id) : null
  const type = typeof body.type === 'string' ? body.type : null
  if (!userId || !type) return null
  return { userId, type, id: body.id != null ? String(body.id) : null, traceId: body.trace_id ? String(body.trace_id) : null }
}

// ---- Mapping: recovery + sleep -> morning check per day ----

const num = (v) => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** "+01:00" / "-0530" / "Z" -> minutes east of UTC (0 when unknown). */
export function offsetMinutes(tz) {
  if (typeof tz !== 'string') return 0
  if (/^z$/i.test(tz.trim())) return 0
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz.trim())
  if (!m) return 0
  const v = Number(m[2]) * 60 + Number(m[3])
  return m[1] === '-' ? -v : v
}

/** Local calendar day (YYYY-MM-DD) of an instant at a WHOOP timezone_offset, or null. */
export function localDay(iso, tz) {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  return new Date(t + offsetMinutes(tz) * 60000).toISOString().slice(0, 10)
}

const inRange = (v, lo, hi) => (v != null && v >= lo && v <= hi ? v : null)

/** Minutes asleep: light + slow wave (deep) + REM. */
export function asleepMinutes(stage) {
  if (!stage) return null
  const parts = [stage.total_light_sleep_time_milli, stage.total_slow_wave_sleep_time_milli, stage.total_rem_sleep_time_milli].map(num)
  if (parts.every((p) => p == null)) return null
  const ms = parts.reduce((a, p) => a + (p || 0), 0)
  return inRange(Math.round(ms / 60000), 0, 1440)
}

/** Device fields of one sleep (main sleep, no nap). Values outside the table's ranges are dropped. */
export function sleepFields(sleep) {
  if (!sleep || sleep.nap) return {}
  const out = {}
  if (sleep.start && !Number.isNaN(Date.parse(sleep.start))) out.bedtime = new Date(sleep.start).toISOString()
  if (sleep.end && !Number.isNaN(Date.parse(sleep.end))) {
    out.wake_time = new Date(sleep.end).toISOString()
    out.measured_at = out.wake_time
  }
  if (sleep.score_state === 'SCORED' && sleep.score) {
    const dur = asleepMinutes(sleep.score.stage_summary)
    if (dur != null) out.sleep_duration_min = dur
    const eff = num(sleep.score.sleep_efficiency_percentage)
    if (eff != null && eff >= 0 && eff <= 100) out.sleep_efficiency_pct = Math.round(eff * 10) / 10
  }
  return out
}

/** Raw device fields of one recovery: resting HR and rMSSD only (never recovery_score). */
export function recoveryFields(rec) {
  if (!rec || rec.score_state !== 'SCORED' || !rec.score) return {}
  const out = {}
  const rhr = num(rec.score.resting_heart_rate)
  if (rhr != null && Math.round(rhr) >= 25 && Math.round(rhr) <= 150) out.resting_hr_bpm = Math.round(rhr)
  const rm = num(rec.score.hrv_rmssd_milli)
  if (rm != null) {
    const r = Math.round(rm * 10) / 10
    if (r >= 1 && r <= 300) out.rmssd_ms = r
  }
  return out
}

const sleepLength = (s) => (Date.parse(s?.end) || 0) - (Date.parse(s?.start) || 0)

/**
 * WHOOP sleeps + recoveries -> [{ check_date, fields }] (one per wake-up day, sorted). The day is the local date
 * of waking up. Naps are ignored. When several sleeps end on one day, the one a recovery belongs to wins, else the
 * longest. A recovery whose sleep is unknown is left out (its day cannot be told).
 */
export function mapWhoopDays({ sleeps = [], recoveries = [] } = {}) {
  const recBySleep = new Map()
  for (const r of recoveries || []) if (r?.sleep_id != null) recBySleep.set(String(r.sleep_id), r)
  const byDay = new Map()
  for (const s of sleeps || []) {
    if (!s || s.nap || s.id == null) continue
    const day = localDay(s.end, s.timezone_offset)
    if (!day) continue
    const rec = recBySleep.get(String(s.id)) || null
    const cur = byDay.get(day)
    const better = !cur || (!!rec && !cur.rec) || (!!rec === !!cur.rec && sleepLength(s) > sleepLength(cur.sleep))
    if (better) byDay.set(day, { sleep: s, rec })
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([check_date, { sleep, rec }]) => ({ check_date, fields: { ...sleepFields(sleep), ...recoveryFields(rec) } }))
    .filter((d) => Object.keys(d.fields).length > 0)
}

const same = (a, b, key) => {
  if (a == null || b == null) return a == null && b == null
  if (key === 'bedtime' || key === 'wake_time' || key === 'measured_at') return Date.parse(a) === Date.parse(b)
  return Number(a) === Number(b)
}

/**
 * What to write for one day: { action: 'insert'|'update'|'none', fields }.
 *  - no row yet: insert the device fields with source 'whoop' (scores and note stay empty for the rider).
 *  - a WHOOP row: refresh the device fields that changed (WHOOP re-scores).
 *  - a manual / strap row: only fill device fields that are still empty.
 * Never includes sleep_score, legs_score, mood_score or note.
 */
export function planMorningCheckWrite(existing, device) {
  const dev = {}
  for (const k of WHOOP_DEVICE_FIELDS) if (device?.[k] != null) dev[k] = device[k]
  if (!Object.keys(dev).length) return { action: 'none', fields: {} }
  if (!existing) return { action: 'insert', fields: { ...dev, source: 'whoop' } }
  const fields = {}
  const ownRow = existing.source === 'whoop'
  for (const [k, v] of Object.entries(dev)) {
    if (ownRow ? !same(existing[k], v, k) : existing[k] == null) fields[k] = v
  }
  return Object.keys(fields).length ? { action: 'update', fields } : { action: 'none', fields: {} }
}

/** Sync window start (ISO): 60 days on the first sync / after reconnecting, then the last sync minus 3 days. */
export function whoopWindowStart({ backfillComplete, lastSyncedAt, now = Date.now() }) {
  const day = 86400000
  const back = now - WHOOP_BACKFILL_DAYS * day
  if (backfillComplete === false || !lastSyncedAt) return new Date(back).toISOString()
  const t = Date.parse(lastSyncedAt)
  if (Number.isNaN(t)) return new Date(back).toISOString()
  return new Date(Math.max(back, Math.min(t, now) - WHOOP_OVERLAP_DAYS * day)).toISOString()
}
