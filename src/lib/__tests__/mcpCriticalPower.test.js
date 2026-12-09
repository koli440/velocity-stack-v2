// Run with: node --test src/lib/__tests__/mcpCriticalPower.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOOLS, callTool } from '../mcp/tools.js'
import { estimateCp, cpSummary } from '../criticalPower.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const ATHLETE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const parse = (r) => JSON.parse(r.content[0].text)
const NOW = new Date('2026-12-09T12:00:00Z')
const pt = (min, w) => ({ duration_s: min * 60, power_w: w, activity_id: `a${min}`, activity_date: '2026-12-01T10:00:00.000Z', power_source: 'garmin|outdoor' })
const realAthlete = () => estimateCp({ points: [pt(2, 338), pt(3, 327), pt(5, 314), pt(10, 305), pt(20, 298)], ftpW: 290, now: NOW })

test('estimate_cp: read-only, coach athlete_id, days validated, points and warnings returned', async () => {
  assert.equal(TOOLS.estimate_cp.annotations.readOnlyHint, true)
  assert.ok(!TOOLS.estimate_cp.write)
  assert.match(TOOLS.estimate_cp.inputSchema.properties.athlete_id.description, /Coaches only/)
  const calls = []
  const data = { estimateCp: async (a) => { calls.push(a); return realAthlete() } }
  const r = parse(await callTool('estimate_cp', { athlete_id: ATHLETE, days: 60 }, { scopes: ALL, data }))
  assert.deepEqual(calls[0], { riderId: ATHLETE, days: 60 })
  assert.equal(r.source, 'fit')
  assert.equal(r.confidence, 'low')
  assert.equal(r.points.length, 5)
  assert.equal(r.points[0].activity_id, 'a2')
  assert.equal(r.points[0].power_source, undefined)
  assert.ok(r.warnings.some((w) => /not maximal/.test(w)))
  assert.match(r.recommendation, /CP test 3 \+ 12 min/)
  await callTool('estimate_cp', {}, { scopes: ALL, data })
  assert.deepEqual(calls[1], { riderId: null, days: 90 })
  assert.equal((await callTool('estimate_cp', { days: 3 }, { scopes: ALL, data })).isError, true)
  assert.equal((await callTool('estimate_cp', { foo: 1 }, { scopes: ALL, data })).isError, true)
})

test('get_athlete summary fields', () => {
  const s = cpSummary(realAthlete())
  for (const k of ['cp_w', 'w_prime_j', 'cp_confidence', 'cp_warnings', 'cp_source']) assert.ok(k in s, k)
  assert.equal(s.cp_source, 'fit')
  const fallback = cpSummary(estimateCp({ points: [], ftpW: 300, now: NOW }))
  assert.equal(fallback.cp_source, 'ftp_fallback')
  assert.equal(fallback.cp_w, 306)
  assert.equal(fallback.w_prime_j, null)
  assert.equal(fallback.cp_confidence, 'insufficient')
  assert.match(TOOLS.get_athlete.description, /cp_confidence/)
})
