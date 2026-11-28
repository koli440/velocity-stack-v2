import { NextResponse } from 'next/server'
import { getServiceClient } from '../../../../../lib/server/connections'
import { exchangeCode, fetchWhoopUserId } from '../../../../../lib/server/whoopProvider'
import { appOrigin } from '../../../../../lib/server/appUrl'
import { getSetting } from '../../../../../lib/server/stravaSetup'
import { verifyState } from '../../../../../lib/strava'
import { isWhoopConfigured, whoopReturnPath, whoopRedirectUri, tokensToColumns, WHOOP_BACKFILL_DAYS } from '../../../../../lib/whoop'

export const dynamic = 'force-dynamic'

// WHOOP redirects the browser here after the rider approves. Identity comes from the signed state.
export async function GET(req) {
  const origin = appOrigin(req)
  let path = whoopReturnPath()
  const back = (flag) => NextResponse.redirect(`${origin}${path}?whoop=${encodeURIComponent(flag)}`)
  try {
    if (!isWhoopConfigured()) return back('not_configured')
    const params = new URL(req.url).searchParams
    const checked = verifyState({ state: params.get('state'), secret: process.env.WHOOP_CLIENT_SECRET })
    if (!checked.ok) return back('invalid_state')
    path = whoopReturnPath(checked.returnTo)
    if (params.get('error')) return back('denied')
    const code = params.get('code')
    if (!code) return back('error')

    const service = getServiceClient()
    if (!service) return back('not_configured')

    const token = await exchangeCode(code, whoopRedirectUri())
    const cols = tokensToColumns(token)
    const whoopUserId = await fetchWhoopUserId(token.access_token)
    const { error } = await service.from('connections').upsert(
      {
        user_id: checked.userId,
        provider: 'whoop',
        external_athlete_id: whoopUserId,
        ...cols,
        status: 'active',
        last_error: null,
        last_synced_at: null,
        last_attempt_at: null,
        // The first sync reads the last 60 days into the morning checks (fixed window, no setting).
        backfill_days: WHOOP_BACKFILL_DAYS,
        backfill_complete: false,
        backfill_cursor: null,
        backfill_imported: 0,
        backfill_total: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,provider' }
    )
    if (error) throw error
    // Start the backfill right away (fire and forget); the hourly cron is the safety net.
    const cron = await getSetting(service, 'cron_token').catch(() => null)
    if (cron) {
      const run = fetch(`${origin}/api/sync/whoop/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sync-token': cron },
        body: JSON.stringify({ userId: checked.userId }),
      }).catch(() => null)
      await Promise.race([run, new Promise((r) => setTimeout(r, 1000))])
    }
    return back('connected')
  } catch (err) {
    console.warn('WHOOP callback failed:', err?.message)
    return back('error')
  }
}
