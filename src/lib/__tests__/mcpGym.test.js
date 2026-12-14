import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { callTool, listTools, plannedView } from '../mcp/tools.js'
import { gymSessionArg, plannedGymArg, gymDetailView, gymSummaryLines, plannedGymView, setsLine } from '../mcp/gym.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const ID = '11111111-2222-4333-8444-555555555555'
const parse = (r) => JSON.parse(r.content[0].text)

function fakeData(over = {}) {
  const calls = []
  const data = new Proxy({}, {
    get: (_, k) => async (...args) => {
      if (k === 'loadContext') return null
      calls.push([k, ...args])
      if (over[k]) return over[k](...args)
      return { id: ID, rider_id: ID, workout_date: '2026-12-05', discipline: 'gym', title: 'Strength', description: '', status: 'planned' }
    },
  })
  return { data, calls }
}

// A detail as fetchGymDetail returns it: an imported squat block with a rest set, an edited bench block.
const DETAIL = {
  exercises: [
    {
      name: 'Back squat', category: 'squat', notes: null,
      sets: [
        { set_type: 'active', kind: 'warmup', reps: 5, weight_kg: 60, load_mode: 'weighted', metrics: {} },
        { set_type: 'rest', duration_s: 90 },
        { set_type: 'active', kind: 'working', reps: 5, weight_kg: 100, load_mode: 'weighted', rpe: 8, metrics: { mean_velocity_ms: 0.45 } },
        { set_type: 'active', kind: 'working', reps: 5, weight_kg: 100, load_mode: 'weighted', rpe: 8, metrics: {} },
        { set_type: 'active', kind: 'working', reps: 3, weight_kg: 110, load_mode: 'weighted', metrics: {} },
      ],
    },
    { name: 'Pull-up', sets: [{ set_type: 'active', reps: 8, weight_kg: null, load_mode: 'bodyweight', rest_s: 120 }, { set_type: 'active', reps: 8, load_mode: 'bodyweight' }] },
  ],
}

test('gym detail view: every set with reps and weight, rest folded in, summary, e1RM and totals', () => {
  const v = gymDetailView(DETAIL, { edited: { edited_at: '2026-12-01T10:00:00Z', edited_by_coach: false } })
  const squat = v.exercises[0]
  assert.equal(squat.name, 'Back squat')
  assert.equal(squat.sets.length, 4)
  assert.deepEqual(squat.sets[0], { kind: 'warmup', reps: 5, weight_kg: 60, rest_s: 90 })
  assert.deepEqual(squat.sets[1], { reps: 5, weight_kg: 100, rpe: 8, metrics: { mean_velocity_ms: 0.45 } })
  assert.equal(squat.summary, 'warm-up 1x5 @ 60 kg, 2x5 @ 100 kg RPE 8, 1x3 @ 110 kg')
  assert.equal(squat.estimated_1rm_kg, 121) // 110 * (1 + 3/30), beats 100 x 5 = 116.7
  assert.equal(v.exercises[1].summary, '2x8 @ BW')
  assert.deepEqual(v.totals, { exercises: 2, sets: 6, reps: 34, volume_kg: 1630, note: 'No body weight known: bodyweight sets count their added weight only.' })
  assert.equal(v.exercises[1].bodyweight_pct, 100)
  // With the rider's body weight the pull-ups count: 16 reps x 80 kg = 1280 kg more, and an e1RM on 80 kg.
  const w = gymDetailView({ ...DETAIL, bodyKg: 80 })
  assert.deepEqual(w.totals, { exercises: 2, sets: 6, reps: 34, volume_kg: 2910, body_weight_kg: 80 })
  assert.equal(w.exercises[1].estimated_1rm_kg, 101.3)
  assert.deepEqual(v.edited_by_hand, { at: '2026-12-01T10:00:00Z', by_coach: false })
  assert.equal(gymDetailView(null), null)
  assert.equal(gymDetailView({ exercises: [] }), null)
  assert.deepEqual(gymSummaryLines(DETAIL)[1], { name: 'Pull-up', sets: '2x8 @ BW' })
})

test('set lines group equal consecutive sets and show ranges, time and assistance', () => {
  assert.equal(setsLine([{ reps: 8, reps_max: 10, weight_kg: 40 }, { reps: 8, reps_max: 10, weight_kg: 40 }]), '2x8-10 @ 40 kg')
  assert.equal(setsLine([{ duration_s: 60 }, { side: 'left', reps: 10, weight_kg: 12.5 }]), '1x60s, left 1x10 @ 12.5 kg')
  assert.equal(setsLine([{ reps: 5, load_mode: 'assisted', weight_kg: 20 }, { reps: 5, load_mode: 'bodyweight', weight_kg: 10, rir: 2 }]), '1x5 @ assisted 20 kg, 1x5 @ BW + 10 kg RIR 2')
})

