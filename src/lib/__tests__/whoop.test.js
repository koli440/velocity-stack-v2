// Run with: node --test src/lib/__tests__/whoop.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  WHOOP_SCOPES, WHOOP_DEVICE_FIELDS, buildAuthorizeUrl, tokensToColumns, tokenNeedsRefresh, isRevokedGrant,
  parseRateLimit, isRateLimitNear, verifyWebhookSignature, parseWebhookEvent, offsetMinutes, localDay, asleepMinutes,
  sleepFields, recoveryFields, mapWhoopDays, planMorningCheckWrite, whoopWindowStart,
} from '../whoop.js'
import { mergeWhoopDay, syncWhoopConnection } from '../server/whoopSync.js'
import { handleWhoopEvent } from '../server/whoopWebhook.js'
import { morningCheckView } from '../mcp/tools.js'
import { readinessByDay, trendSeries } from '../morningReadiness.js'
import { validateMorningCheck, formFromCheck, sleepSummary, needsScores, formatSleepDuration } from '../morningCheck.js'
import { minIntervalFor } from '../syncPlan.js'

const NOW = Date.parse('2026-11-28T09:00:00Z')

const sleep = (over = {}) => ({
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  cycle_id: 1001,
  user_id: 42,
  start: '2026-11-27T22:40:00.000Z',
  end: '2026-11-28T06:25:00.000Z',
  timezone_offset: '+01:00',
  nap: false,
  score_state: 'SCORED',
  score: {
    stage_summary: {
      total_in_bed_time_milli: 27900000,
      total_awake_time_milli: 1800000,
      total_no_data_time_milli: 0,
      total_light_sleep_time_milli: 12600000, // 210 min
      total_slow_wave_sleep_time_milli: 6300000, // 105 min
      total_rem_sleep_time_milli: 7200000, // 120 min
    },
    sleep_performance_percentage: 88,
    sleep_efficiency_percentage: 93.456,
  },
  ...over,
})

const recovery = (over = {}) => ({
  cycle_id: 1001,
  sleep_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  user_id: 42,
  score_state: 'SCORED',
  score: { user_calibrating: false, recovery_score: 34, resting_heart_rate: 47.6, hrv_rmssd_milli: 71.234, spo2_percentage: 96, skin_temp_celsius: 33.7 },
  ...over,
})

// ---- OAuth / tokens / rate limits ----

test('authorize URL: WHOOP endpoint, only the needed scopes, state >= 8 chars', () => {
  const u = new URL(buildAuthorizeUrl({ clientId: 'cid', redirectUri: 'https://x/cb', state: 'abcdefgh.sig' }))
  assert.equal(u.origin + u.pathname, 'https://api.prod.whoop.com/oauth/oauth2/auth')
  assert.equal(u.searchParams.get('scope'), 'offline read:recovery read:sleep read:profile')
  assert.equal(u.searchParams.get('response_type'), 'code')
  assert.deepEqual(WHOOP_SCOPES.filter((s) => /cycles|workout|body/.test(s)), [])
  assert.throws(() => buildAuthorizeUrl({ clientId: 'c', redirectUri: 'r', state: 'short' }))
})

test('tokens: columns from expires_in, refresh skew, revoked grants', () => {
  const cols = tokensToColumns({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }, NOW)
  assert.deepEqual(cols, { access_token: 'a', refresh_token: 'r', token_expires_at: new Date(NOW + 3600e3).toISOString() })
  assert.equal(tokensToColumns({ access_token: 'a' }), null)
  assert.equal(tokenNeedsRefresh(cols.token_expires_at, NOW), false)
  assert.equal(tokenNeedsRefresh(cols.token_expires_at, NOW + 3500e3), true)
  assert.equal(tokenNeedsRefresh(null), true)
  assert.equal(isRevokedGrant(400, {}), true)
  assert.equal(isRevokedGrant(500, { error: 'invalid_grant' }), true)
  assert.equal(isRevokedGrant(502, null), false)
})

