import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { validateMorningCheck, lnRmssd, formFromCheck, checksByDay, MORNING_NOTE_MAX } from '../morningCheck.js'
import {
  readinessByDay, trendSeries, baselineFor, addDaysKey, BASELINE_MIN_ENTRIES, LOOKBACK_DAYS, STATUS_LABELS,
} from '../morningReadiness.js'
import {
  parseHeartRateMeasurement, cleanRr, rmssd, restingHrFromRr, summarizeMeasurement, measurementPhase, webBluetoothAvailable,
  MIN_CLEAN_BEATS,
} from '../hrvMeasure.js'

// ---- Validation -----------------------------------------------------------------------------------

const ok = { check_date: '2026-11-28', resting_hr_bpm: '48', rmssd_ms: '72,5', sleep_score: 4, legs_score: 3, mood_score: 5, note: '  fine ' }

test('validateMorningCheck normalises a valid draft', () => {
  const v = validateMorningCheck(ok, { today: '2026-11-28' })
  assert.deepEqual(v.value, { check_date: '2026-11-28', resting_hr_bpm: 48, rmssd_ms: 72.5, sleep_score: 4, legs_score: 3, mood_score: 5, note: 'fine', source: 'manual', measured_at: null })
  assert.equal(validateMorningCheck({ ...ok, rmssd_ms: '' }).value.rmssd_ms, null)
  assert.equal(validateMorningCheck({ ...ok, source: 'ble', measured_at: '2026-11-28T06:10:00Z' }).value.measured_at, '2026-11-28T06:10:00.000Z')
})

test('validateMorningCheck rejects bad input with friendly messages', () => {
  assert.match(validateMorningCheck({ ...ok, check_date: '2026-02-30' }).error, /valid day/)
  assert.match(validateMorningCheck(ok, { today: '2026-11-27' }).error, /future/)
  assert.match(validateMorningCheck({ ...ok, resting_hr_bpm: '' }).error, /resting heart rate/)
  assert.match(validateMorningCheck({ ...ok, resting_hr_bpm: '12' }).error, /between 25 and 150/)
  assert.match(validateMorningCheck({ ...ok, rmssd_ms: '0' }).error, /rMSSD/)
  assert.match(validateMorningCheck({ ...ok, rmssd_ms: 'abc' }).error, /rMSSD/)
  assert.match(validateMorningCheck({ ...ok, legs_score: 6 }).error, /legs/)
  assert.match(validateMorningCheck({ ...ok, mood_score: null }).error, /mood/)
  assert.match(validateMorningCheck({ ...ok, sleep_score: 2.5 }).error, /sleep/)
  assert.match(validateMorningCheck({ ...ok, note: 'x'.repeat(MORNING_NOTE_MAX + 1) }).error, /500/)
  assert.match(validateMorningCheck({ ...ok, source: 'garmin' }).error, /source/)
})

test('lnRmssd, form defaults and grouping', () => {
  assert.equal(lnRmssd(72.5), 4.2836)
  assert.equal(lnRmssd(null), null)
  assert.equal(lnRmssd(0), null)
  const f = formFromCheck(null, '2026-11-28')
  assert.equal(f.check_date, '2026-11-28')
  assert.equal(f.sleep_score, null)
  assert.equal(formFromCheck({ check_date: '2026-11-01', resting_hr_bpm: 50, rmssd_ms: '61.0' }).rmssd_ms, '61')
  assert.deepEqual(Object.keys(checksByDay([{ check_date: '2026-11-01' }, { check_date: 'x' }])), ['2026-11-01'])
})

// ---- Readiness ------------------------------------------------------------------------------------

const START = '2026-09-01'
// Deterministic "normal" rider: rMSSD alternating 60/66 ms, RHR 48/49, good scores.
function history(days, over = () => ({})) {
  const out = []
  for (let i = 0; i < days; i++) {
    const check_date = addDaysKey(START, i)
    out.push({ check_date, resting_hr_bpm: 48 + (i % 2), rmssd_ms: i % 2 ? 66 : 60, sleep_score: 4, legs_score: 4, mood_score: 4, ...over(i, check_date) })
  }
  return out
}

