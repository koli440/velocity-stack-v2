import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { callTool, listTools, TOOLS, coachNoteView } from '../mcp/tools.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const N = '11111111-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CAPS = { coach_ai: true, coach_notes: true, athletes: [{ id: A, name: 'Ann', ai_access: true }] }
const NAMES = ['list_coach_notes', 'create_coach_note', 'update_coach_note']
const parse = (r) => JSON.parse(r.content[0].text)
const row = (o = {}) => ({ id: N, rider_id: A, note_date: '2026-12-01', title: 'Goals', body: 'Peak for nationals', tags: ['goal'], pinned: true, shared_with_rider: false, via: null, updated_at: 'x', ...o })

test('coach note tools: listed only for coaches with coach_ai, coach notes and an athlete', () => {
  for (const name of NAMES) {
    assert.ok(listTools(ALL, CAPS).some((t) => t.name === name), name)
    assert.ok(!listTools(ALL, { ...CAPS, coach_ai: false }).some((t) => t.name === name), name)
    assert.ok(!listTools(ALL, { ...CAPS, coach_notes: false }).some((t) => t.name === name), name)
    assert.ok(!listTools(ALL, { ...CAPS, athletes: [] }).some((t) => t.name === name), name)
  }
  assert.equal(TOOLS.list_coach_notes.annotations.readOnlyHint, true)
  assert.equal(TOOLS.create_coach_note.annotations.destructiveHint, true)
  assert.equal(TOOLS.update_coach_note.write, true)
  // No sharing argument anywhere: Claude cannot share a note with the athlete.
  for (const name of NAMES) assert.ok(!Object.keys(TOOLS[name].inputSchema.properties).some((k) => /shar/.test(k)), name)
})

test('list_coach_notes: needs athlete_id, filters by tag and text, view hides nothing the coach needs', async () => {
  const calls = []
  const data = { listCoachNotes: async (a) => { calls.push(a); return [row(), row({ id: 'b', tags: ['injury'], title: 'Knee', body: 'Left knee pain', via: 'claude', pinned: false })] } }
  const ctx = { scopes: ALL, data, caps: CAPS }
  const all = parse(await callTool('list_coach_notes', { athlete_id: A }, ctx))
  assert.deepEqual(calls, [{ riderId: A }])
  assert.equal(all.notes.length, 2)
  assert.deepEqual(all.notes[0], { id: N, athlete_id: A, date: '2026-12-01', title: 'Goals', text: 'Peak for nationals', tags: ['goal'], pinned: true, shared_with_athlete: false, written_via_claude: false, updated_at: 'x' })
  assert.equal(all.notes[1].written_via_claude, true)
  assert.deepEqual(parse(await callTool('list_coach_notes', { athlete_id: A, tag: 'injury' }, ctx)).notes.map((n) => n.title), ['Knee'])
  assert.deepEqual(parse(await callTool('list_coach_notes', { athlete_id: A, query: 'NATIONALS' }, ctx)).notes.map((n) => n.title), ['Goals'])
  assert.equal((await callTool('list_coach_notes', {}, ctx)).isError, true)
  assert.equal((await callTool('list_coach_notes', { athlete_id: A, tag: 'x' }, ctx)).isError, true)
  const optedOut = await callTool('list_coach_notes', { athlete_id: A }, { ...ctx, data: { listCoachNotes: async () => { throw new Error('This athlete turned off AI access for their coach') } } })
  assert.equal(optedOut.content[0].text, 'This athlete turned off AI access for their coach')
})

