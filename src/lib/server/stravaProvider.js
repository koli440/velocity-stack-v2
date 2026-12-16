// src/lib/server/stravaProvider.js
//
// Strava adapter for the shared import pipeline (importActivity.js), plus the OAuth/token and
// webhook-subscription helpers. Strava has no .fit download, so rides are analysed from streams.
// Env (hosting settings, never committed): STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET.

import { analyzeStreams } from '../streamAnalysis.js'
import { ImportError } from './importErrors.js'
import { gymSummaryFromMeta } from '../gymAnalysis.js'
import { isSummarySport, sportInfo } from '../sportType.js'
import {
  STRAVA_STREAM_KEYS,
  isStravaRide,
  afterEpoch,
  filterStravaActivities,
  isStravaGym,
  stravaSport,
  isRateLimitNear,
  isRevokedGrant,
  parseRateLimit,
  stravaStreamsToList,
  stravaStreamSpan,
  MAX_STREAM_SPAN_S,
  tokenNeedsRefresh,
  tokensToColumns,
} from '../strava.js'

const API = 'https://www.strava.com/api/v3'
const OAUTH = 'https://www.strava.com/oauth'
const PAGE_SIZE = 100
const MAX_PAGES = 10

/** Rate limited (HTTP 429 or limit nearly exhausted): stop the run and retry later, not fatal. */
export class StravaRateLimitError extends ImportError {
  constructor(message = 'Strava rate limit reached, continuing on the next run.') {
    super(message, 429)
    this.name = 'StravaRateLimitError'
  }
}

/** The shared Strava budget (or this purpose's share of it) is spent: stop cleanly, resume after the window resets. */
export class StravaBudgetError extends StravaRateLimitError {
  constructor(message = 'Strava request budget spent, continuing after the rate-limit window resets.') {
    super(message)
    this.name = 'StravaBudgetError'
    this.budget = true
  }
}

/** The user must reconnect (revoked/invalid grant or rejected token). */
export class StravaAuthError extends ImportError {
  constructor(message = 'Strava rejected the connection. Reconnect Strava.') {
    super(message, 401)
    this.name = 'StravaAuthError'
    this.fatal = true
  }
}

function credentials() {
  const clientId = process.env.STRAVA_CLIENT_ID
  const clientSecret = process.env.STRAVA_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new ImportError('Strava is not configured on this deployment.', 503)
  return { clientId, clientSecret }
}

async function postForm(url, params, fetchImpl) {
  let res
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      cache: 'no-store',
    })
  } catch {
    throw new ImportError('Could not reach Strava. Try again in a moment.', 502)
  }
  let body = null
  try {
    body = await res.json()
  } catch {
    // non-JSON error page
  }
  return { res, body }
}