test('completed session input: list or count of sets, exercise-level defaults, editor validation', () => {
  const ex = gymSessionArg([
    { name: ' Back squat ', sets: 3, reps: 5, weight_kg: 100, rest_s: 180 },
    { name: 'Plank', sets: [{ duration_s: 60 }, { duration_s: 45, notes: 'shaky' }], load_mode: 'bodyweight' },
  ])
  assert.equal(ex.length, 2)
  assert.equal(ex[0].name, 'Back squat')
  assert.equal(ex[0].sets.length, 3)
  assert.deepEqual([ex[0].sets[2].reps, ex[0].sets[2].weight_kg, ex[0].sets[2].rest_s, ex[0].sets[2].kind, ex[0].sets[2].load_mode], [5, 100, 180, 'working', 'weighted'])
  assert.equal(ex[1].sets[1].duration_s, 45)
  assert.equal(ex[1].sets[1].load_mode, 'bodyweight')
  assert.equal(ex[1].sets[1].notes, 'shaky')
  assert.ok(!('catalogue_id' in ex[0]))
  assert.ok(!('bodyweight_pct' in ex[0]))
  assert.equal(gymSessionArg([{ name: 'Push-up', sets: 2, reps: 10, load_mode: 'bodyweight', bodyweight_pct: 64 }])[0].bodyweight_pct, 64)
  assert.throws(() => gymSessionArg([{ name: 'Push-up', sets: 1, bodyweight_pct: 2 }]), /share/)
  assert.throws(() => plannedGymArg([{ name: 'Push-up', sets: 1, bodyweight_pct: 64 }]), /unknown field bodyweight_pct/)
  for (const [bad, msg] of [
    [[], /at least one/], ['x', /must be a list/], [[{ sets: 3 }], /needs a name/], [[{ name: 'A', sets: 0 }], /count between/],
    [[{ name: 'A', sets: 2, reps: 2.5 }], /whole number/], [[{ name: 'A', sets: 1, rpe: 11 }], /RPE/], [[{ name: 'A', sets: 1, tempo: 'slow' }], /tempo/],
    [[{ name: 'A', sets: [{ reps: '5' }] }], /must be a number/], [[{ name: 'A', sets: [{ foo: 1 }] }], /unknown field foo/], [[{ name: 'A', reps_max: 8 }], /unknown field reps_max/],
  ]) assert.throws(() => gymSessionArg(bad), msg, JSON.stringify(bad))
})

test('planned gym input: rep ranges, compact storage, [] / null clear', () => {
  const ex = plannedGymArg([{ name: 'RDL', sets: 3, reps: 8, reps_max: 10, weight_kg: 80, rir: 2, notes: 'slow eccentric' }, { name: 'Copenhagen plank' }])
  assert.deepEqual(ex[0], { name: 'RDL', notes: 'slow eccentric', sets: Array(3).fill({ reps: 8, reps_max: 10, weight_kg: 80, rir: 2 }) })
  assert.deepEqual(ex[1], { name: 'Copenhagen plank', sets: [] })
  assert.equal(plannedGymArg([]), null)
  assert.equal(plannedGymArg(null), null)
  assert.throws(() => plannedGymArg([{ name: 'A', sets: 1, reps: 10, reps_max: 8 }]), /reps_max/)
  assert.throws(() => plannedGymArg([{ name: 'A', sets: 1, reps_max: 8 }]), /reps_max needs reps/)
  assert.throws(() => plannedGymArg(Array.from({ length: 51 }, (_, i) => ({ name: `E${i}` }))), /At most 50/)
  assert.deepEqual(plannedGymView(ex)[0].summary, '3x8-10 @ 80 kg RIR 2')
  assert.equal(plannedGymView(null), null)
})

test('planned workouts return their exercises', () => {
  const v = plannedView({ id: ID, rider_id: ID, workout_date: '2026-12-05', discipline: 'gym', title: 'S', status: 'planned', gym_exercises: [{ name: 'Squat', sets: [{ reps: 5, weight_kg: 100 }] }] }, new Date('2026-12-04T00:00:00Z'))
  assert.deepEqual(v.exercises, [{ name: 'Squat', summary: '1x5 @ 100 kg', sets: [{ reps: 5, weight_kg: 100 }] }])
  assert.equal(plannedView({ id: ID, rider_id: ID, workout_date: '2026-12-05', discipline: 'ride', title: 'R', status: 'planned' }).exercises, null)
})