test('rate limit headers', () => {
  const rl = parseRateLimit(new Map([['x-ratelimit-limit', '100;window=60'], ['x-ratelimit-remaining', '3'], ['x-ratelimit-reset', '12']]))
  assert.deepEqual(rl, { limit: 100, remaining: 3, resetS: 12 })
  assert.equal(isRateLimitNear(rl), true)
  assert.equal(parseRateLimit(new Map()), null)
})

// ---- Webhooks ----

test('webhook signature: base64 HMAC-SHA256 of timestamp + raw body with the client secret', () => {
  const raw = '{"user_id":42,"id":"aaaa","type":"recovery.updated","trace_id":"t"}'
  const ts = '1732780800000'
  const sig = createHmac('sha256', 'shh').update(ts + raw).digest('base64')
  assert.equal(verifyWebhookSignature({ rawBody: raw, signature: sig, timestamp: ts, secret: 'shh' }), true)
  assert.equal(verifyWebhookSignature({ rawBody: raw + ' ', signature: sig, timestamp: ts, secret: 'shh' }), false)
  assert.equal(verifyWebhookSignature({ rawBody: raw, signature: sig, timestamp: '1', secret: 'shh' }), false)
  assert.equal(verifyWebhookSignature({ rawBody: raw, signature: sig, timestamp: ts, secret: 'other' }), false)
  assert.equal(verifyWebhookSignature({ rawBody: raw, signature: null, timestamp: ts, secret: 'shh' }), false)
  assert.equal(verifyWebhookSignature({ rawBody: raw, signature: sig, timestamp: ts, secret: '' }), false)
  assert.deepEqual(parseWebhookEvent(JSON.parse(raw)), { userId: '42', type: 'recovery.updated', id: 'aaaa', traceId: 't' })
  assert.equal(parseWebhookEvent({ type: 'x' }), null)
})

test('webhook handler: recovery/sleep updates make the rider due and trigger a sync; others are ignored', async () => {
  const updates = []
  const svc = {
    from: () => {
      const q = {
        _f: {},
        select() { return q },
        eq(c, v) { q._f[c] = v; return q },
        update(p) { updates.push(p); return { eq: async () => ({ error: null }) } },
        then(res) { return Promise.resolve({ data: q._f.external_athlete_id === '42' ? [{ id: 'c1', user_id: 'u1' }] : [], error: null }).then(res) },
      }
      return q
    },
  }
  const triggered = []
  const triggerSync = async (u) => triggered.push(u)
  assert.deepEqual(await handleWhoopEvent(svc, { user_id: 42, type: 'workout.updated', id: 'w' }, { triggerSync }), { handled: 'ignored' })
  assert.deepEqual(await handleWhoopEvent(svc, { user_id: 7, type: 'sleep.updated', id: 's' }, { triggerSync }), { handled: 'unknown_user' })
  assert.deepEqual(await handleWhoopEvent(svc, { user_id: 42, type: 'recovery.updated', id: 's' }, { triggerSync }), { handled: 'sync_triggered' })
  assert.deepEqual(triggered, ['u1'])
  assert.deepEqual(updates, [{ last_attempt_at: null }])
})

// ---- Mapping ----

test('local day of waking up from the WHOOP timezone offset', () => {
  assert.equal(offsetMinutes('+01:00'), 60)
  assert.equal(offsetMinutes('-0530'), -330)
  assert.equal(offsetMinutes('Z'), 0)
  assert.equal(offsetMinutes(null), 0)
  assert.equal(localDay('2026-11-27T23:30:00Z', '+01:00'), '2026-11-28')
  assert.equal(localDay('2026-11-28T03:30:00Z', '-05:00'), '2026-11-27')
  assert.equal(localDay('nope', '+01:00'), null)
})