/** Exchange an authorization code for tokens. Returns the Strava token response (incl. athlete). */
export async function exchangeCode(code, { fetchImpl = fetch } = {}) {
  const { clientId, clientSecret } = credentials()
  const { res, body } = await postForm(
    `${OAUTH}/token`,
    { client_id: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code' },
    fetchImpl
  )
  if (isAthleteLimit(res.status, body)) throw new StravaAthleteLimitError()
  if (!res.ok || !tokensToColumns(body)) throw new ImportError('Strava did not accept the authorization.', 400)
  return body
}

/** Strava refuses new riders once the app's athlete capacity is reached (403 "Limit of connected athletes exceeded"). */
export class StravaAthleteLimitError extends ImportError {
  constructor() {
    super('Strava has no room for more riders on this app.', 403)
    this.name = 'StravaAthleteLimitError'
  }
}

export function isAthleteLimit(status, body) {
  if (status !== 403 && status !== 429) return false
  return /limit of connected athletes|athlete.{0,20}limit|limit.{0,20}athlete/i.test(JSON.stringify(body ?? ''))
}

/** Refresh tokens. Revoked/invalid grants throw StravaAuthError (fatal). */
export async function refreshTokens(refreshToken, { fetchImpl = fetch } = {}) {
  const { clientId, clientSecret } = credentials()
  const { res, body } = await postForm(
    `${OAUTH}/token`,
    { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' },
    fetchImpl
  )
  if (res.status === 429) throw new StravaRateLimitError()
  if (!res.ok) {
    if (isRevokedGrant(res.status, body)) throw new StravaAuthError()
    throw new ImportError(`Strava token refresh failed (${res.status})`, 502)
  }
  const cols = tokensToColumns(body)
  if (!cols) throw new ImportError('Strava returned an unexpected token response.', 502)
  return cols
}

/**
 * Valid access token for a connection row {user_id, access_token, refresh_token, token_expires_at},
 * refreshing (and persisting the new tokens) when it is about to expire.
 */
export async function getFreshAccessToken(service, conn, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!conn?.refresh_token) throw new StravaAuthError('Strava is not connected. Reconnect Strava.')
  if (conn.access_token && !tokenNeedsRefresh(conn.token_expires_at, now)) return conn.access_token
  const cols = await refreshTokens(conn.refresh_token, { fetchImpl })
  const { error } = await service
    .from('connections')
    .update({ ...cols, updated_at: new Date().toISOString() })
    .eq('user_id', conn.user_id)
    .eq('provider', 'strava')
  if (error) console.warn('Persisting refreshed Strava tokens failed:', error.message)
  conn.access_token = cols.access_token
  conn.refresh_token = cols.refresh_token
  conn.token_expires_at = cols.token_expires_at
  return cols.access_token
}

/** Best-effort deauthorization at Strava (revokes our access for this athlete). Never throws. */
export async function deauthorize(accessToken, { fetchImpl = fetch } = {}) {
  if (!accessToken) return false
  try {
    const res = await fetchImpl(`${OAUTH}/deauthorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: accessToken }),
      cache: 'no-store',
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * @param {{ accessToken: string, fetchImpl?: typeof fetch, budget?: { reserve(purpose: string): boolean, observe(headers: any): void } }} opts
 *   `budget` is the shared app-wide tracker (server/stravaBudget.js); every request is reserved against it.
 */
export function createStravaProvider({ accessToken, fetchImpl = fetch, budget = null }) {
  if (!accessToken) throw new StravaAuthError('Strava is not connected. Reconnect Strava.')
  let lastRateLimit = null
  let purpose = 'live'
  // List items are kept so a ride import needs only the streams request (the list already carries
  // name, start dates, distance and moving/elapsed time; the detail endpoint adds nothing the import uses).
  const listed = new Map()
  const remember = (rides) => rides.forEach((r) => listed.set(String(r.id), r))

  const get = async (path) => {
    if (isRateLimitNear(lastRateLimit)) throw new StravaRateLimitError()
    if (budget && !budget.reserve(purpose)) throw new StravaBudgetError()
    let res
    try {
      res = await fetchImpl(`${API}${path}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' })
    } catch {
      throw new ImportError('Could not reach Strava. Try again in a moment.', 502)
    }
    lastRateLimit = parseRateLimit(res.headers) || lastRateLimit
    budget?.observe(res.headers)
    if (res.status === 429) throw new StravaRateLimitError()
    if (res.status === 401) throw new StravaAuthError()
    return res
  }

  return {
    source: 'strava',

    /** 'live' (webhook / new rides, whole budget) or 'backfill' (limited share of the budget). */
    setPurpose(p) {
      purpose = p === 'backfill' ? 'backfill' : 'live'
    },

    /**
     * One newest-first page of rides in [oldest, before]; `exhausted` when no older rides remain in the window
     * and `nextBefore` (ISO) is where the next page continues (also past non-ride activities).
     *
     * Only `before` is sent (Strava returns newest-first for it; with `after` it returns oldest-first, which
     * made the first page the oldest rides of the window and skipped everything in between). The lower bound
     * is applied client-side, and ordering is never assumed: the cursor is the minimum start date of the page.
     * @param {{ oldest?: string, before?: string, maxPages?: number }} opts
     */
    async listWindow({ oldest, before, maxPages = 1 } = {}) {
      const afterSec = afterEpoch(oldest)
      const beforeEpoch = before ? Math.floor(new Date(before).getTime() / 1000) + 1 : undefined
      const rides = []
      let exhausted = false
      let minStartMs = Infinity
      for (let page = 1; page <= maxPages; page++) {
        const qs = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) })
        if (Number.isFinite(beforeEpoch)) qs.set('before', String(beforeEpoch))
        const res = await get(`/athlete/activities?${qs}`)
        if (!res.ok) throw new ImportError(`Strava API error (${res.status})`, res.status)
        const items = await res.json()
        const arr = Array.isArray(items) ? items : []
        for (const it of arr) {
          const t = Date.parse(it?.start_date)
          if (!Number.isNaN(t) && t < minStartMs) minStartMs = t
        }
        const inWindow = afterSec ? arr.filter((it) => Date.parse(it?.start_date) / 1000 >= afterSec) : arr
        rides.push(...filterStravaActivities(inWindow))
        // Short page, or the page reached back past the lower bound: nothing older remains in the window.
        if (arr.length < PAGE_SIZE || (afterSec && minStartMs / 1000 < afterSec)) {
          exhausted = true
          break
        }
      }
      remember(rides)
      const nextBefore = Number.isFinite(minStartMs) ? new Date(minStartMs).toISOString() : null
      return { rides, exhausted, nextBefore }
    },

    /** @param {{ oldest?: string }} opts - YYYY-MM-DD lower bound; omit for full history */
    async listActivities({ oldest } = {}) {
      const after = afterEpoch(oldest)
      const rides = []
      for (let page = 1; page <= MAX_PAGES; page++) {
        const qs = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) })
        if (after) qs.set('after', String(after))
        const res = await get(`/athlete/activities?${qs}`)
        if (!res.ok) throw new ImportError(`Strava API error (${res.status})`, res.status)
        const items = await res.json()
        rides.push(...filterStravaActivities(items))
        if (!Array.isArray(items) || items.length < PAGE_SIZE) break
      }
      remember(rides)
      return rides
    },

    /** Streams request + analysis (same output shape as the .fit path); throws 404 ImportError without data. */
    async analyzeStreamsFor(externalId, gearing = {}) {
      const id = String(externalId)
      const streamsRes = await get(`/activities/${encodeURIComponent(id)}/streams?keys=${STRAVA_STREAM_KEYS}&key_by_type=true`)
      const streams = streamsRes.ok ? await streamsRes.json() : null
      const span = stravaStreamSpan(streams)
      if (span != null && span > MAX_STREAM_SPAN_S) {
        // Usually a clock jump in the recording: resampling it to 1 Hz would run the function out of memory.
        throw new ImportError(
          `Strava activity ${id} spans ${Math.round(span / 86400)} days between its first and last sample, too long to import.`,
          413
        )
      }
      const analyzed = analyzeStreams(stravaStreamsToList(streams), gearing)
      if (!analyzed) throw new ImportError(`No stream data is available in Strava for ride ${id}.`, 404)
      return analyzed
    },

    async fetchActivity(externalId, { gearing = {} } = {}) {
      const id = String(externalId)
      let detail
      const item = listed.get(id)
      if (item) {
        detail = {
          name: item.name,
          start_date: item.start_time,
          start_date_local: item.start_date_local,
          elapsed_time: item.elapsed_time_s ?? undefined,
          moving_time: item.moving_time_s,
          average_heartrate: item.average_heartrate,
          max_heartrate: item.max_heartrate,
          calories: item.calories,
          gym: item.activity_type === 'gym',
          distance: item.distance_m,
          sport: item.sport,
          sourceSport: item.source_sport ?? null,
        }
      } else {
        // Not seen in a list (single-ride import): one extra read for the same fields.
        const detailRes = await get(`/activities/${encodeURIComponent(id)}`)
        if (detailRes.status === 404) throw new ImportError(`Strava activity ${id} was not found.`, 404)
        if (!detailRes.ok) throw new ImportError(`Strava API error (${detailRes.status})`, detailRes.status)
        detail = await detailRes.json()
        detail.gym = isStravaGym(detail)
        detail.sport = stravaSport(detail)
        detail.sourceSport = detail.sport === 'other' ? detail.sport_type || detail.type || null : null
        if (!detail.gym && !isStravaRide(detail)) {
          throw new ImportError(`Strava activity ${id} has no sport type.`, 422)
        }
      }

      if (detail.gym) {
        // Manual strength sessions have no streams: fall back to the heart-rate stream when present, else list fields.
        let analyzed = null
        try {
          analyzed = await this.analyzeStreamsFor(id, gearing)
        } catch (e) {
          if (!(e instanceof ImportError) || (e.status !== 404 && e.status !== 413)) throw e
        }
        const meta = gymSummaryFromMeta({
          startTime: detail.start_date || null,
          elapsedS: detail.elapsed_time,
          movingS: detail.moving_time,
          avgHr: detail.average_heartrate,
          maxHr: detail.max_heartrate,
          calories: detail.calories,
        })
        return {
          activityType: 'gym',
          title: detail.name || null,
          startDateLocal: detail.start_date_local ? String(detail.start_date_local).replace(/Z$/, '') : null,
          summary: { ...(analyzed?.summary || {}), ...meta.summary, start_time: detail.start_date || null },
          curves: analyzed?.curves || meta.curves,
          time_series: analyzed?.time_series || meta.time_series,
        }
      }

      if (isSummarySport(detail.sport)) {
        // Pool swims, manual entries and many non-cycling sports have no streams: fall back to the list/detail
        // fields (distance, time, heart rate). Swims, Nordic skiing, skating and Other.
        let analyzed = null
        try {
          analyzed = await this.analyzeStreamsFor(id, gearing)
        } catch (e) {
          if (!(e instanceof ImportError) || (e.status !== 404 && e.status !== 413)) throw e
        }
        const meta = gymSummaryFromMeta({
          startTime: detail.start_date || null,
          elapsedS: detail.elapsed_time,
          movingS: detail.moving_time,
          avgHr: detail.average_heartrate,
          maxHr: detail.max_heartrate,
        })
        const { activity_type: _t, ...base } = meta.summary
        const dist = Number(detail.distance)
        return {
          activityType: sportInfo(detail.sport).activityType,
          sport: detail.sport,
          ...(detail.sourceSport ? { sourceSport: detail.sourceSport } : {}),
          title: detail.name || null,
          startDateLocal: detail.start_date_local ? String(detail.start_date_local).replace(/Z$/, '') : null,
          summary: { ...(analyzed?.summary || {}), ...base, ...(Number.isFinite(dist) && dist > 0 ? { distance_m: dist } : {}), start_time: detail.start_date || null },
          curves: analyzed?.curves || {},
          time_series: analyzed?.time_series || {},
        }
      }

      const analyzed = await this.analyzeStreamsFor(id, gearing)

      // Streams carry no clock; the activity's start/duration drive de-duplication against other sources.
      const summary = {
        ...analyzed.summary,
        start_time: detail.start_date || null,
        elapsed_time_s: detail.elapsed_time ?? analyzed.summary.elapsed_time_s,
      }
      if (detail.moving_time && analyzed.summary.moving_time_s == null) summary.moving_time_s = detail.moving_time
      return {
        ...(detail.sport ? { sport: detail.sport } : {}),
        title: detail.name || null,
        startDateLocal: detail.start_date_local ? String(detail.start_date_local).replace(/Z$/, '') : null,
        summary,
        curves: analyzed.curves,
        time_series: analyzed.time_series,
      }
    },
  }
}

