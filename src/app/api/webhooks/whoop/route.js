import { NextResponse } from 'next/server'
import { getServiceClient } from '../../../../lib/server/connections'
import { getSetting } from '../../../../lib/server/stravaSetup'
import { handleWhoopEvent } from '../../../../lib/server/whoopWebhook'
import { appOrigin } from '../../../../lib/server/appUrl'
import { verifyWebhookSignature } from '../../../../lib/whoop'

export const maxDuration = 60
export const dynamic = 'force-dynamic'

// Starts the rider's WHOOP sync via our own authenticated run endpoint and returns quickly (WHOOP wants a 2XX
// within about a second and retries non-2XX responses).
function makeTriggerSync(req, service) {
  return async (userId) => {
    const token = await getSetting(service, 'cron_token')
    if (!token) return
    const run = fetch(`${appOrigin(req)}/api/sync/whoop/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sync-token': token },
      body: JSON.stringify({ userId }),
    }).catch(() => null)
    await Promise.race([run, new Promise((r) => setTimeout(r, 1000))])
  }
}

export async function POST(req) {
  const secret = process.env.WHOOP_CLIENT_SECRET
  if (!secret) return NextResponse.json({ error: 'Not configured' }, { status: 503 })
  const rawBody = await req.text()
  // Signed with the app's client secret: base64(HMAC-SHA256(timestamp + raw body)).
  const ok = verifyWebhookSignature({
    rawBody,
    signature: req.headers.get('x-whoop-signature'),
    timestamp: req.headers.get('x-whoop-signature-timestamp'),
    secret,
  })
  if (!ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  try {
    let body = null
    try {
      body = JSON.parse(rawBody)
    } catch {
      return NextResponse.json({ received: true })
    }
    const service = getServiceClient()
    if (!service) return NextResponse.json({ received: true })
    const result = await handleWhoopEvent(service, body, { triggerSync: makeTriggerSync(req, service) })
    return NextResponse.json({ received: true, handled: result.handled })
  } catch (err) {
    // 200: the hourly safety-net sync catches up.
    console.warn('WHOOP webhook failed:', err?.message)
    return NextResponse.json({ received: true })
  }
}
