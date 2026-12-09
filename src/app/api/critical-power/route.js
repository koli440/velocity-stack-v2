// GET /api/critical-power?riderId=&days= - the rider's CP / W′ estimate (src/lib/criticalPower.js) with its
// points, fit, confidence and warnings, plus the cp_history. The default 90 day estimate is also recorded in
// cp_history when it changed. Access is checked with the caller's own token (owner or active coach); reads
// use the service role so the power streams of a CP test never travel to the browser.
import { NextResponse } from 'next/server'
import { getRequestUser } from '../../../lib/supabaseServer'
import { getServiceClient } from '../../../lib/server/connections'
import { computeCp, recordCp, fetchCpHistory, clampDays } from '../../../lib/server/criticalPowerData'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req) {
  const { supabase: rls, user } = await getRequestUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const service = getServiceClient()
  if (!service) return NextResponse.json({ error: 'not configured' }, { status: 503 })

  const url = new URL(req.url)
  const requested = url.searchParams.get('riderId')
  const riderId = requested && UUID_RE.test(requested) ? requested.toLowerCase() : user.id
  if (riderId !== user.id) {
    const { data: isCoach, error } = await rls.rpc('is_coach_of', { p_rider: riderId })
    if (error || !isCoach) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  try {
    const now = new Date()
    const estimate = await computeCp(service, riderId, { days: clampDays(url.searchParams.get('days') ?? undefined), now })
    await recordCp(service, riderId, estimate, { now })
    const { history } = await fetchCpHistory(service, riderId)
    return NextResponse.json({ estimate, history }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('critical-power failed:', err?.message)
    return NextResponse.json({ error: 'Could not compute CP' }, { status: 500 })
  }
}
