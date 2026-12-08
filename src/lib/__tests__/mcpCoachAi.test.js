import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { TOOLS, callTool, listTools, toolErrorMessage } from '../mcp/tools.js'
import { INSTRUCTIONS } from '../mcp/protocol.js'

// AI assistant for coaches, step 1: the coach_ai flag, the athlete's opt-out and athlete_id on the evaluation tools.

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const ATHLETE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ID = '11111111-2222-4333-8444-555555555555'
const parse = (r) => JSON.parse(r.content[0].text)

function fakeData(over = {}) {
  const calls = []
  const data = new Proxy({}, {
    get: (_, k) => async (...args) => {
      calls.push([k, ...args])
      return over[k] ? over[k](...args) : {}
    },
  })
  return { data, calls }
}

const EVAL_TOOLS = ['get_athlete', 'list_activities', 'get_activity', 'list_templates', 'run_template', 'get_fitness']

test('every evaluation tool accepts athlete_id and validates it', async () => {
  for (const name of EVAL_TOOLS) {
    assert.ok(TOOLS[name].inputSchema.properties.athlete_id, name)
    assert.match(TOOLS[name].inputSchema.properties.athlete_id.description, /Coaches only/, name)
  }
  const { data } = fakeData()
  const r = await callTool('get_fitness', { athlete_id: 'bob' }, { scopes: ALL, data })
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /UUID/)
})

test('athlete_id reaches the data layer as riderId; omitted it is null (own account)', async () => {
  const { data, calls } = fakeData({ listActivities: async () => [], listTemplates: async () => [] })
  const ctx = { scopes: ALL, data }
  await callTool('list_activities', { from: '2026-11-01', to: '2026-11-30', athlete_id: ATHLETE.toUpperCase() }, ctx)
  assert.deepEqual(calls.at(-1), ['listActivities', { riderId: ATHLETE, from: '2026-11-01', to: '2026-11-30', limit: 50 }])
  await callTool('get_activity', { id: ID, athlete_id: ATHLETE }, ctx)
  assert.deepEqual(calls.at(-1), ['getActivity', ID, { riderId: ATHLETE, splitMinutes: 5 }])
  await callTool('get_fitness', { days: 30, athlete_id: ATHLETE }, ctx)
  assert.deepEqual(calls.at(-1), ['getFitness', { riderId: ATHLETE, days: 30 }])
  await callTool('list_templates', { athlete_id: ATHLETE }, ctx)
  assert.deepEqual(calls.at(-1), ['listTemplates', { riderId: ATHLETE, query: null }])
  await callTool('run_template', { activity_id: ID, template_id: ID, athlete_id: ATHLETE }, ctx)
  assert.deepEqual(calls.at(-1), ['runTemplate', { riderId: ATHLETE, activityId: ID, templateId: ID }])
  await callTool('get_fitness', {}, ctx)
  assert.deepEqual(calls.at(-1), ['getFitness', { riderId: null, days: 42 }])
})

test('get_athlete: own profile lists coached athletes and the flag; an athlete profile does not', async () => {
  const caps = { coach_ai: true, athletes: [{ id: ATHLETE, name: 'Ann', ai_access: true }] }
  const { data, calls } = fakeData({ getAthlete: async ({ riderId }) => (riderId ? { athlete_id: riderId, name: 'Ann', ftp_w: 250 } : { ftp_w: 300 }) })
  const own = parse(await callTool('get_athlete', {}, { scopes: ALL, data, caps }))
  assert.equal(own.ftp_w, 300)
  assert.equal(own.ai_coach_tools, true)
  assert.deepEqual(own.coached_athletes, caps.athletes)
  assert.deepEqual(calls.at(-1), ['getAthlete', { riderId: null }])
  const athlete = parse(await callTool('get_athlete', { athlete_id: ATHLETE }, { scopes: ALL, data, caps }))
  assert.equal(athlete.athlete_id, ATHLETE)
  assert.equal(athlete.coached_athletes, undefined)
})

test('flag and opt-out errors from the database reach the coach as plain messages', async () => {
  assert.equal(toolErrorMessage(new Error('This athlete turned off AI access for their coach')), 'This athlete turned off AI access for their coach')
  assert.equal(toolErrorMessage(new Error('AI coach tools are not enabled for your account')), 'AI coach tools are not enabled for your account')
  const { data } = fakeData({ getFitness: async () => { throw new Error('This athlete turned off AI access for their coach') } })
  const r = await callTool('get_fitness', { athlete_id: ATHLETE }, { scopes: ALL, data })
  assert.equal(r.isError, true)
  assert.equal(r.content[0].text, 'This athlete turned off AI access for their coach')
})

test('the evaluation tools stay listed for athletes and the server instructions mention coach evaluation', () => {
  const names = listTools(ALL, { athletes: [], coach_ai: false }).map((t) => t.name)
  for (const n of EVAL_TOOLS) assert.ok(names.includes(n), n)
  assert.match(INSTRUCTIONS, /ai_coach_tools/)
})

// ---- Migration ----------------------------------------------------------------------------------

const sql = readFileSync(new URL('../../../supabase/migrations/20270199000000_coach_ai.sql', import.meta.url), 'utf8')