test('sleep fields: asleep = light + deep + REM, efficiency, bed/wake time; naps and unscored sleeps', () => {
  assert.equal(asleepMinutes(sleep().score.stage_summary), 435)
  assert.deepEqual(sleepFields(sleep()), {
    bedtime: '2026-11-27T22:40:00.000Z',
    wake_time: '2026-11-28T06:25:00.000Z',
    measured_at: '2026-11-28T06:25:00.000Z',
    sleep_duration_min: 435,
    sleep_efficiency_pct: 93.5,
  })
  assert.deepEqual(sleepFields(sleep({ nap: true })), {})
  assert.deepEqual(Object.keys(sleepFields(sleep({ score_state: 'PENDING_SCORE', score: undefined }))), ['bedtime', 'wake_time', 'measured_at'])
})

test('recovery fields: raw resting HR and rMSSD only, never the recovery score / colour', () => {
  const f = recoveryFields(recovery())
  assert.deepEqual(f, { resting_hr_bpm: 48, rmssd_ms: 71.2 })
  for (const k of Object.keys(f)) assert.ok(WHOOP_DEVICE_FIELDS.includes(k))
  assert.ok(!WHOOP_DEVICE_FIELDS.some((k) => /recovery|score|spo2|skin|strain|colou?r/.test(k)))
  assert.deepEqual(recoveryFields(recovery({ score_state: 'UNSCORABLE', score: undefined })), {})
  // Outside the table's ranges -> left out instead of failing the insert.
  assert.deepEqual(recoveryFields(recovery({ score: { resting_heart_rate: 20, hrv_rmssd_milli: 412 } })), {})
})

test('mapWhoopDays: one entry per wake-up day, naps ignored, the recovery-linked sleep wins', () => {
  const nap = sleep({ id: 'nap', nap: true, start: '2026-11-28T12:00:00Z', end: '2026-11-28T12:40:00Z' })
  const shortNight = sleep({ id: 'short', start: '2026-11-28T03:00:00Z', end: '2026-11-28T04:00:00Z' })
  const prev = sleep({ id: 'prev', start: '2026-11-26T22:00:00Z', end: '2026-11-27T05:30:00Z' })
  const days = mapWhoopDays({ sleeps: [shortNight, sleep(), nap, prev], recoveries: [recovery(), recovery({ sleep_id: 'unknown', score: { resting_heart_rate: 60, hrv_rmssd_milli: 20 } })] })
  assert.deepEqual(days.map((d) => d.check_date), ['2026-11-27', '2026-11-28'])
  assert.deepEqual(days[1].fields, { ...sleepFields(sleep()), resting_hr_bpm: 48, rmssd_ms: 71.2 })
  assert.equal(days[0].fields.resting_hr_bpm, undefined) // no recovery for that night
  // Without a recovery the longest sleep of the day is used.
  const [only] = mapWhoopDays({ sleeps: [shortNight, sleep({ id: 'long' })] })
  assert.equal(only.fields.bedtime, '2026-11-27T22:40:00.000Z')
  assert.deepEqual(mapWhoopDays({}), [])
})

// ---- Merge rules ----

const device = { resting_hr_bpm: 48, rmssd_ms: 71.2, sleep_duration_min: 435, sleep_efficiency_pct: 93.5, bedtime: '2026-11-27T22:40:00.000Z', wake_time: '2026-11-28T06:25:00.000Z', measured_at: '2026-11-28T06:25:00.000Z' }

test('merge: new day -> WHOOP row without scores', () => {
  const p = planMorningCheckWrite(null, { ...device, sleep_score: 5, note: 'x' })
  assert.equal(p.action, 'insert')
  assert.deepEqual(p.fields, { ...device, source: 'whoop' })
  assert.deepEqual(planMorningCheckWrite(null, {}), { action: 'none', fields: {} })
})

test('merge: a manual entry only gets its empty device fields; scores and note are never touched', () => {
  const manual = { id: 'm', source: 'manual', resting_hr_bpm: 51, rmssd_ms: null, sleep_score: 2, legs_score: 3, mood_score: 4, note: 'mine', measured_at: '2026-11-28T06:40:00.000Z' }
  const p = planMorningCheckWrite(manual, device)
  assert.equal(p.action, 'update')
  assert.deepEqual(p.fields, { rmssd_ms: 71.2, sleep_duration_min: 435, sleep_efficiency_pct: 93.5, bedtime: device.bedtime, wake_time: device.wake_time })
  for (const k of ['sleep_score', 'legs_score', 'mood_score', 'note', 'source', 'resting_hr_bpm', 'measured_at']) assert.ok(!(k in p.fields), k)
  // Second run: everything filled -> nothing to do (idempotent).
  assert.deepEqual(planMorningCheckWrite({ ...manual, ...p.fields }, device), { action: 'none', fields: {} })
  // A strap measurement counts as manual.
  assert.ok(!('rmssd_ms' in planMorningCheckWrite({ ...manual, source: 'ble', rmssd_ms: 66 }, device).fields))
})