test('create / update: validated, partial updates, audited, shared notes refused by the database', async () => {
  const calls = []
  const audits = []
  const data = { saveCoachNote: async (a) => { calls.push(a); return row({ via: 'claude' }) } }
  const ctx = { scopes: ALL, data, caps: CAPS, onWrite: async (n) => audits.push(n) }
  const made = parse(await callTool('create_coach_note', { athlete_id: A, text: '  Peak for nationals ', tags: ['Goal'], pinned: true }, ctx))
  assert.equal(made.note.written_via_claude, true)
  assert.deepEqual(calls[0], { riderId: A, id: null, fields: { body: 'Peak for nationals', tags: ['goal'], pinned: true } })
  await callTool('update_coach_note', { id: N, title: 'Season goals' }, ctx)
  assert.deepEqual(calls[1], { riderId: null, id: N, fields: { title: 'Season goals' } })
  assert.deepEqual(audits, ['create_coach_note', 'update_coach_note'])
  for (const bad of [
    ['create_coach_note', { athlete_id: A, text: '   ' }],
    ['create_coach_note', { athlete_id: A, text: 'x'.repeat(4001) }],
    ['create_coach_note', { athlete_id: A, text: 'ok', tags: ['secret'] }],
    ['create_coach_note', { athlete_id: A, text: 'ok', shared_with_rider: true }],
    ['create_coach_note', { text: 'ok' }],
    ['update_coach_note', { id: N }],
    ['update_coach_note', { id: N, text: '' }],
    ['update_coach_note', { id: N, title: 'x'.repeat(81) }],
  ]) assert.equal((await callTool(bad[0], bad[1], ctx)).isError, true, JSON.stringify(bad))
  assert.equal(calls.length, 2)
  const shared = await callTool('update_coach_note', { id: N, text: 'x' }, { ...ctx, data: { saveCoachNote: async () => { throw new Error('Notes shared with the athlete can only be edited in the app') } } })
  assert.equal(shared.content[0].text, 'Notes shared with the athlete can only be edited in the app')
  assert.equal(coachNoteView(null), null)
})

const sql = readFileSync(new URL('../../../supabase/migrations/20270202000000_coach_ai_private_notes.sql', import.meta.url), 'utf8')

test('private notes migration: service-role only, resolves through the coach AI guard, never shares', () => {
  for (const sig of ['mcp_coach_notes_list(TEXT, UUID)', 'mcp_coach_note_save(TEXT, UUID, UUID, JSONB)', 'mcp_capabilities(TEXT)']) {
    const esc = sig.replace(/[()]/g, '\\$&')
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${esc} FROM PUBLIC, anon, authenticated;`), sig)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${esc} TO service_role;`), sig)
  }
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.mcp_coach_note_json\(UUID\) FROM PUBLIC, anon, authenticated;/)
  // the app RPC keeps its own grant (coach UI), nothing else is granted to clients
  assert.deepEqual([...sql.matchAll(/GRANT EXECUTE ON FUNCTION ([^ ]+) TO (authenticated|anon)/g)].map((m) => m[1]), ['public.coach_notes_list(UUID)'])
  const save = sql.slice(sql.indexOf('FUNCTION public.mcp_coach_note_save('))
  const body = save.slice(0, save.indexOf('$$;'))
  assert.equal((body.match(/'shared_with_rider', FALSE/g) || []).length, 2)
  assert.ok(!/'shared_with_rider', (TRUE|f|v_old\.shared)/.test(body))
  assert.match(body, /coach_id = v_user/)
  assert.match(body, /IF v_old\.shared_with_rider THEN\s+RAISE EXCEPTION 'Notes shared with the athlete can only be edited in the app'/)
  assert.equal((body.match(/mcp_resolve_coach_ai_rider\(p_token_hash, 'plans:write'/g) || []).length, 2)
  assert.match(sql, /mcp_resolve_coach_ai_rider\(p_token_hash, 'plans:read', p_rider\)/)
  assert.match(sql, /'coach_notes', public\.coach_module_enabled\(v_user\)/)
  assert.match(sql, /CREATE TRIGGER coach_notes_stamp_via BEFORE INSERT OR UPDATE ON public\.coach_notes/)
  assert.ok(readFileSync('src/app/coach/[riderId]/notes/page.js', 'utf8').includes("n.via === 'claude' && ' · via Claude'"))
})