test('needs 14 checks for a baseline ("building baseline" before)', () => {
  const r = readinessByDay(history(15))
  assert.equal(r.get(addDaysKey(START, 0)).status, 'building')
  assert.equal(r.get(addDaysKey(START, 13)).status, 'building')
  assert.equal(r.get(addDaysKey(START, 13)).baseline.entries, 13)
  const d14 = r.get(addDaysKey(START, 14))
  assert.equal(d14.status, 'normal')
  assert.equal(d14.label, STATUS_LABELS.normal)
  assert.equal(d14.baseline.entries, BASELINE_MIN_ENTRIES)
  assert.ok(d14.baseline.hrv_normal_low < d14.baseline.hrv_ln_mean && d14.baseline.hrv_ln_mean < d14.baseline.hrv_normal_high)
  assert.equal(d14.baseline.rhr_bpm, 48.5)
  assert.deepEqual(d14.flags, [])
})

test('a single bad signal is not enough: one flag stays "normal"', () => {
  const r = readinessByDay(history(40, (i) => (i === 39 ? { resting_hr_bpm: 56 } : {})))
  const d = r.get(addDaysKey(START, 39))
  assert.deepEqual(d.flags.map((f) => f.code), ['rhr_high'])
  assert.equal(d.rhr_delta_bpm, 7.5)
  assert.equal(d.status, 'normal')
  // +4 bpm does not flag
  assert.deepEqual(readinessByDay(history(40, (i) => (i === 39 ? { resting_hr_bpm: 52 } : {}))).get(addDaysKey(START, 39)).flags, [])
})

test('RHR + low scores = easy day suggested; 3 consecutive days = consider recovery', () => {
  const bad = (from) => (i) => (i >= from ? { resting_hr_bpm: 57, legs_score: 2 } : {})
  const r = readinessByDay(history(43, bad(40)))
  assert.equal(r.get(addDaysKey(START, 40)).status, 'easy')
  assert.equal(r.get(addDaysKey(START, 41)).status, 'easy')
  assert.equal(r.get(addDaysKey(START, 42)).status, 'recovery')
  assert.deepEqual(r.get(addDaysKey(START, 40)).flags.map((f) => f.code), ['rhr_high', 'subjective_low'])
  assert.match(r.get(addDaysKey(START, 40)).flags[1].label, /legs/)
  // a missing day breaks the run
  const gap = history(43, bad(40)).filter((c) => c.check_date !== addDaysKey(START, 41))
  assert.equal(readinessByDay(gap).get(addDaysKey(START, 42)).status, 'easy')
})

test('HRV flag needs the 7-day average outside the normal range on 2 days, in either direction', () => {
  const low = (from) => (i) => (i >= from ? { rmssd_ms: 30 } : {})
  const r = readinessByDay(history(45, low(40)))
  const codes = (k) => r.get(addDaysKey(START, k)).flags.map((f) => f.code)
  // the rolling average leaves the band on the first low day; the flag needs a second day
  assert.equal(r.get(addDaysKey(START, 40)).hrv_7d_state, 'low')
  assert.deepEqual(codes(40), [])
  assert.deepEqual(codes(41), ['hrv_low'])
  const high = readinessByDay(history(45, (i) => (i >= 40 ? { rmssd_ms: 140 } : {})))
  assert.deepEqual(high.get(addDaysKey(START, 41)).flags.map((f) => f.code), ['hrv_high'])
  assert.match(high.get(addDaysKey(START, 41)).flags[0].label, /fatigue/)
  // HRV low + RHR high on 3 days -> recovery
  const both = readinessByDay(history(45, (i) => (i >= 40 ? { rmssd_ms: 30, resting_hr_bpm: 56 } : {})))
  assert.equal(both.get(addDaysKey(START, 41)).status, 'easy')
  assert.equal(both.get(addDaysKey(START, 43)).status, 'recovery')
})

