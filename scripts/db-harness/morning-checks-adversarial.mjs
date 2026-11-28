// Adversarial checks for 20270194000000_morning_checks.sql (morning checks + MCP wrappers + thresholds).
// Run with harness.mjs after all migrations, see README.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

const ok = (name, cond) => { assert.ok(cond, name); console.log('ok -', name) }
const sha = (s) => createHash('sha256').update(s).digest('hex')

async function svc(c, sql, params = []) {
  await c.query('BEGIN')
  try {
    await c.query('SET LOCAL ROLE service_role')
    const r = await c.query(sql, params)
    await c.query('COMMIT')
    return { ok: true, rows: r.rows }
  } catch (e) {
    await c.query('ROLLBACK')
    return { ok: false, err: e.message }
  }
}
// Runs as a signed-in user (RLS applies). Returns { ok, rows, err }; always rolled back unless commit.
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
  const U = {}
  for (const n of ['rider', 'coach', 'stranger', 'owner', 'ex']) {
    U[n] = randomUUID()
    await c.query(`INSERT INTO auth.users(id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [U[n], n + '@x.test'])
    await c.query(`INSERT INTO public.profiles(id, nickname) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [U[n], n])
  }
  await c.query(`INSERT INTO coaching_relationships(coach_id,rider_id,status,initiated_by,responded_at) VALUES ($1,$2,'active',$1,now())`, [U.coach, U.rider])
  await c.query(`INSERT INTO coaching_relationships(coach_id,rider_id,status,initiated_by,responded_at,ended_at) VALUES ($1,$2,'ended',$1,now(),now())`, [U.ex, U.rider])

  // ---- Table + RLS ----
  const ins = `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, rmssd_ms, sleep_score, legs_score, mood_score, note, source)
               VALUES ($1, $2, 48, 72.5, 4, 3, 5, '  ok  ', 'manual') RETURNING *`
  let r = await as(c, U.rider, ins, [U.rider, '2026-11-20'], { commit: true })
  ok('rider inserts an own check; ln_rmssd derived; note trimmed', r.ok && Number(r.rows[0].ln_rmssd) === 4.2836 && r.rows[0].note === 'ok')
  const id = r.rows[0].id
  r = await as(c, U.rider, ins, [U.rider, '2026-11-20'])
  ok('one check per day', !r.ok && /morning_checks_one_per_day/.test(r.err))
  r = await as(c, U.coach, ins, [U.rider, '2026-11-21'])
  ok('active coach cannot insert for the athlete', !r.ok)
  r = await as(c, U.stranger, ins, [U.rider, '2026-11-21'])
  ok('stranger cannot insert for the rider', !r.ok)
  r = await as(c, U.rider, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, ln_rmssd, sleep_score, legs_score, mood_score) VALUES ($1,'2026-11-22',50,9,3,3,3)`, [U.rider])
  ok('ln_rmssd cannot be written', !r.ok)
  r = await as(c, U.rider, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, sleep_score, legs_score, mood_score) VALUES ($1,'2026-11-22',50,6,3,3)`, [U.rider])
  ok('score range enforced', !r.ok && /morning_checks_sleep_range/.test(r.err))
  r = await as(c, U.rider, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, sleep_score, legs_score, mood_score, source) VALUES ($1,'2026-11-22',50,3,3,3,'garmin')`, [U.rider])
  ok('source enforced', !r.ok)
  r = await as(c, U.rider, `INSERT INTO morning_checks (rider_id, check_date, resting_hr_bpm, sleep_score, legs_score, mood_score, note) VALUES ($1,'2026-11-22',50,3,3,3,repeat('x',501))`, [U.rider])
  ok('note length enforced', !r.ok)

  r = await as(c, U.coach, `SELECT * FROM morning_checks WHERE rider_id = $1`, [U.rider])
  ok('active coach reads the athlete checks', r.ok && r.rows.length === 1)
  r = await as(c, U.ex, `SELECT * FROM morning_checks WHERE rider_id = $1`, [U.rider])
  ok('ended coach reads nothing', r.ok && r.rows.length === 0)
  r = await as(c, U.stranger, `SELECT * FROM morning_checks WHERE rider_id = $1`, [U.rider])
  ok('stranger reads nothing', r.ok && r.rows.length === 0)
  r = await as(c, null, `SELECT * FROM morning_checks`)
  ok('anon has no access', !r.ok)
  r = await as(c, U.coach, `UPDATE morning_checks SET mood_score = 1 WHERE id = $1`, [id])
  ok('coach cannot update', r.ok && r.count === 0)
  r = await as(c, U.coach, `DELETE FROM morning_checks WHERE id = $1`, [id])
  ok('coach cannot delete', r.ok && r.count === 0)
  r = await as(c, U.rider, `UPDATE morning_checks SET rider_id = $2 WHERE id = $1`, [id, U.stranger])
  ok('rider_id is not updatable', !r.ok)
  r = await as(c, U.rider, `UPDATE morning_checks SET rmssd_ms = NULL, mood_score = 2 WHERE id = $1 RETURNING ln_rmssd, created_at, updated_at`, [id])
  ok('rider updates; ln_rmssd follows', r.ok && r.rows[0].ln_rmssd === null)

  // ---- MCP wrappers ----
  const app = (await c.query(
    `INSERT INTO developer_apps(owner_user_id, name, slug, client_id, scopes, status) VALUES ($1,'Claude','claude-mc','cid-mc',$2,'approved') RETURNING id`,
    [U.owner, ['profile:read', 'plans:read', 'plans:write', 'activities:read']]
  )).rows[0].id
  const token = async (user, scopes) => {
    const t = randomUUID()
    await c.query(
      `INSERT INTO oauth_grants(family_id, app_id, user_id, scopes, access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, now() + interval '1 hour', $5, now() + interval '30 days')`,
      [app, user, scopes, sha(t), sha(t + 'r')]
    )
    return sha(t)
  }
  const RW = ['plans:read', 'plans:write']
  const T = { rider: await token(U.rider, RW), coach: await token(U.coach, RW), stranger: await token(U.stranger, RW), ro: await token(U.rider, ['plans:read']) }

  const F = { resting_hr_bpm: 47, rmssd_ms: 80.4, sleep_score: 4, legs_score: 4, mood_score: 4, note: 'x', source: 'manual' }
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-23', $2::jsonb)`, [T.rider, JSON.stringify(F)])
  ok('rider creates an own check via MCP', r.ok && r.rows[0].rider_id === U.rider && Number(r.rows[0].ln_rmssd) > 4)
  const mid = r.rows[0].id
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-23', $2::jsonb)`, [T.rider, JSON.stringify(F)])
  ok('duplicate day -> friendly error', !r.ok && /already exists/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-24', $2::jsonb)`, [T.ro, JSON.stringify(F)])
  ok('read token cannot create', !r.ok && /insufficient_scope/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-24', $2::jsonb)`, [T.rider, JSON.stringify({ ...F, rider_id: U.stranger })])
  ok('rider_id field rejected', !r.ok && /Invalid fields/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-24', $2::jsonb)`, [T.rider, JSON.stringify({ ...F, ln_rmssd: 1 })])
  ok('ln_rmssd field rejected', !r.ok && /Invalid fields/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-24', $2::jsonb)`, [T.rider, JSON.stringify({ ...F, legs_score: 9 })])
  ok('bad value -> Invalid morning check values', !r.ok && /Invalid morning check values/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_create($1, '2026-11-24', $2::jsonb)`, [T.rider, JSON.stringify({ ...F, resting_hr_bpm: 'abc' })])
  ok('non-number -> Invalid morning check values', !r.ok && /Invalid morning check values/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_update($1, $2, $3::jsonb)`, [T.coach, mid, JSON.stringify({ mood_score: 1 })])
  ok('coach cannot update via MCP', !r.ok && /Morning check not found/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_update($1, $2, $3::jsonb)`, [T.stranger, mid, JSON.stringify({ mood_score: 1 })])
  ok('stranger cannot update via MCP', !r.ok && /Morning check not found/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_check_update($1, $2, $3::jsonb)`, [T.rider, mid, JSON.stringify({ rmssd_ms: null, mood_score: 2 })])
  ok('rider partial update via MCP', r.ok && r.rows[0].rmssd_ms === null && r.rows[0].mood_score === 2 && r.rows[0].resting_hr_bpm === 47)
  r = await svc(c, `SELECT * FROM mcp_morning_check_update($1, $2, $3::jsonb)`, [T.rider, mid, JSON.stringify({ check_date: '2026-11-20' })])
  ok('moving onto an existing day -> friendly error', !r.ok && /already exists/.test(r.err))

  r = await svc(c, `SELECT * FROM mcp_morning_checks_list($1, NULL, '2026-09-01', '2026-11-30')`, [T.ro])
  ok('rider lists own checks with a read token', r.ok && r.rows.length === 2)
  r = await svc(c, `SELECT * FROM mcp_morning_checks_list($1, $2, '2026-09-01', '2026-11-30')`, [T.coach, U.rider])
  ok('coach lists athlete checks', r.ok && r.rows.length === 2)
  r = await svc(c, `SELECT * FROM mcp_morning_checks_list($1, $2, '2026-09-01', '2026-11-30')`, [T.stranger, U.rider])
  ok('stranger cannot list', !r.ok && /Rider not found/.test(r.err))
  r = await svc(c, `SELECT * FROM mcp_morning_checks_list($1, NULL, '2025-01-01', '2026-11-30')`, [T.rider])
  ok('range limit', !r.ok && /366/.test(r.err))

  // ---- Thresholds ----
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, 290, $2::jsonb, 71.46) AS j`, [T.rider, JSON.stringify({ lt1_power_w: 210, lt1_hr: 140, lt2_power_w: 280, lt2_hr: 165 })])
  ok('rider sets FTP, LT and weight', r.ok && r.rows[0].j.ftp.ftp_w === 290 && r.rows[0].j.lt.lt2_power_w === 280 && Number(r.rows[0].j.weight.weight_kg) === 71.5)
  const prof = (await c.query('SELECT ftp_w FROM profiles WHERE id = $1', [U.rider])).rows[0]
  ok('profile FTP follows the history (existing trigger)', prof.ftp_w == null || prof.ftp_w === 290)
  const st = (await c.query('SELECT changed_by, set_by_coach FROM ftp_history WHERE user_id = $1', [U.rider])).rows[0]
  ok('history stamped as the rider', st.changed_by === U.rider && st.set_by_coach === false)
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, 295, NULL, NULL) AS j`, [T.rider])
  ok('same-day entry replaced', r.ok && r.rows[0].j.ftp.ftp_w === 295 && (await c.query('SELECT count(*)::int n FROM ftp_history WHERE user_id = $1', [U.rider])).rows[0].n === 1)
  r = await svc(c, `SELECT mcp_thresholds_update($1, $2, CURRENT_DATE - 1, 300, NULL, NULL) AS j`, [T.coach, U.rider])
  ok('active coach sets athlete FTP, stamped set_by_coach', r.ok && (await c.query('SELECT set_by_coach FROM ftp_history WHERE user_id = $1 AND effective_from = CURRENT_DATE - 1', [U.rider])).rows[0].set_by_coach === true)
  r = await svc(c, `SELECT mcp_thresholds_update($1, $2, CURRENT_DATE, 300, NULL, NULL) AS j`, [T.stranger, U.rider])
  ok('stranger cannot set thresholds', !r.ok && /Rider not found/.test(r.err))
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, 300, NULL, NULL) AS j`, [T.ro])
  ok('read token cannot set thresholds', !r.ok && /insufficient_scope/.test(r.err))
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, 9000, NULL, NULL) AS j`, [T.rider])
  ok('FTP range -> Invalid threshold values', !r.ok && /Invalid threshold values/.test(r.err))
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, NULL, $2::jsonb, NULL) AS j`, [T.rider, JSON.stringify({ lt1_power_w: 300, lt2_power_w: 280 })])
  ok('LT1 >= LT2 refused', !r.ok && /Invalid threshold values/.test(r.err))
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE, NULL, $2::jsonb, NULL) AS j`, [T.rider, JSON.stringify({ user_id: U.stranger })])
  ok('unknown LT key refused', !r.ok && /Invalid fields/.test(r.err))
  r = await svc(c, `SELECT mcp_thresholds_update($1, NULL, CURRENT_DATE + 10, 280, NULL, NULL) AS j`, [T.rider])
  ok('future date refused', !r.ok)
  r = await svc(c, `SELECT mcp_thresholds_at($1, NULL, CURRENT_DATE - 1) AS j`, [T.rider])
  ok('thresholds_at returns the entry valid that day', r.ok && r.rows[0].j.ftp.ftp_w === 300 && r.rows[0].j.lt === null)

  // ---- Grants ----
  for (const role of ['anon', 'authenticated']) {
    for (const q of [`SELECT * FROM mcp_morning_checks_list($1, NULL, '2026-11-01', '2026-11-30')`, `SELECT mcp_thresholds_at($1, NULL, CURRENT_DATE)`]) {
      const res = await as(c, role === 'anon' ? null : U.rider, q, [T.rider])
      ok(`${role} cannot execute ${q.slice(0, 40)}`, !res.ok)
    }
  }
  // Idempotent: the migration can be applied again.
  const fs = await import('node:fs')
  const file = process.env.MIG
  if (file) {
    await c.query(fs.readFileSync(file, 'utf8'))
    ok('migration re-applies cleanly', true)
  }
}