test('merge: a WHOOP row is refreshed when WHOOP re-scores, rider scores stay', () => {
  const row = { id: 'w', source: 'whoop', ...device, sleep_score: 4, legs_score: 4, mood_score: 3, note: 'ok' }
  assert.deepEqual(planMorningCheckWrite(row, device), { action: 'none', fields: {} })
  assert.deepEqual(planMorningCheckWrite({ ...row, bedtime: '2026-11-27T22:40:00+00:00' }, device), { action: 'none', fields: {} })
  const p = planMorningCheckWrite(row, { ...device, rmssd_ms: 69.9, sleep_duration_min: 440 })
  assert.deepEqual(p, { action: 'update', fields: { rmssd_ms: 69.9, sleep_duration_min: 440 } })
})

// Tiny morning_checks table: unique (rider_id, check_date), updated_at stamped on every write.
function fakeDb(rows = []) {
  let tick = 0
  const table = rows.map((r) => ({ ...r }))
  const stamp = () => `2026-11-28T09:00:${String(++tick).padStart(2, '0')}Z`
  const rpcs = []
  const svc = {
    rpcs,
    table,
    rpc: async (name, args) => (rpcs.push([name, args]), { error: null }),
    from() {
      const f = []
      let op = 'select'
      let patch = null
      let single = false
      const q = {
        select() { return q },
        insert(p) { op = 'insert'; patch = p; return q },
        update(p) { op = 'update'; patch = p; return q },
        eq(c, v) { f.push((r) => r[c] === v); return q },
        maybeSingle() { single = true; return q },
        then(res, rej) {
          let out
          if (op === 'insert') {
            if (table.some((r) => r.rider_id === patch.rider_id && r.check_date === patch.check_date)) out = { data: null, error: { code: '23505', message: 'duplicate' } }
            else { table.push({ id: `id${table.length + 1}`, sleep_score: null, legs_score: null, mood_score: null, note: '', ...patch, updated_at: stamp() }); out = { data: null, error: null } }
          } else {
            const hit = table.filter((r) => f.every((g) => g(r)))
            if (op === 'update') { hit.forEach((r) => Object.assign(r, patch, { updated_at: stamp() })); out = { data: hit.map((r) => ({ id: r.id })), error: null } }
            else out = { data: single ? (hit[0] ? { ...hit[0] } : null) : hit, error: null }
          }
          return Promise.resolve(out).then(res, rej)
        },
      }
      return q
    },
  }
  return svc
}

test('mergeWhoopDay: insert, then unchanged (idempotent per rider and day), manual row filled only', async () => {
  const svc = fakeDb([{ id: 'm1', rider_id: 'u1', check_date: '2026-11-27', source: 'manual', resting_hr_bpm: 50, rmssd_ms: 80, sleep_score: 3, legs_score: 3, mood_score: 3, note: 'n', updated_at: 't0' }])
  const day = { check_date: '2026-11-28', fields: device }
  assert.equal(await mergeWhoopDay(svc, 'u1', day), 'inserted')
  assert.equal(await mergeWhoopDay(svc, 'u1', day), 'unchanged')
  assert.equal(svc.table.filter((r) => r.check_date === '2026-11-28').length, 1)
  assert.equal(await mergeWhoopDay(svc, 'u1', { check_date: '2026-11-27', fields: device }), 'updated')
  const m = svc.table.find((r) => r.id === 'm1')
  assert.deepEqual([m.source, m.resting_hr_bpm, m.rmssd_ms, m.sleep_score, m.note, m.sleep_duration_min], ['manual', 50, 80, 3, 'n', 435])
  // The other rider's day is separate.
  assert.equal(await mergeWhoopDay(svc, 'u2', day), 'inserted')
})