test('baseline uses only the 60 days before the day; entries without rMSSD still count as checks', () => {
  const r = readinessByDay(history(80, (i) => (i < 20 ? { resting_hr_bpm: 70 } : {})))
  // day 79: baseline window is days 19-78 -> only day 19 at 70 bpm
  assert.ok(r.get(addDaysKey(START, 79)).baseline.rhr_bpm < 49)
  const noHrv = readinessByDay(history(20, () => ({ rmssd_ms: null })))
  const d = noHrv.get(addDaysKey(START, 19))
  assert.equal(d.status, 'normal')
  assert.equal(d.baseline.hrv_normal_low, null)
  assert.equal(d.hrv_7d_state, null)
  assert.ok(LOOKBACK_DAYS >= 60 + 7)
})

test('trend series covers every day with the 7-day average and the band', () => {
  const s = trendSeries(history(30), addDaysKey(START, 20), addDaysKey(START, 31))
  assert.equal(s.length, 12)
  assert.ok(Array.isArray(s[0].band) && s[0].band[0] < s[0].band[1])
  assert.ok(s[0].hrv7 > 4)
  assert.equal(s[11].rhr, null)
  assert.ok(s[11].hrv7 != null) // the rolling average carries over a missing day
  assert.deepEqual(trendSeries([], '2026-01-02', '2026-01-01'), [])
  assert.equal(baselineFor(history(30), addDaysKey(START, 30)).entries, 30)
})

// ---- Bluetooth helpers ----------------------------------------------------------------------------

test('parses the BLE Heart Rate Measurement characteristic (uint8/uint16 HR, energy, RR)', () => {
  // flags 0x10: uint8 HR, RR present; HR 60; RR 1024 (=1000 ms), 973 (=950 ms)
  assert.deepEqual(parseHeartRateMeasurement([0x10, 60, 0x00, 0x04, 0xcd, 0x03]), { hr: 60, rr: [1000, 950], contact: null })
  // flags 0x1f: uint16 HR, contact supported + detected, energy expended, RR
  const dv = new DataView(Uint8Array.from([0x1f, 0x3c, 0x00, 0x10, 0x00, 0x00, 0x04]).buffer)
  assert.deepEqual(parseHeartRateMeasurement(dv), { hr: 60, rr: [1000], contact: true })
  // no RR flag
  assert.deepEqual(parseHeartRateMeasurement([0x00, 52]), { hr: 52, rr: [], contact: null })
  assert.deepEqual(parseHeartRateMeasurement([0x06, 52]).contact, true)
  assert.deepEqual(parseHeartRateMeasurement([0x04, 52]).contact, false)
  assert.deepEqual(parseHeartRateMeasurement([]), { hr: null, rr: [], contact: null })
})

test('cleanRr drops out-of-range beats and >20 % jumps; rMSSD uses adjacent pairs only', () => {
  const c = cleanRr([1000, 1010, 250, 990, 1500, 1000, 2100, 1020])
  assert.deepEqual(c.beats.map((b) => b.ms), [1000, 1010, 990, 1000, 1020])
  assert.equal(c.dropped, 3)
  assert.deepEqual(c.beats.map((b) => b.adjacent), [false, true, false, false, false])
  assert.equal(rmssd(c.beats), null) // only one adjacent pair
  const clean = cleanRr([1000, 1020, 1000, 1020, 1000])
  assert.equal(rmssd(clean.beats), 20)
  assert.equal(restingHrFromRr(clean.beats), 60)
  // a bad first beat does not lock out the stream
  const locked = cleanRr([400, 1000, 1000, 1000, 1000, 1000, 1000, 1000])
  assert.ok(locked.beats.length >= 2)
})

