import { NextResponse } from 'next/server'
import { getRequestUser } from '../../../../lib/supabaseServer'
import { getServiceClient } from '../../../../lib/server/connections'
import { getFreshAccessToken, revokeAccess } from '../../../../lib/server/whoopProvider'
import { isWhoopConfigured } from '../../../../lib/whoop'

export const dynamic = 'force-dynamic'

// Whether WHOOP can be connected on this deployment (drives the "not configured" card state).
export async function GET() {
  return NextResponse.json({ configured: isWhoopConfigured() && !!getServiceClient() })
}

// Disconnect: revoke our access at WHOOP (best effort; WHOOP then stops webhooks for the rider), then clear the
// tokens and stop syncing. Morning checks already filled stay.
export async function DELETE(req) {
  try {
    const { supabase, user } = await getRequestUser(req)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const service = getServiceClient()
    if (service && isWhoopConfigured()) {
      const { data } = await service
        .from('connections')
        .select('user_id, access_token, refresh_token, token_expires_at')
        .eq('user_id', user.id)
        .eq('provider', 'whoop')
        .maybeSingle()
      if (data?.refresh_token) {
        const token = await getFreshAccessToken(service, data).catch(() => data.access_token)
        await revokeAccess(token)
      }
    }
    const { error } = await supabase.rpc('disconnect_connection', { p_provider: 'whoop' })
    if (error) throw new Error(error.message)
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
