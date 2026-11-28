import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TOOLS, listTools, callTool, morningCheckView, morningFields, thresholdsView, toolErrorMessage } from '../mcp/tools.js'
import { addDaysKey, LOOKBACK_DAYS } from '../morningReadiness.js'

const ALL = ['profile:read', 'plans:read', 'plans:write', 'activities:read']
const ID = '11111111-2222-4333-8444-555555555555'
const NOW = new Date('2026-11-28T07:00:00Z')

function fakeData(over = {}) {
  const calls = []
  const data = new Proxy({}, {
    get: (_, k) => async (...args) => {
      calls.push([k, ...args])
      return over[k] ? over[k](...args) : null
    },
  })
  return { data, calls }
}
const parse = (r) => JSON.parse(r.content[0].text)
const ctx = (data) => ({ scopes: ALL, data, now: NOW })

function rows(n, start = '2026-09-01', over = () => ({})) {
  return Array.from({ length: n }, (_, i) => ({
    id: `id-${i}`, rider_id: ID, check_date: addDaysKey(start, i), measured_at: null, resting_hr_bpm: 48 + (i % 2), rmssd_ms: i % 2 ? '66.0' : '60.0',
    ln_rmssd: i % 2 ? '4.1897' : '4.0943', sleep_score: 4, legs_score: 4, mood_score: 4, note: '', source: 'manual', ...over(i),
  }))
}

test('the new tools are listed with the calendar scopes and destructive hints on writes', () => {
  const read = listTools(['plans:read']).map((t) => t.name)
  const write = listTools(['plans:write']).map((t) => t.name)
  assert.ok(read.includes('list_morning_checks'))
  for (const n of ['create_morning_check', 'update_morning_check', 'update_athlete_thresholds']) {
    assert.ok(write.includes(n), n)
    assert.ok(!read.includes(n), n)
    assert.equal(TOOLS[n].annotations.destructiveHint, true, n)
    assert.equal(TOOLS[n].write, true, n)
  }
  assert.equal(TOOLS.list_morning_checks.annotations.readOnlyHint, true)
})

test('list_morning_checks reads the lookback for the baseline and returns only the asked range with status', async () => {
  const all = rows(43, '2026-09-01', (i) => (i >= 40 ? { resting_hr_bpm: 57, legs_score: 2 } : {}))
  const { data, calls } = fakeData({ listMorningChecks: () => all })
  const from = addDaysKey('2026-09-01', 38)
  const to = addDaysKey('2026-09-01', 42)
  const out = parse(await callTool('list_morning_checks', { from, to, athlete_id: ID }, ctx(data)))
  assert.deepEqual(calls[0], ['listMorningChecks', { riderId: ID, from: addDaysKey(from, -LOOKBACK_DAYS), to }])
  assert.deepEqual(out.checks.map((c) => c.date), [38, 39, 40, 41, 42].map((i) => addDaysKey('2026-09-01', i)))
  assert.deepEqual(out.checks.map((c) => c.status), ['normal', 'normal', 'easy', 'easy', 'recovery'])
  assert.equal(out.checks[2].status_label, 'Easy day suggested')
  assert.deepEqual(out.checks[2].flags.map((f) => f.code), ['rhr_high', 'subjective_low'])
  assert.equal(out.checks[0].rmssd_ms, 60)
  assert.equal(out.checks[0].legs, 4)
  assert.equal(out.baseline.ready, true)
  assert.match(out.guidance, /not a verdict/)
  // building baseline at the start
  const { data: d2 } = fakeData({ listMorningChecks: () => rows(5) })
  const early = parse(await callTool('list_morning_checks', { from: '2026-09-01', to: '2026-09-05' }, ctx(d2)))
  assert.ok(early.checks.every((c) => c.status === 'building'))
  assert.equal(early.baseline.needed, 14)
})