/** Provider for a connections row; refreshes the token first. */
export async function createStravaProviderForConnection(service, conn, opts = {}) {
  const accessToken = await getFreshAccessToken(service, conn, opts)
  return createStravaProvider({ accessToken, fetchImpl: opts.fetchImpl, budget: opts.budget })
}

// ---- Webhook subscription (one per Strava app) ----

/** Create the push subscription unless one already exists. Returns { status: 'exists'|'created', id }. */
export async function ensureWebhookSubscription({ callbackUrl, verifyToken, fetchImpl = fetch }) {
  const { clientId, clientSecret } = credentials()
  const listRes = await fetchImpl(
    `${API}/push_subscriptions?${new URLSearchParams({ client_id: clientId, client_secret: clientSecret })}`,
    { cache: 'no-store' }
  )
  if (!listRes.ok) throw new ImportError(`Strava subscription lookup failed (${listRes.status})`, 502)
  const existing = await listRes.json()
  if (Array.isArray(existing) && existing.length) return { status: 'exists', id: existing[0].id }

  const { res, body } = await postForm(
    `${API}/push_subscriptions`,
    { client_id: clientId, client_secret: clientSecret, callback_url: callbackUrl, verify_token: verifyToken },
    fetchImpl
  )
  if (!res.ok) {
    throw new ImportError(`Strava rejected the webhook subscription (${res.status}): ${JSON.stringify(body)}`, 502)
  }
  return { status: 'created', id: body?.id ?? null }
}
