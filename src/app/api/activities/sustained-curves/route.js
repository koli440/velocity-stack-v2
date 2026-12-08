// POST /api/activities/sustained-curves - backfills activities.sustained_curves ("longest time at
// or above X", src/lib/sustainedCurves.js) for one rider's rides that do not have it yet, a few
// per call. The activity page calls it in a loop until `remaining` is 0, then reloads the baseline.
// Body (optional): { riderId } - an active coach may backfill a coached rider. Access is checked
// with the caller's own token (is_coach_of); reads and writes use the service role so the
// (large) time_series never travels to the browser.
import { NextResponse } from 'next/server'
import { getRequestUser } from '../../../../lib/supabaseServer'
import { getServiceClient } from '../../../../lib/server/connections'
import { computeSustainedCurves } from '../../../../lib/sustainedCurves'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const BATCH = 8

export async function POST(req) {
  const { supabase: rls, user } = await getRequestUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const service = getServiceClient()
  if (!service) return NextResponse.json({ error: 'not configured' }, { status: 503 })

  let body = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const riderId = typeof body?.riderId === 'string' && body.riderId ? body.riderId : user.id
  if (riderId !== user.id) {
    const { data: isCoach, error } = await rls.rpc('is_coach_of', { p_rider: riderId })
    if (error || !isCoach) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  try {
    const { data: rows, error } = await service
      .from('activities')
      .select('id, time_series')
      .eq('user_id', riderId)
      .is('sustained_curves', null)
      .order('activity_date', { ascending: false })
      .limit(BATCH)
    if (error) throw error

    let updated = 0
    for (const row of rows || []) {
      const curves = computeSustainedCurves(row.time_series)
      const { error: upErr } = await service
        .from('activities')
        .update({ sustained_curves: curves })
        .eq('id', row.id)
        .is('sustained_curves', null)
      if (upErr) throw upErr
      updated++
    }

    const { count, error: countErr } = await service
      .from('activities')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', riderId)
      .is('sustained_curves', null)
    if (countErr) throw countErr

    return NextResponse.json({ success: true, updated, remaining: count ?? 0 })
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