test('coach_ai migration: connector wrappers are service-role only and derive the user from the token', () => {
  const fns = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(mcp_\w+)\(/g)].map((m) => m[1])
  assert.deepEqual(fns.sort(), ['mcp_capabilities', 'mcp_coach_save_template_run', 'mcp_coach_template_run_inputs', 'mcp_resolve_coach_ai_rider', 'mcp_resolve_rider'])
  for (const f of fns) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`), f)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO service_role;`), f)
    const body = sql.slice(sql.indexOf(`FUNCTION public.${f}(`))
    const fnBody = body.slice(0, body.indexOf('$$;'))
    assert.match(fnBody, /SECURITY DEFINER/, f)
    assert.match(fnBody, /mcp_(token_user|resolve_rider)\(p_token_hash/, f)
  }
  for (const m of sql.matchAll(/GRANT EXECUTE ON FUNCTION public\.(mcp_\w+)\([^)]*\) TO (\w+);/g)) assert.equal(m[2], 'service_role', m[1])
})

test('coach_ai migration: flag is default off and admin-only; opt-out defaults on and is enforced for coaches', () => {
  assert.match(sql, /INSERT INTO public\.coach_ai_settings \(id, global_enabled\) VALUES \(TRUE, FALSE\) ON CONFLICT \(id\) DO NOTHING;/)
  assert.match(sql, /REVOKE ALL ON public\.coach_ai_settings, public\.coach_ai_allowlist FROM PUBLIC, anon, authenticated;/)
  for (const f of ['admin_coach_ai_status', 'admin_set_coach_ai_global', 'admin_coach_ai_allow']) {
    const body = sql.slice(sql.indexOf(`FUNCTION public.${f}(`))
    assert.match(body.slice(0, body.indexOf('$$;')), /IF NOT public\.is_admin\(\) THEN/, f)
  }
  assert.match(sql, /ADD COLUMN IF NOT EXISTS coach_ai_access BOOLEAN NOT NULL DEFAULT TRUE;/)
  const resolve = sql.slice(sql.indexOf('FUNCTION public.mcp_resolve_rider('))
  assert.match(resolve.slice(0, resolve.indexOf('$$;')), /coach_ai_access[\s\S]*turned off AI access/)
  const coachAi = sql.slice(sql.indexOf('FUNCTION public.mcp_resolve_coach_ai_rider('))
  assert.match(coachAi.slice(0, coachAi.indexOf('$$;')), /coach_ai_enabled\(auth\.uid\(\)\)/)
})

// ---- Step 2: writes by id honour the athlete's AI-access switch --------------------------------------

test('every by-id write checks the athlete\'s AI access before the wrapper runs', async () => {
  const { createMcpData } = await import('../server/mcpData.js')
  const calls = []
  let blocked = false
  const service = {
    rpc: async (name, args) => {
      calls.push([name, args])
      if (name === 'mcp_assert_ai_access' && blocked) return { data: null, error: { message: 'This athlete turned off AI access for their coach' } }
      return { data: { ok: true }, error: null }
    },
  }
  const data = createMcpData({ service, tokenHash: 'h', userId: ID })
  const cases = [
    ['updatePlanned', 'planned', 'mcp_planned_update', [ID, { title: 'x' }]],
    ['setStructure', 'planned', 'mcp_planned_set_structure', [ID, { dsl: null, manifest: null }]],
    ['deletePlanned', 'planned', 'mcp_planned_delete', [ID]],
    ['setPlannedGym', 'planned', 'mcp_planned_set_gym', [ID, []]],
    ['updateRace', 'race', 'mcp_race_update', [ID, {}]],
    ['deleteRace', 'race', 'mcp_race_delete', [ID]],
    ['updateNote', 'note', 'mcp_note_update', [ID, {}]],
    ['deleteNote', 'note', 'mcp_note_delete', [ID]],
  ]
  for (const [method, kind, wrapper, args] of cases) {
    calls.length = 0
    await data[method](...args)
    assert.deepEqual(calls.map((c) => c[0]), ['mcp_assert_ai_access', wrapper], method)
    assert.deepEqual(calls[0][1], { p_token_hash: 'h', p_scope: 'plans:write', p_kind: kind, p_id: ID }, method)
  }
  blocked = true
  for (const [method, , , args] of cases) {
    calls.length = 0
    await assert.rejects(data[method](...args), /turned off AI access/, method)
    assert.equal(calls.length, 1, method)
  }
  calls.length = 0
  await assert.rejects(data.saveGymSession(ID, []), /turned off AI access/)
  assert.deepEqual(calls.map((c) => c[0]), ['mcp_assert_ai_access'])
  assert.equal(calls[0][1].p_kind, 'activity')
})

test('by-id guard migration: service-role only, derives the user from the token, silent for non-coached rows', () => {
  const guard = readFileSync(new URL('../../../supabase/migrations/20270200000000_coach_ai_by_id.sql', import.meta.url), 'utf8')
  assert.match(guard, /REVOKE ALL ON FUNCTION public\.mcp_assert_ai_access\(TEXT, TEXT, TEXT, UUID\) FROM PUBLIC, anon, authenticated;/)
  assert.match(guard, /GRANT EXECUTE ON FUNCTION public\.mcp_assert_ai_access\(TEXT, TEXT, TEXT, UUID\) TO service_role;/)
  assert.ok(!/TO (authenticated|anon)\b/.test(guard))
  assert.match(guard, /mcp_token_user\(p_token_hash, p_scope\)/)
  assert.match(guard, /v_rider = v_user OR NOT public\.is_coach_of\(v_rider\) THEN\s+RETURN;/)
})
