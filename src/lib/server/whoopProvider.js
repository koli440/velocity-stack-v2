// src/lib/server/whoopProvider.js
//
// WHOOP Developer API (v2) adapter: OAuth code exchange / refresh, profile, recovery + sleep collections, revoke.
// Env (hosting settings, never committed): WHOOP_CLIENT_ID, WHOOP_CLIENT_SECRET (the secret also verifies webhooks).

import { ImportError } from './importErrors.js'
import {
  WHOOP_API,
  WHOOP_OAUTH_BASE,
  WHOOP_PAGE_LIMIT,
  isRateLimitNear,
  isRevokedGrant,
  parseRateLimit,
  tokenNeedsRefresh,
  tokensToColumns,
} from '../whoop.js'

const MAX_PAGES = 12 // 25 records per page: 60 days of sleeps (with naps) fit comfortably

export class WhoopRateLimitError extends ImportError {
  constructor(message = 'WHOOP rate limit reached, continuing on the next run.') {
    super(message, 429)
    this.name = 'WhoopRateLimitError'
  }
}

/** The rider must reconnect (revoked / invalid grant or rejected token). */
export class WhoopAuthError extends ImportError {
  constructor(message = 'WHOOP rejected the connection. Reconnect WHOOP.') {
    super(message, 401)
    this.name = 'WhoopAuthError'
    this.fatal = true
  }
}

function credentials() {
  const clientId = process.env.WHOOP_CLIENT_ID
  const clientSecret = process.env.WHOOP_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new ImportError('WHOOP is not configured on this deployment.', 503)
  return { clientId, clientSecret }
}

async function postToken(params, fetchImpl) {
  let res
  try {
    res = await fetchImpl(`${WHOOP_OAUTH_BASE}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      cache: 'no-store',
    })
  } catch {
    throw new ImportError('Could not reach WHOOP. Try again in a moment.', 502)
  }
  let body = null
  try {
    body = await res.json()
  } catch {
    // non-JSON error page
  }
  return { res, body }
}

/** Authorization code -> raw token response (client credentials in the body). */
export async function exchangeCode(code, redirectUri, { fetchImpl = fetch } = {}) {
  const { clientId, clientSecret } = credentials()
  const { res, body } = await postToken(
    { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret },
    fetchImpl
  )
  if (!res.ok || !tokensToColumns(body)) throw new ImportError('WHOOP did not accept the authorization.', 400)
  return body
}

/** Refresh (WHOOP rotates the refresh token: the new one must be stored before anything else). */
export async function refreshTokens(refreshToken, { fetchImpl = fetch, now = Date.now() } = {}) {
  const { clientId, clientSecret } = credentials()
  const { res, body } = await postToken(
    { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, scope: 'offline' },
    fetchImpl
  )
  if (res.status === 429) throw new WhoopRateLimitError()
  if (!res.ok) {
    if (isRevokedGrant(res.status, body)) throw new WhoopAuthError()
    throw new ImportError(`WHOOP token refresh failed (${res.status})`, 502)
  }
  const cols = tokensToColumns(body, now)
  if (!cols) throw new ImportError('WHOOP returned an unexpected token response.', 502)
  return cols
}

/**
 * Valid access token for a connection row {user_id, access_token, refresh_token, token_expires_at}. Refreshes only
 * when needed and persists the rotated tokens first. If the refresh fails because a concurrent run already rotated
 * the refresh token, that run's tokens are used.
 */
export async function getFreshAccessToken(service, conn, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!conn?.refresh_token) throw new WhoopAuthError('WHOOP is not connected. Reconnect WHOOP.')
  if (conn.access_token && !tokenNeedsRefresh(conn.token_expires_at, now)) return conn.access_token
  let cols
  try {
    cols = await refreshTokens(conn.refresh_token, { fetchImpl, now })
  } catch (err) {
    if (err?.name !== 'WhoopAuthError') throw err
    const { data } = await service
      .from('connections')
      .select('access_token, refresh_token, token_expires_at')
      .eq('user_id', conn.user_id)
      .eq('provider', 'whoop')
      .maybeSingle()
    if (data?.access_token && data.refresh_token !== conn.refresh_token && !tokenNeedsRefresh(data.token_expires_at, now)) {
      Object.assign(conn, data)
      return data.access_token
    }
    throw err
  }
  const { error } = await service
    .from('connections')
    .update({ ...cols, updated_at: new Date().toISOString() })
    .eq('user_id', conn.user_id)
    .eq('provider', 'whoop')
  if (error) console.warn('Persisting refreshed WHOOP tokens failed:', error.message)
  Object.assign(conn, cols)
  return cols.access_token
}

/** Read-only API client for one access token. */
export function createWhoopClient({ accessToken, fetchImpl = fetch }) {
  if (!accessToken) throw new WhoopAuthError('WHOOP is not connected. Reconnect WHOOP.')
  let lastRateLimit = null
  let calls = 0

  const get = async (path) => {
    if (isRateLimitNear(lastRateLimit)) throw new WhoopRateLimitError()
    let res
    try {
      calls++
      res = await fetchImpl(`${WHOOP_API}${path}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' })
    } catch {
      throw new ImportError('Could not reach WHOOP. Try again in a moment.', 502)
    }
    lastRateLimit = parseRateLimit(res.headers) || lastRateLimit
    if (res.status === 429) throw new WhoopRateLimitError()
    if (res.status === 401) throw new WhoopAuthError()
    if (res.status === 403) throw new WhoopAuthError('WHOOP access is missing a permission. Reconnect WHOOP.')
    if (!res.ok) throw new ImportError(`WHOOP API error (${res.status})`, res.status >= 500 ? 502 : res.status)
    return res.json()
  }

  /** All records of a v2 collection (`/v2/recovery`, `/v2/activity/sleep`) from `start` (ISO, inclusive). */
  const collection = async (path, { start, end } = {}) => {
    const out = []
    let nextToken = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({ limit: String(WHOOP_PAGE_LIMIT) })
      if (start) qs.set('start', start)
      if (end) qs.set('end', end)
      if (nextToken) qs.set('nextToken', nextToken)
      const body = await get(`${path}?${qs}`)
      if (Array.isArray(body?.records)) out.push(...body.records)
      nextToken = body?.next_token || null
      if (!nextToken) break
    }
    return out
  }

  return {
    get calls() {
      return calls
    },
    profile: () => get('/v2/user/profile/basic'),
    recoveries: (opts) => collection('/v2/recovery', opts),
    sleeps: (opts) => collection('/v2/activity/sleep', opts),
  }
}

/** WHOOP user id of the token's owner (read:profile). */
export async function fetchWhoopUserId(accessToken, { fetchImpl = fetch } = {}) {
  const p = await createWhoopClient({ accessToken, fetchImpl }).profile()
  if (p?.user_id == null) throw new ImportError('WHOOP returned an unexpected profile response.', 502)
  return String(p.user_id)
}

/** Best-effort revocation of our access (WHOOP then stops webhooks for the user). Never throws. */
export async function revokeAccess(accessToken, { fetchImpl = fetch } = {}) {
  if (!accessToken) return false
  try {
    const res = await fetchImpl(`${WHOOP_API}/v2/user/access`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    })
    return res.ok
  } catch {
    return false
  }
}