test('create / update morning check validate like the app and never pass a rider', async () => {
  const { data, calls } = fakeData({ createMorningCheck: ({ date, fields }) => ({ id: ID, check_date: date, ...fields }), updateMorningCheck: (id, f) => ({ id, check_date: '2026-11-20', resting_hr_bpm: 50, sleep_score: 3, legs_score: 3, mood_score: 3, ...f }) })
  const r = parse(await callTool('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 47.6, rmssd_ms: 71.25, sleep: 4, legs: 2, mood: 5, note: ' ok ' }, ctx(data)))
  assert.deepEqual(calls[0], ['createMorningCheck', { date: '2026-11-28', fields: { resting_hr_bpm: 48, rmssd_ms: 71.3, sleep_score: 4, legs_score: 2, mood_score: 5, note: 'ok', source: 'manual' } }])
  assert.equal(r.morning_check.legs, 2)
  await callTool('update_morning_check', { id: ID, rmssd_ms: null, mood: 1 }, ctx(data))
  assert.deepEqual(calls[1], ['updateMorningCheck', ID, { rmssd_ms: null, mood_score: 1 }])
  await callTool('update_morning_check', { id: ID, date: '2026-11-27' }, ctx(data))
  assert.deepEqual(calls[2], ['updateMorningCheck', ID, { check_date: '2026-11-27' }])

  const bad = async (name, args, re) => {
    const res = await callTool(name, args, ctx(data))
    assert.equal(res.isError, true, JSON.stringify(args))
    assert.match(res.content[0].text, re)
  }
  const n = calls.length
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 48, sleep: 4, legs: 4 }, /mood is required/)
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 10, sleep: 4, legs: 4, mood: 4 }, /between 25 and 150/)
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 48, sleep: 6, legs: 4, mood: 4 }, /sleep/)
  await bad('create_morning_check', { date: '2026-12-05', resting_hr_bpm: 48, sleep: 4, legs: 4, mood: 4 }, /future/)
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: '48', sleep: 4, legs: 4, mood: 4 }, /must be a number/)
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 48, sleep: 4, legs: 4, mood: 4, athlete_id: ID }, /Unknown argument: athlete_id/)
  await bad('create_morning_check', { date: '2026-11-28', resting_hr_bpm: 48, sleep: 4, legs: 4, mood: 4, note: 'x'.repeat(501) }, /500/)
  await bad('update_morning_check', { id: ID }, /Nothing to update/)
  await bad('update_morning_check', { id: ID, resting_hr_bpm: null }, /must be a number/)
  await bad('update_morning_check', { id: 'nope', mood: 3 }, /UUID/)
  assert.equal(calls.length, n)
})

test('update_athlete_thresholds merges LT values into the entry valid that day and validates like the app', async () => {
  const before = { ftp: { effective_from: '2026-10-01', ftp_w: 280 }, lt: { effective_from: '2026-10-01', lt1_power_w: 200, lt1_hr: 140, lt2_power_w: 270, lt2_hr: 165 }, weight: { effective_from: '2026-11-28', weight_kg: 72 } }
  const after = { ftp: { effective_from: '2026-11-28', ftp_w: 295 }, lt: { effective_from: '2026-11-28', lt1_power_w: 210, lt1_hr: 140, lt2_power_w: 285, lt2_hr: 165 }, weight: { effective_from: '2026-11-28', weight_kg: 71.5 } }
  const { data, calls } = fakeData({ thresholdsAt: () => before, updateThresholds: () => after })
  const out = parse(await callTool('update_athlete_thresholds', { ftp_w: 295, lt1_power_w: 210, lt2_power_w: 285, weight_kg: 71.46 }, ctx(data)))
  assert.deepEqual(calls[0], ['thresholdsAt', { riderId: null, date: '2026-11-28' }])
  assert.deepEqual(calls[1], ['updateThresholds', { riderId: null, date: '2026-11-28', ftpW: 295, lt: { lt1_power_w: 210, lt1_hr: 140, lt2_power_w: 285, lt2_hr: 165 }, weightKg: 71.5 }])
  assert.equal(out.previous.ftp_w, 280)
  assert.equal(out.now.lactate_thresholds.lt2_power_w, 285)
  assert.deepEqual(out.replaced_entries_on_that_day, ['weight'])

  // FTP only: no LT merge written
  await callTool('update_athlete_thresholds', { ftp_w: 300, effective_from: '2026-11-20', athlete_id: ID }, ctx(data))
  assert.deepEqual(calls.at(-1), ['updateThresholds', { riderId: ID, date: '2026-11-20', ftpW: 300, lt: null, weightKg: null }])

  const bad = async (args, re) => {
    const res = await callTool('update_athlete_thresholds', args, ctx(data))
    assert.equal(res.isError, true, JSON.stringify(args))
    assert.match(res.content[0].text, re)
  }
  const n = calls.filter((c) => c[0] === 'updateThresholds').length
  await bad({}, /Nothing to update/)
  await bad({ ftp_w: 3000 }, /FTP must be between 1 and 2500/)
  await bad({ weight_kg: 10 }, /Weight must be between 20 and 300/)
  await bad({ lt1_power_w: 280 }, /LT1 power must be lower than LT2 power/) // merged with lt2 270
  await bad({ lt2_hr_bpm: 300 }, /LT2 HR must be between 30 and 250/)
  await bad({ ftp_w: 290, effective_from: '2026-12-10' }, /future/)
  await bad({ ftp_w: '290' }, /must be a number/)
  await bad({ ftp: 290 }, /Unknown argument/)
  assert.equal(calls.filter((c) => c[0] === 'updateThresholds').length, n)
})

test('views and error mapping', () => {
  assert.equal(morningCheckView(null), null)
  assert.equal(morningCheckView({ id: 'x', check_date: '2026-11-01', rmssd_ms: null, resting_hr_bpm: '50' }).resting_hr_bpm, 50)
  assert.deepEqual(thresholdsView({}), { ftp_w: null, lactate_thresholds: null, weight_kg: null })
  assert.deepEqual(morningFields({ note: 'a' }), { note: 'a' })
  for (const m of ['Morning check not found', 'A morning check already exists for this day', 'Invalid morning check values', 'Invalid threshold values']) {
    assert.equal(toolErrorMessage(new Error(`ERROR: ${m}`)), m)
  }
})
