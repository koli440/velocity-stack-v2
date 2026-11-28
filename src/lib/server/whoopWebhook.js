// src/lib/server/whoopWebhook.js
// WHOOP webhooks (v2 model): recovery.updated / sleep.updated only say "something changed for user X". Nothing is
// imported from the payload: the rider's connection is made due and the normal WHOOP sync reads the data (idempotent
// per day). Other event types (workouts, deletions) are acknowledged and ignored.

import { parseWebhookEvent, WHOOP_SYNC_EVENTS } from '../whoop.js'

/** @returns {Promise<{ handled: 'ignored'|'unknown_user'|'sync_triggered' }>} */
export async function handleWhoopEvent(service, body, { triggerSync } = {}) {
  const event = parseWebhookEvent(body)
  if (!event || !WHOOP_SYNC_EVENTS.includes(event.type)) return { handled: 'ignored' }
  const { data, error } = await service
    .from('connections')
    .select('id, user_id')
    .eq('provider', 'whoop')
    .eq('status', 'active')
    .eq('external_athlete_id', event.userId)
  if (error) throw new Error(error.message)
  if (!data?.length) return { handled: 'unknown_user' }
  for (const conn of data) {
    await service.from('connections').update({ last_attempt_at: null }).eq('id', conn.id)
    await triggerSync?.(conn.user_id)
  }
  return { handled: 'sync_triggered' }
}