test('summarizeMeasurement: ok, no RR intervals, poor signal', () => {
  const rr = Array.from({ length: 130 }, (_, i) => (i % 2 ? 1040 : 1000))
  const s = summarizeMeasurement({ rr, hr: [58] })
  assert.equal(s.ok, true)
  assert.equal(s.rmssd, 40)
  assert.equal(s.restingHr, 59)
  const none = summarizeMeasurement({ rr: [], hr: [50, 52, 54] })
  assert.equal(none.ok, false)
  assert.equal(none.reason, 'no_rr')
  assert.equal(none.restingHr, 52)
  assert.equal(none.rmssd, null)
  const noisy = summarizeMeasurement({ rr: Array.from({ length: 130 }, (_, i) => (i % 3 === 0 ? 1500 : 1000)) })
  assert.equal(noisy.reason, 'poor_signal')
  assert.equal(summarizeMeasurement({ rr: rr.slice(0, MIN_CLEAN_BEATS - 1) }).reason, 'poor_signal')
})

test('guided protocol phases and Web Bluetooth detection', () => {
  assert.deepEqual(measurementPhase(0), { phase: 'settle', remainingS: 60, inMeasureS: 0 })
  assert.equal(measurementPhase(59.5).phase, 'settle')
  assert.deepEqual(measurementPhase(90), { phase: 'measure', remainingS: 90, inMeasureS: 30 })
  assert.equal(measurementPhase(180).phase, 'done')
  assert.equal(webBluetoothAvailable({}), false)
  assert.equal(webBluetoothAvailable(undefined), false)
  assert.equal(webBluetoothAvailable({ bluetooth: { requestDevice() {} } }), true)
})

// ---- Migration ------------------------------------------------------------------------------------

test('morning_checks migration: RLS (rider write, coach read), column grants, MCP wrappers service-role only', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/20270194000000_morning_checks.sql', import.meta.url), 'utf8')
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.morning_checks/)
  assert.match(sql, /UNIQUE \(rider_id, check_date\)/)
  assert.match(sql, /ln_rmssd NUMERIC\(6,4\) GENERATED ALWAYS AS/)
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/)
  assert.match(sql, /FOR SELECT TO authenticated\s+USING \(rider_id = auth\.uid\(\) OR public\.is_coach_of\(rider_id\)\)/)
  for (const op of ['insert', 'update', 'delete']) {
    const pol = sql.slice(sql.indexOf(`CREATE POLICY "morning_checks_${op}"`)).split(';')[0]
    assert.ok(!/is_coach_of/.test(pol), `coach cannot ${op}`)
  }
  assert.ok(!/GRANT (INSERT|UPDATE)[^;]*ln_rmssd/.test(sql))
  assert.ok(!/GRANT UPDATE \([^)]*rider_id/.test(sql))
  assert.ok(!/TO anon\b/.test(sql))
  const fns = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(mcp_\w+)\(/g)].map((m) => m[1])
  assert.equal(fns.length, 5)
  assert.equal((sql.match(/SECURITY DEFINER/g) || []).length, fns.length)
  for (const f of fns) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`), f)
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO service_role;`), f)
    const body = sql.slice(sql.indexOf(`FUNCTION public.${f}(`))
    assert.match(body.slice(0, body.indexOf('$$;')), /mcp_(token_user|resolve_rider)\(p_token_hash/, f)
    assert.ok(!new RegExp(`FUNCTION public\\.${f}\\([^)]*\\) TO authenticated`).test(sql), f)
  }
  // create / update act on the token user's own rows only (a coach reads, never writes)
  for (const f of ['mcp_morning_check_create', 'mcp_morning_check_update']) {
    const body = sql.slice(sql.indexOf(`FUNCTION public.${f}(`))
    assert.ok(!/mcp_resolve_rider/.test(body.slice(0, body.indexOf('$$;'))), f)
  }
})