test('mergeWhoopDay: a row created by the rider between read and insert is merged, not duplicated', async () => {
  const svc = fakeDb()
  const realFrom = svc.from
  let first = true
  svc.from = () => {
    const q = realFrom()
    const insert = q.insert
    q.insert = (p) => {
      if (first) {
        first = false
        svc.table.push({ id: 'race', rider_id: 'u1', check_date: '2026-11-28', source: 'manual', resting_hr_bpm: 55, rmssd_ms: null, sleep_score: 4, legs_score: 4, mood_score: 4, note: '', updated_at: 'x' })
      }
      return insert(p)
    }
    return q
  }
  assert.equal(await mergeWhoopDay(svc, 'u1', { check_date: '2026-11-28', fields: device }), 'updated')
  assert.equal(svc.table.length, 1)
  assert.equal(svc.table[0].resting_hr_bpm, 55)
  assert.equal(svc.table[0].rmssd_ms, 71.2)
})

test('syncWhoopConnection: 60-day backfill on connect, records the result; a re-run changes nothing', async () => {
  const svc = fakeDb()
  const reads = []
  const client = {
    sleeps: async (o) => (reads.push(['sleeps', o.start]), [sleep(), sleep({ id: 'p', start: '2026-11-26T22:00:00Z', end: '2026-11-27T05:30:00Z' })]),
    recoveries: async (o) => (reads.push(['recoveries', o.start]), [recovery()]),
  }
  const deps = { now: () => new Date(NOW), getToken: async () => 'tok', makeClient: () => client }
  const conn = { user_id: 'u1', provider: 'whoop', backfill_complete: false, backfill_days: 60, last_synced_at: null, backfill_imported: 0 }
  const r1 = await syncWhoopConnection(svc, conn, deps)
  assert.equal(r1.imported, 2)
  assert.equal(r1.error, null)
  assert.equal(reads[0][1], new Date(NOW - 61 * 86400000).toISOString())
  assert.deepEqual(svc.rpcs.map(([n]) => n), ['record_connection_result_for', 'record_backfill_progress'])
  assert.equal(svc.rpcs[1][1].p_complete, true)
  assert.equal(svc.table.length, 2)
  assert.ok(svc.table.every((r) => r.source === 'whoop' && r.sleep_score == null && !('recovery_score' in r)))

  const r2 = await syncWhoopConnection(svc, { ...conn, backfill_complete: true, last_synced_at: new Date(NOW).toISOString() }, deps)
  assert.deepEqual([r2.imported, r2.skipped], [0, 2])
  assert.equal(reads[2][1], new Date(NOW - 4 * 86400000).toISOString())
  assert.equal(svc.table.length, 2)
})

test('syncWhoopConnection: a revoked grant stops the connection (fatal), a 429 is retried later', async () => {
  const svc = fakeDb()
  const authErr = Object.assign(new Error('WHOOP rejected the connection. Reconnect WHOOP.'), { status: 401, fatal: true })
  const r = await syncWhoopConnection(svc, { user_id: 'u1', backfill_complete: true, last_synced_at: 'x' }, { getToken: async () => { throw authErr } })
  assert.equal(r.fatal, true)
  assert.equal(svc.rpcs[0][1].p_fatal, true)
  const rl = Object.assign(new Error('rate'), { status: 429 })
  const r2 = await syncWhoopConnection(fakeDb(), { user_id: 'u1' }, { getToken: async () => 'tok', makeClient: () => ({ sleeps: async () => { throw rl }, recoveries: async () => [] }) })
  assert.equal(r2.fatal, false)
  assert.match(r2.error, /rate limit/)
})