test('create_planned_workout stores gym exercises after creating; rides refuse them', async () => {
  const { data, calls } = fakeData({ setPlannedGym: (id, ex) => ({ id, rider_id: ID, workout_date: '2026-12-05', discipline: 'gym', title: 'Strength', status: 'planned', gym_exercises: ex }) })
  const r = await callTool('create_planned_workout', { date: '2026-12-05', discipline: 'gym', title: 'Strength', exercises: [{ name: 'Squat', sets: 3, reps: 5, weight_kg: 100 }] }, { scopes: ALL, data })
  assert.ok(!r.isError, r.content[0].text)
  assert.deepEqual(calls.map((c) => c[0]), ['createPlanned', 'setPlannedGym'])
  assert.equal(calls[1][2][0].sets.length, 3)
  assert.equal(parse(r).workout.exercises[0].summary, '3x5 @ 100 kg')

  const ride = fakeData()
  const bad = await callTool('create_planned_workout', { date: '2026-12-05', discipline: 'ride', title: 'R', exercises: [{ name: 'Squat' }] }, { scopes: ALL, data: ride.data })
  assert.equal(bad.isError, true)
  assert.match(bad.content[0].text, /only for gym/)
  assert.equal(ride.calls.length, 0)

  const invalid = await callTool('create_planned_workout', { date: '2026-12-05', discipline: 'gym', title: 'S', exercises: [{ name: 'Squat', sets: 1, rpe: 12 }] }, { scopes: ALL, data: ride.data })
  assert.match(invalid.content[0].text, /^exercises: Squat, set 1: RPE/)
})

test('update_planned_workout sets or clears exercises; exercises alone is an update', async () => {
  const { data, calls } = fakeData()
  assert.ok(!(await callTool('update_planned_workout', { id: ID, discipline: 'gym', exercises: [{ name: 'Bench', sets: [{ reps: 5, weight_kg: 70 }] }] }, { scopes: ALL, data })).isError)
  assert.deepEqual(calls.map((c) => c[0]), ['updatePlanned', 'setPlannedGym'])
  const clear = fakeData()
  assert.ok(!(await callTool('update_planned_workout', { id: ID, exercises: [] }, { scopes: ALL, data: clear.data })).isError)
  assert.deepEqual(clear.calls, [['setPlannedGym', ID, null]])
})

test('update_gym_session saves through the data layer and returns the stored detail', async () => {
  const { data, calls } = fakeData({ saveGymSession: () => ({ exercises: 1, sets: 3 }), gymSessionAfterSave: () => gymDetailView(DETAIL) })
  const r = await callTool('update_gym_session', { activity_id: ID, exercises: [{ name: 'Back squat', sets: 3, reps: 5, weight_kg: 100 }] }, { scopes: ALL, data })
  assert.ok(!r.isError, r.content[0].text)
  assert.equal(calls[0][0], 'saveGymSession')
  assert.equal(calls[0][1], ID)
  assert.equal(calls[0][2][0].sets.length, 3)
  const out = parse(r)
  assert.deepEqual(out.saved, { exercises: 1, sets: 3 })
  assert.equal(out.gym.exercises[0].name, 'Back squat')
  // Needs plans:write; a missing activity maps to a known message.
  assert.equal((await callTool('update_gym_session', { activity_id: ID, exercises: [{ name: 'A' }] }, { scopes: ['activities:read'], data })).isError, true)
  const missing = fakeData({ saveGymSession: () => { throw new Error('Activity not found') } })
  assert.equal((await callTool('update_gym_session', { activity_id: ID, exercises: [{ name: 'A' }] }, { scopes: ALL, data: missing.data })).content[0].text, 'Activity not found')
  const notGym = fakeData({ saveGymSession: () => { throw new Error('Only gym sessions have exercises and sets') } })
  assert.match((await callTool('update_gym_session', { activity_id: ID, exercises: [{ name: 'A' }] }, { scopes: ALL, data: notGym.data })).content[0].text, /Only gym sessions/)
})

test('the gym tool is listed for plans:write and is marked destructive', () => {
  const t = listTools(ALL).find((x) => x.name === 'update_gym_session')
  assert.ok(t)
  assert.equal(t.annotations.destructiveHint, true)
  assert.ok(!listTools(['activities:read']).some((x) => x.name === 'update_gym_session'))
  const create = listTools(ALL).find((x) => x.name === 'create_planned_workout')
  assert.ok(create.inputSchema.properties.exercises.items.properties.sets)
})

test('gym migration: wrappers are SECURITY DEFINER, token-derived and service-role only; column bounded', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270196000000_mcp_gym.sql', import.meta.url), 'utf8')
  const fns = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(mcp_\w+)\(/g)].map((m) => m[1])
  assert.deepEqual(fns, ['mcp_planned_set_gym', 'mcp_gym_session_save'])
  for (const f of fns) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`), f)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO service_role;`), f)
    const body = sql.slice(sql.indexOf(`FUNCTION public.${f}(`))
    assert.match(body.slice(0, body.indexOf('$$;')), /mcp_token_user\(p_token_hash, 'plans:write'\)/, f)
  }
  assert.match(sql, /ADD COLUMN IF NOT EXISTS gym_exercises JSONB/)
  assert.match(sql, /pg_column_size\(gym_exercises\) <= 32000/)
  assert.match(sql, /w\.source_template_name, w\.gym_exercises\)/)
  // No client column grant: the app's direct update keeps its old column list.
  assert.ok(!/GRANT UPDATE/.test(sql))
})
