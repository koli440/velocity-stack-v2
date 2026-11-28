// src/lib/server/whoopSync.js
//
// WHOOP -> morning checks (docs/integrations.md "WHOOP", docs/morning-check.md). One run per connection: read the
// recovery + sleep collections of the window (60 days on the first sync, then the last sync minus 3 days), map them
// per wake-up day (mapWhoopDays) and merge each day into public.morning_checks (planMorningCheckWrite):
// idempotent per (rider, date), subjective scores and the note are never written, a manual entry only gets its
// empty device fields filled. Writes use the service role; concurrent edits are handled optimistically.

import { classifySyncError, PROVIDER_LABELS } from '../syncPlan.js'
import { mapWhoopDays, planMorningCheckWrite, whoopWindowStart, WHOOP_BACKFILL_DAYS } from '../whoop.js'
import { createWhoopClient, getFreshAccessToken } from './whoopProvider.js'

const EXISTING_COLUMNS = 'id, check_date, source, updated_at, resting_hr_bpm, rmssd_ms, sleep_duration_min, sleep_efficiency_pct, bedtime, wake_time, measured_at'

/**
 * Merges one day. Returns 'inserted' | 'updated' | 'unchanged'. Retries once when the row changed (or appeared)
 * between the read and the write, so a rider saving the form at the same moment is never overwritten.
 */
export async function mergeWhoopDay(service, riderId, day, { attempts = 2 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const { data: existing, error: readErr } = await service
      .from('morning_checks')
      .select(EXISTING_COLUMNS)
      .eq('rider_id', riderId)
      .eq('check_date', day.check_date)
      .maybeSingle()
    if (readErr) throw new Error(readErr.message)
    const plan = planMorningCheckWrite(existing, day.fields)
    if (plan.action === 'none') return 'unchanged'
    if (plan.action === 'insert') {
      const { error } = await service.from('morning_checks').insert({ rider_id: riderId, check_date: day.check_date, ...plan.fields })
      if (!error) return 'inserted'
      if (error.code === '23505') continue // the rider (or a parallel run) created the day meanwhile: merge into it
      throw new Error(error.message)
    }
    const { data, error } = await service
      .from('morning_checks')
      .update(plan.fields)
      .eq('id', existing.id)
      .eq('updated_at', existing.updated_at)
      .select('id')
    if (error) throw new Error(error.message)
    if (data?.length) return 'updated'
  }
  throw new Error('The morning check changed during the sync; retrying on the next run.')
}

/** Sync one WHOOP connection. Never throws; returns the shared result shape of the sync runners. */
export async function syncWhoopConnection(service, conn, deps = {}) {
  const { fetchImpl = fetch, now = () => new Date(), makeClient = createWhoopClient, getToken = getFreshAccessToken, merge = mergeWhoopDay } = deps
  const startedAt = now()
  const result = { userId: conn.user_id, imported: 0, upgraded: 0, skipped: 0, failed: 0, handled: 0, complete: true, more: false, repaired: 0 }
  let fatalMessage = null
  let softMessage = null
  let done = false
  const firstSync = conn.backfill_complete === false || !conn.last_synced_at
  try {
    const token = await getToken(service, conn, { fetchImpl, now: startedAt.getTime() })
    const client = makeClient({ accessToken: token, fetchImpl })
    const start = whoopWindowStart({ backfillComplete: conn.backfill_complete, lastSyncedAt: conn.last_synced_at, now: startedAt.getTime() })
    // Sleeps may start the evening before the first day: read one extra day of sleeps.
    const sleepStart = new Date(Date.parse(start) - 86400000).toISOString()
    const [sleeps, recoveries] = [await client.sleeps({ start: sleepStart }), await client.recoveries({ start: sleepStart })]
    const days = mapWhoopDays({ sleeps, recoveries })
    for (const day of days) {
      if (deps.deadline && Date.now() >= deps.deadline) {
        softMessage = 'Time budget used, continuing on the next run.'
        break
      }
      try {
        const outcome = await merge(service, conn.user_id, day)
        result.handled++
        if (outcome === 'unchanged') result.skipped++
        else result.imported++
      } catch (err) {
        result.failed++
        softMessage = softMessage || String(err?.message || 'Saving a morning check failed').slice(0, 300)
      }
    }
    done = !softMessage
  } catch (err) {
    const c = classifySyncError(err, 'whoop')
    if (c.fatal) fatalMessage = c.message
    else softMessage = err?.status === 429 ? `${PROVIDER_LABELS.whoop} rate limit reached, continuing on the next run.` : c.message
  }
  result.error = fatalMessage || softMessage || null
  result.fatal = !!fatalMessage
  result.backfillComplete = !firstSync || done
  try {
    await service.rpc('record_connection_result_for', {
      p_user_id: conn.user_id,
      p_provider: 'whoop',
      p_error: result.error,
      p_fatal: result.fatal,
      p_synced_at: done ? startedAt.toISOString() : null,
    })
    if (firstSync && done) {
      await service.rpc('record_backfill_progress', {
        p_user_id: conn.user_id,
        p_provider: 'whoop',
        p_backfill_days: conn.backfill_days ?? WHOOP_BACKFILL_DAYS,
        p_cursor: null,
        p_complete: true,
        p_imported_delta: result.imported - (Number(conn.backfill_imported) || 0),
        p_total: result.imported,
      })
    }
  } catch (err) {
    console.warn('recording WHOOP sync result failed:', err?.message)
  }
  return result
}

/** Sequential runs until the deadline (same contract as runIntervalsSync). */
export async function runWhoopSync(service, connections, deps = {}) {
  const results = []
  const deadline = deps.deadline ?? Infinity
  for (const conn of connections || []) {
    if (Date.now() >= deadline) break
    results.push(await syncWhoopConnection(service, conn, deps))
  }
  return results
}
