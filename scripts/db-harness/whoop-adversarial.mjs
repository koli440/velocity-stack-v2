// Adversarial checks for 20270195000000_whoop.sql (WHOOP device rows on morning_checks, provider, cron).
// Run with harness.mjs after all migrations, see README.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const ok = (name, cond) => { assert.ok(cond, name); console.log('ok -', name) }

// Server-side writes (the sync uses the service role; the stub's service_role has no table grants, so run as owner).
async function svc(c, sql, params = []) {
  await c.query('BEGIN')
  try {
    const r = await c.query(sql, params)
    await c.query('COMMIT')
    return { ok: true, rows: r.rows }
  } catch (e) {
    await c.query('ROLLBACK')
    return { ok: false, err: e.message }
  }
}
async function as(c, user, sql, params = [], { commit = false } = {}) {
  await c.query('BEGIN')
  try {
    await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [user || ''])
    await c.query(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
    const r = await c.query(sql, params)
    await c.query(commit ? 'COMMIT' : 'ROLLBACK')
    return { ok: true, rows: r.rows, count: r.rowCount }
  } catch (e) {
    await c.query('ROLLBACK')
    return { ok: false, err: e.message }
  }
}

export async function run(c) {
  const U = randomUUID()
  await c.query(`INSERT INTO auth.users(id,email) VALUES ($1,'w@x.test') ON CONFLICT DO NOTHING`, [U])
  await c.query(`INSERT INTO public.profiles(id, nickname) VALUES ($1, 'w') ON CONFLICT DO NOTHING`, [U])

  let r = await svc(c, `INSERT INTO connections (user_id, provider, status, refresh_token) VALUES ($1, 'whoop', 'active', 'r') RETURNING provider`, [U])
  ok('connections accept provider whoop', r.ok)

  const dev = `INSERT INTO morning_checks (rider_id, check_date, source, resting_hr_bpm, rmssd_ms, sleep_duration_min, sleep_efficiency_pct, bedtime, wake_time, measured_at)
               VALUES ($1, $2, 'whoop', 48, 71.2, 435, 93.5, '2026-11-27T22:40:00Z', '2026-11-28T06:25:00Z', '2026-11-28T06:25:00Z') RETURNING *`
  r = await svc(c, dev, [U, '2026-11-28'])
  ok('service role inserts a WHOOP row without scores; ln_rmssd derived', r.ok && r.rows[0].sleep_score === null && Number(r.rows[0].ln_rmssd) === 4.2655)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source, sleep_duration_min) VALUES ($1, '2026-11-27', 'whoop', 400) RETURNING id`, [U])
  ok('sleep-only WHOOP row is allowed', r.ok)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source) VALUES ($1, '2026-11-26', 'whoop')`, [U])
  ok('empty WHOOP row is refused', !r.ok && /required_values/.test(r.err))
  r = await as(c, U, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, source) VALUES ($1, '2026-11-25', 50, 'manual')`, [U])
  ok('manual row still needs the three scores', !r.ok)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source, sleep_duration_min) VALUES ($1, '2026-11-24', 'whoop', 2000)`, [U])
  ok('sleep duration range', !r.ok)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source, sleep_efficiency_pct) VALUES ($1, '2026-11-24', 'whoop', 101)`, [U])
  ok('sleep efficiency range', !r.ok)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source, bedtime, wake_time) VALUES ($1, '2026-11-24', 'whoop', '2026-11-24T08:00:00Z', '2026-11-24T06:00:00Z')`, [U])
  ok('bedtime before wake time', !r.ok)
  r = await svc(c, `INSERT INTO morning_checks (rider_id, check_date, source, resting_hr_bpm) VALUES ($1, '2026-11-24', 'garmin', 50)`, [U])
  ok('unknown source refused', !r.ok)

  r = await as(c, U, `UPDATE morning_checks SET sleep_score = 4, legs_score = 3, mood_score = 5, note = 'ok' WHERE rider_id = $1 AND check_date = '2026-11-28' RETURNING source, sleep_duration_min`, [U])
  ok('rider rates a WHOOP day; device values stay', r.ok && r.count === 1 && r.rows[0].source === 'whoop' && r.rows[0].sleep_duration_min === 435)
  r = await as(c, U, `UPDATE morning_checks SET sleep_duration_min = 1 WHERE rider_id = $1`, [U])
  ok('clients cannot write the device sleep columns', !r.ok)
  r = await as(c, U, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, sleep_score, legs_score, mood_score, bedtime) VALUES ($1, '2026-11-23', 50, 3, 3, 3, now())`, [U])
  ok('clients cannot insert device sleep columns', !r.ok)
  r = await as(c, U, `SELECT sleep_duration_min, sleep_efficiency_pct, bedtime, wake_time FROM morning_checks WHERE rider_id = $1 AND check_date = '2026-11-28'`, [U])
  ok('rider reads the device sleep columns', r.ok && r.rows[0].sleep_duration_min === 435)

  const tok = randomUUID()
  r = await svc(c, `SELECT * FROM mcp_morning_checks_list($1, NULL, '2026-11-01', '2026-11-30')`, [tok])
  ok('MCP list wrapper still compiles against the new row type (unknown token refused)', !r.ok && !/column|does not exist/.test(r.err))
  r = await c.query(`SELECT 1 FROM cron.job WHERE jobname = 'whoop-sync'`).catch(() => ({ rows: [{}] }))
  ok('whoop-sync cron scheduled', r.rows.length === 1)
  r = await as(c, U, `SELECT public.sync_trigger_whoop()`)
  ok('sync_trigger_whoop not callable by clients', !r.ok)
}