test('sync window: 60 days first, then the last sync minus 3 days', () => {
  assert.equal(whoopWindowStart({ backfillComplete: false, lastSyncedAt: '2026-11-27T00:00:00Z', now: NOW }), new Date(NOW - 60 * 86400000).toISOString())
  assert.equal(whoopWindowStart({ backfillComplete: true, lastSyncedAt: '2026-11-27T00:00:00Z', now: NOW }), '2026-11-24T00:00:00.000Z')
  assert.equal(whoopWindowStart({ backfillComplete: true, lastSyncedAt: '2020-01-01T00:00:00Z', now: NOW }), new Date(NOW - 60 * 86400000).toISOString())
})

test('cron spacing: webhook runs at once, the hourly safety net re-reads a rider every 3 h', () => {
  assert.equal(minIntervalFor('whoop', { userId: 'u1' }), 3)
  assert.equal(minIntervalFor('whoop', {}), 10800)
  assert.equal(minIntervalFor('wahoo', { userId: 'u1' }), 600)
  assert.equal(minIntervalFor('wahoo', { depth: 2 }), 3)
})

// ---- Morning check integration ----

test('WHOOP rows in the app: no scores do not raise a flag; form accepts the source; MCP shows sleep fields', () => {
  const rows = []
  for (let i = 0; i < 20; i++) {
    const d = new Date(Date.parse('2026-11-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10)
    rows.push({ check_date: d, source: 'whoop', resting_hr_bpm: 48, rmssd_ms: 70, sleep_score: null, legs_score: null, mood_score: null })
  }
  const r = readinessByDay(rows).get('2026-11-20')
  assert.equal(r.status, 'normal')
  assert.deepEqual(r.flags, [])
  const s = trendSeries(rows, '2026-11-20', '2026-11-20')[0]
  assert.deepEqual([s.sleep, s.legs, s.mood], [null, null, null])

  const row = { id: 'w', check_date: '2026-11-28', source: 'whoop', resting_hr_bpm: 48, rmssd_ms: '71.2', ln_rmssd: '4.2655', sleep_score: null, legs_score: null, mood_score: null, note: '', ...device, sleep_efficiency_pct: '93.5' }
  const form = formFromCheck(row, '2026-11-28')
  assert.equal(form.source, 'whoop')
  const v = validateMorningCheck({ ...form, sleep_score: 4, legs_score: 3, mood_score: 5 })
  assert.equal(v.value.source, 'whoop')
  assert.ok(!('sleep_duration_min' in v.value)) // device columns are never sent by the form
  assert.equal(needsScores(row), true)
  assert.equal(sleepSummary(row), 'Slept 7 h 15 min · 93.5% efficiency')
  assert.equal(formatSleepDuration(45), '45 min')

  const out = morningCheckView(row)
  assert.deepEqual([out.source, out.sleep, out.sleep_duration_min, out.sleep_efficiency_pct, out.bedtime, out.wake_time], ['whoop', null, 435, 93.5, device.bedtime, device.wake_time])
  assert.ok(!Object.keys(out).some((k) => /recovery/.test(k)))
})

test('migration: provider whoop, nullable device sleep columns, manual rule kept, cron, no secrets', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270195000000_whoop.sql', import.meta.url), 'utf8')
  assert.match(sql, /CHECK \(provider IN \('intervals', 'strava', 'wahoo', 'garmin', 'whoop'\)\)/)
  for (const c of ['sleep_duration_min SMALLINT', 'sleep_efficiency_pct NUMERIC', 'bedtime TIMESTAMPTZ', 'wake_time TIMESTAMPTZ']) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${c}`))
  }
  assert.match(sql, /CHECK \(source IN \('manual', 'ble', 'whoop'\)\)/)
  assert.match(sql, /source <> 'whoop' AND resting_hr_bpm IS NOT NULL AND sleep_score IS NOT NULL/)
  assert.match(sql, /cron\.schedule\('whoop-sync'/)
  assert.doesNotMatch(sql, /recovery_score/)
  assert.doesNotMatch(sql, /GRANT (INSERT|UPDATE)[^;]*sleep_duration_min/)
  assert.doesNotMatch(sql, /WHOOP_CLIENT_SECRET\s*=/)
})
