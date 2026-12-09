// Adversarial checks for 20270203000000_critical_power.sql (CP / W′ history). Run with harness.mjs, see README.
import fs from 'node:fs'
import assert from 'node:assert/strict'
const U = {}
const uid = () => crypto.randomUUID()
async function as(c, user, sql, params = []) {
  await c.query('BEGIN')
  try {
    await c.query(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
    if (user) await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [user])
    const r = await c.query(sql, params)
    await c.query('COMMIT')
    return { ok: true, rows: r.rows, rowCount: r.rowCount }
  } catch (e) {
    await c.query('ROLLBACK')
    return { ok: false, err: e.message }
  }
}
const ok = (name, cond) => { assert.ok(cond, name); console.log('ok -', name) }

export async function run(c) {
  for (const n of ['rider', 'coach', 'stranger', 'pending', 'ended']) {
    U[n] = uid()
    await c.query(`INSERT INTO auth.users(id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [U[n], n + '@x.test'])
    await c.query(`INSERT INTO public.profiles(id) VALUES ($1) ON CONFLICT DO NOTHING`, [U[n]])
  }
  const rel = (coach, rider, status) => c.query(`INSERT INTO coaching_relationships(coach_id,rider_id,status,initiated_by) VALUES ($1,$2,$3,$1)`, [coach, rider, status])
  await rel(U.ended, U.rider, 'ended'); await rel(U.pending, U.rider, 'pending'); await rel(U.coach, U.rider, 'active')
  await c.query(fs.readFileSync(process.env.MIG, 'utf8')); ok('migration is re-appliable', true)
  ok('CP test template seeded', (await c.query(`SELECT 1 FROM analysis_templates WHERE slug='sys_test_cp_3_12' AND visibility='public' AND user_id IS NULL`)).rowCount === 1)

  // Server (no JWT) writes automatic entries with the fit details.
  const auto = await c.query(`INSERT INTO cp_history(user_id, effective_from, source, cp_w, w_prime_j, confidence, r2, warnings, points)
    VALUES ($1,'2026-12-01','fit',293,6039,'low',0.9999,'{w_prime_low}','[{"d":180,"w":327}]') RETURNING id, warnings, set_by_coach`, [U.rider])
  ok('service writes an automatic entry', auto.rows[0].warnings[0] === 'w_prime_low' && !auto.rows[0].set_by_coach)
  ok('second automatic entry on the same day is rejected', await c.query(`INSERT INTO cp_history(user_id, effective_from, source, cp_w) VALUES ($1,'2026-12-01','test',300)`, [U.rider]).then(() => false, () => true))

  for (const who of ['rider', 'coach']) {
    ok(`${who} cannot insert an automatic entry`, !(await as(c, U[who], `INSERT INTO cp_history(user_id, effective_from, source, cp_w) VALUES ($1,'2026-12-02','fit',300)`, [U.rider])).ok)
    const upd = await as(c, U[who], `UPDATE cp_history SET cp_w = 400 WHERE id = $1`, [auto.rows[0].id])
    ok(`${who} cannot change an automatic entry`, upd.ok && upd.rowCount === 0)
    const del = await as(c, U[who], `DELETE FROM cp_history WHERE id = $1`, [auto.rows[0].id])
    ok(`${who} cannot delete an automatic entry`, del.ok && del.rowCount === 0)
    const sel = await as(c, U[who], `SELECT id FROM cp_history WHERE user_id = $1`, [U.rider])
    ok(`${who} reads the history`, sel.ok && sel.rowCount === 1)
  }

  const own = await as(c, U.rider, `INSERT INTO cp_history(user_id, effective_from, source, cp_w, w_prime_j, confidence, points) VALUES ($1,'2026-12-03','manual',305,15000,'high','[1]') RETURNING id, set_by_coach, confidence, points`, [U.rider])
  ok('rider writes a manual entry; fit columns are server-only', own.ok && !own.rows[0].set_by_coach && own.rows[0].confidence === null && own.rows[0].points === null)
  const co = await as(c, U.coach, `INSERT INTO cp_history(user_id, effective_from, source, cp_w, w_prime_j) VALUES ($1,'2026-12-04','manual',310,16000) RETURNING id, set_by_coach, changed_by`, [U.rider])
  ok('active coach writes a manual entry, stamped as coach', co.ok && co.rows[0].set_by_coach && co.rows[0].changed_by === U.coach)
  ok('coach edit is audited', (await c.query(`SELECT 1 FROM coach_edits WHERE rider_id=$1 AND table_name='cp_history'`, [U.rider])).rowCount >= 1)
  const flip = await as(c, U.coach, `UPDATE cp_history SET source = 'fit' WHERE id = $1`, [co.rows[0].id])
  ok('a manual entry cannot be turned into an automatic one', !flip.ok)
  ok('implausible manual W′ is rejected', !(await as(c, U.rider, `INSERT INTO cp_history(user_id, effective_from, source, cp_w, w_prime_j) VALUES ($1,'2026-12-05','manual',300,50)`, [U.rider])).ok)
  for (const n of ['stranger', 'pending', 'ended']) {
    ok(`${n} cannot write`, !(await as(c, U[n], `INSERT INTO cp_history(user_id, effective_from, source, cp_w) VALUES ($1,'2026-12-06','manual',300)`, [U.rider])).ok)
    const sel = await as(c, U[n], `SELECT id FROM cp_history WHERE user_id = $1`, [U.rider])
    ok(`${n} cannot read`, sel.ok && sel.rowCount === 0)
  }
  ok('anon cannot read', !(await as(c, null, `SELECT id FROM cp_history`)).ok || (await as(c, null, `SELECT id FROM cp_history`)).rowCount === 0)
  const move = await as(c, U.rider, `UPDATE cp_history SET user_id = $2 WHERE id = $1`, [own.rows[0].id, U.stranger])
  ok('an entry cannot be moved to another rider', !move.ok)
  const del = await as(c, U.coach, `DELETE FROM cp_history WHERE id = $1`, [own.rows[0].id])
  ok('coach deletes a manual entry', del.ok && del.rowCount === 1)
}
