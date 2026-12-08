import { test } from 'node:test'
import assert from 'node:assert/strict'

import { complianceReport, rosterWarnings, weekStart, ROSTER_LIMITS } from '../mcp/coachRoster.js'
import { callTool, listTools } from '../mcp/tools.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const B = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const parse = (r) => JSON.parse(r.content[0].text)

const w = (id, date, load, status, activity = null) => ({ id, date, title: `W${id}`, discipline: 'ride', status, estimated_load: load, estimated_duration_s: 3600, completed_activity_id: activity })
const act = (id, date, load) => ({ id, date, title: `A${id}`, type: 'ride', training_load: load, moving_time_s: 3000 })

test('compliance: matches planned workouts to activities, counts only days up to today, weekly buckets', () => {
  const planned = [w('1', '2026-12-01', 100, 'completed', 'a1'), w('2', '2026-12-03', 80, 'missed'), w('3', '2026-12-08', 60, 'skipped'), w('4', '2026-12-10', 90, 'planned')]
  const acts = [act('a1', '2026-12-01', 90), act('a2', '2026-12-05', 40)]
  const r = complianceReport(planned, acts, { from: '2026-12-01', to: '2026-12-14', today: '2026-12-08' })
  assert.equal(r.workouts.length, 4)
  assert.deepEqual(r.workouts[0].activity, { id: 'a1', title: 'Aa1', training_load: 90, moving_time_s: 3000 })
  assert.equal(r.workouts[0].load_pct, 90)
  assert.deepEqual(r.unplanned_activities.map((a) => a.id), ['a2'])
  assert.deepEqual(r.totals, { planned_workouts: 3, completed: 1, skipped: 1, missed: 1, completion_pct: 33, planned_load: 240, done_load: 130, load_pct: 54 })
  assert.deepEqual(r.weekly.map((x) => x.week_start), ['2026-11-30', '2026-12-07'])
  assert.equal(weekStart('2026-12-06'), '2026-11-30')
  assert.equal(weekStart('2026-12-07'), '2026-12-07')
  assert.equal(complianceReport([], [], { from: '2026-12-01', to: '2026-12-02', today: '2026-12-02' }).totals.load_pct, null)
})

test('roster warnings use the fixed v1 limits', () => {
  const today = '2026-12-08'
  const none = rosterWarnings({ fitness: { empty: false, form: -10, ramp_per_week: 5 }, last7: { load_pct: 90 }, readiness: { date: today, status: 'normal' }, lastActivityDate: '2026-12-07', today })
  assert.deepEqual(none, [])
  const all = rosterWarnings({ fitness: { empty: false, form: -31, ramp_per_week: 8.5 }, last7: { load_pct: 69 }, readiness: { date: '2026-12-07', status: 'recovery' }, lastActivityDate: '2026-12-03', today })
  assert.deepEqual(all.map((x) => x.code), ['form_low', 'ramp_high', 'compliance_low', 'readiness_red', 'inactive'])
  // Boundaries: exactly at the limit is fine; an old red check and a missing activity history.
  const edge = rosterWarnings({ fitness: { empty: false, form: ROSTER_LIMITS.formBelow, ramp_per_week: ROSTER_LIMITS.rampAbovePerWeek }, last7: { load_pct: 70 }, readiness: { date: '2026-12-05', status: 'recovery' }, lastActivityDate: null, today })
  assert.deepEqual(edge.map((x) => x.code), ['inactive'])
  assert.match(edge[0].message, /14 days/)
})

function fakeData() {
  const calls = []
  const data = {
    listPlanned: async (a) => { calls.push(['listPlanned', a]); return [{ id: 'p1', rider_id: a.riderId, workout_date: '2026-12-07', discipline: 'ride', title: 'Z2', status: 'planned', activity_id: 'x1' }] },
    listActivities: async (a) => { calls.push(['listActivities', a]); return [act('x1', '2026-12-07', 50)] },
    getFitness: async (a) => { calls.push(['getFitness', a]); return { empty: false, fitness: 60, fatigue: 95, form: -35, ramp_per_week: 3, form_status: 'High risk' } },
    listMorningChecks: async () => [],
    listRaces: async () => [{ race_date: '2027-03-01', name: 'Nationals', priority: 'A' }, { race_date: '2027-01-10', name: 'Club', priority: 'C' }],
    loadContext: async () => null,
  }
  return { data, calls }
}

test('get_roster is listed only for coaches with the flag and skips athletes who opted out', async () => {
  const caps = { coach_ai: true, athletes: [{ id: A, name: 'Ann', ai_access: true }, { id: B, name: 'Bob', ai_access: false }] }
  assert.ok(listTools(ALL, caps).some((t) => t.name === 'get_roster'))
  assert.ok(!listTools(ALL, { ...caps, coach_ai: false }).some((t) => t.name === 'get_roster'))
  assert.ok(!listTools(ALL, { coach_ai: true, athletes: [] }).some((t) => t.name === 'get_roster'))
  const { data, calls } = fakeData()
  const r = parse(await callTool('get_roster', {}, { scopes: ALL, data, caps, now: new Date('2026-12-08T10:00:00Z') }))
  assert.equal(r.today, '2026-12-08')
  assert.equal(r.athletes.length, 2)
  const ann = r.athletes[0]
  assert.equal(ann.form, -35)
  assert.deepEqual(ann.next_a_race, { date: '2027-03-01', name: 'Nationals', days_to_go: 83 })
  assert.equal(ann.last_activity_date, '2026-12-07')
  assert.ok(ann.warnings.some((x) => x.code === 'form_low'))
  assert.equal(r.athletes[1].ai_access, false)
  assert.equal(r.athletes[1].form, undefined)
  assert.equal(r.athletes_with_warnings, 1)
  assert.ok(calls.every((c) => c[1].riderId === A))
  const denied = await callTool('get_roster', {}, { scopes: ALL, data, caps: { coach_ai: false, athletes: caps.athletes } })
  assert.equal(denied.isError, true)
})

test('get_roster reports a per-athlete failure without failing the whole list', async () => {
  const { data } = fakeData()
  data.getFitness = async () => { throw new Error('This athlete turned off AI access for their coach') }
  const r = parse(await callTool('get_roster', {}, { scopes: ALL, data, caps: { coach_ai: true, athletes: [{ id: A, name: 'Ann', ai_access: true }] } }))
  assert.equal(r.athletes[0].error, 'This athlete turned off AI access for their coach')
})

test('get_compliance validates the range and passes athlete_id through', async () => {
  const { data, calls } = fakeData()
  const ctx = { scopes: ALL, data, now: new Date('2026-12-08T10:00:00Z') }
  assert.equal((await callTool('get_compliance', { from: '2026-01-01', to: '2026-12-01' }, ctx)).isError, true)
  const r = parse(await callTool('get_compliance', { from: '2026-12-01', to: '2026-12-07', athlete_id: A }, ctx))
  assert.equal(r.totals.planned_workouts, 1)
  assert.equal(r.workouts[0].activity.id, 'x1')
  assert.deepEqual(calls.find((c) => c[0] === 'listActivities')[1], { riderId: A, from: '2026-12-01', to: '2026-12-07', limit: 100 })
})
