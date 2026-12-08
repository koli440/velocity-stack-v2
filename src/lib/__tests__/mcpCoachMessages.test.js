import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { callTool, listTools, TOOLS } from '../mcp/tools.js'
import { handleMessage } from '../mcp/protocol.js'
import { listPrompts, getPrompt, PROMPTS } from '../mcp/prompts.js'
import { describeCoachEdit } from '../coachContext.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const D = 'dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CAPS = { coach_ai: true, athletes: [{ id: A, name: 'Ann', ai_access: true }] }
const parse = (r) => JSON.parse(r.content[0].text)

test('message tools: listed only for coaches with the flag; draft is not destructive, send is', () => {
  for (const name of ['draft_athlete_message', 'send_athlete_message']) {
    assert.ok(listTools(ALL, CAPS).some((t) => t.name === name), name)
    assert.ok(!listTools(ALL, { ...CAPS, coach_ai: false }).some((t) => t.name === name), name)
    assert.ok(!listTools(ALL, { coach_ai: true, athletes: [] }).some((t) => t.name === name), name)
  }
  assert.equal(TOOLS.draft_athlete_message.annotations.destructiveHint, false)
  assert.equal(TOOLS.send_athlete_message.annotations.destructiveHint, true)
  assert.match(TOOLS.send_athlete_message.description, /confirmed/)
})

test('draft then send: the draft sends nothing, send needs the draft id', async () => {
  const calls = []
  const data = {
    draftMessage: async (a) => { calls.push(['draftMessage', a]); return { draft_id: D, athlete_id: A, body: a.body } },
    sendMessage: async (id) => { calls.push(['sendMessage', id]); return { message_id: 'm1', athlete_id: A } },
  }
  const audits = []
  const ctx = { scopes: ALL, data, caps: CAPS, onWrite: async (n) => audits.push(n) }
  const draft = parse(await callTool('draft_athlete_message', { athlete_id: A, text: '  Great ride!  ' }, ctx))
  assert.equal(draft.sent, false)
  assert.equal(draft.draft_id, D)
  assert.deepEqual(calls, [['draftMessage', { riderId: A, body: 'Great ride!' }]])
  assert.deepEqual(audits, [])
  const sent = parse(await callTool('send_athlete_message', { draft_id: D }, ctx))
  assert.equal(sent.sent, true)
  assert.deepEqual(calls.at(-1), ['sendMessage', D])
  assert.deepEqual(audits, ['send_athlete_message'])
  assert.equal((await callTool('draft_athlete_message', { athlete_id: A, text: '   ' }, ctx)).isError, true)
  assert.equal((await callTool('draft_athlete_message', { athlete_id: A, text: 'x'.repeat(4001) }, ctx)).isError, true)
  assert.equal((await callTool('send_athlete_message', { draft_id: 'nope' }, ctx)).isError, true)
  const expired = await callTool('send_athlete_message', { draft_id: D }, { ...ctx, data: { sendMessage: async () => { throw new Error('Draft not found or expired') } } })
  assert.equal(expired.content[0].text, 'Draft not found or expired')
})

test('prompts: listed and filled; unknown prompt is an error', async () => {
  const names = listPrompts().map((p) => p.name)
  assert.deepEqual(names, Object.keys(PROMPTS))
  const week = getPrompt('coach_weekly_review')
  assert.match(week.messages[0].content.text, /get_roster/)
  const block = getPrompt('coach_plan_block', { athlete: 'Ann', weeks: '9' })
  assert.match(block.messages[0].content.text, /next 4 week/)
  assert.match(block.messages[0].content.text, /Ann/)
  assert.match(getPrompt('coach_review_activity', {}).messages[0].content.text, /ask me which athlete/)
  assert.equal(getPrompt('nope'), null)
  const init = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {})
  assert.ok(init.result.capabilities.prompts)
  const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'prompts/list' }, {})
  assert.equal(list.result.prompts.length, names.length)
  const bad = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'x' } }, {})
  assert.equal(bad.error.code, -32602)
  // Every tool a prompt names exists.
  for (const p of Object.values(PROMPTS)) for (const m of p.text({}).matchAll(/\b([a-z]+_[a-z_]+)\b/g)) if (/^(get|list|create|run|draft|send)_/.test(m[1])) assert.ok(TOOLS[m[1]], m[1])
})

test('coach edits made through Claude are labelled', () => {
  assert.equal(describeCoachEdit({ table_name: 'ftp_history', action: 'update', created_at: '2026-06-10T10:00:00Z', via: 'claude' }, 'Amy'), 'Amy updated FTP via Claude · 2026-06-10')
  assert.ok(readFileSync('src/components/ChatThread.js', 'utf8').includes("m.via === 'claude' && ' · via Claude'"))
})

const sql = readFileSync(new URL('../../../supabase/migrations/20270201000000_coach_ai_messages.sql', import.meta.url), 'utf8')

test('messages migration: wrappers are service-role only, send re-checks access, via cannot be forged', () => {
  for (const sig of ['mcp_message_draft(TEXT, UUID, TEXT)', 'mcp_message_send(TEXT, UUID)', 'mcp_act_as(UUID)']) {
    const esc = sig.replace(/[()]/g, '\\$&')
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${esc} FROM PUBLIC, anon, authenticated;`), sig)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${esc} TO service_role;`), sig)
  }
  assert.ok(!/TO (authenticated|anon)\b/.test(sql.replace(/REVOKE[^;]*;/g, '')))
  assert.match(sql, /REVOKE ALL ON public\.mcp_message_drafts FROM PUBLIC, anon, authenticated;/)
  const send = sql.slice(sql.indexOf('FUNCTION public.mcp_message_send('))
  const body = send.slice(0, send.indexOf('$$;'))
  assert.match(body, /coach_id = v_user/)
  assert.match(body, /mcp_resolve_coach_ai_rider\(p_token_hash, 'plans:write', d\.rider_id\)/)
  assert.match(body, /send_chat_message\(d\.thread_id, d\.body\)/)
  assert.match(sql, /set_config\('app\.via', 'claude', true\)/)
  assert.match(sql, /NEW\.via := NULLIF\(current_setting\('app\.via', true\), ''\);[\s\S]*NEW\.via := OLD\.via;/)
})
