// Run with: node --test src/lib/__tests__/criticalPower.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  curveKeySeconds, mmpPoints, fitWorkTime, fitPowerInverse, twoPointCp, cpTestFromStream, estimateCp,
  modelCurve, historyRow, historyChanged, cpSummary, validateCpEntry, powerSourceKey,
} from '../criticalPower.js'

const NOW = new Date('2026-12-09T12:00:00Z')
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString()

// Deterministic pseudo-random noise.
function rng(seed) {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
}

const pt = (min, w, extra = {}) => ({ duration_s: min * 60, power_w: w, activity_id: `a${min}`, activity_date: daysAgo(10), power_source: 'garmin|outdoor', ...extra })
const synthetic = (cp, wPrime, mins, noise = 0, seed = 1) => {
  const r = rng(seed)
  return mins.map((m) => pt(m, cp + wPrime / (m * 60) + (r() * 2 - 1) * noise))
}

test('curve keys parse to seconds', () => {
  assert.equal(curveKeySeconds('3m'), 180)
  assert.equal(curveKeySeconds('30s'), 30)
  assert.equal(curveKeySeconds('1h'), 3600)
  assert.equal(curveKeySeconds('x'), null)
})

test('work-time fit recovers known CP / W′ exactly without noise', () => {
  const f = fitWorkTime(synthetic(300, 20000, [3, 5, 8, 12, 15, 20]))
  assert.ok(Math.abs(f.cp_w - 300) < 1e-6)
  assert.ok(Math.abs(f.w_prime_j - 20000) < 1e-3)
  assert.ok(f.r2 > 0.9999)
  const p = fitPowerInverse(synthetic(300, 20000, [3, 5, 8, 12, 15, 20]))
  assert.ok(Math.abs(p.cp_w - 300) < 1e-6)
  assert.ok(Math.abs(p.w_prime_j - 20000) < 1e-3)
})

test('work-time fit stays close with ±3 W noise across seeds', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const f = fitWorkTime(synthetic(280, 18000, [3, 5, 8, 12, 15, 20], 3, seed))
    assert.ok(Math.abs(f.cp_w - 280) < 5, `cp ${f.cp_w}`)
    assert.ok(Math.abs(f.w_prime_j - 18000) < 2000, `w' ${f.w_prime_j}`)
  }
})

test('clean synthetic athlete: high confidence, no warnings', () => {
  const r = estimateCp({ points: synthetic(300, 20000, [3, 5, 10, 15, 20]), ftpW: 295, now: NOW })
  assert.equal(r.source, 'fit')
  assert.equal(r.confidence, 'high')
  assert.deepEqual(r.warnings, [])
  assert.equal(r.cp_w, 300)
  assert.equal(r.w_prime_j, 20000)
  assert.equal(r.recommend_test, false)
})

test('three clean points give medium confidence', () => {
  const r = estimateCp({ points: synthetic(300, 20000, [3, 10, 20]), ftpW: 300, now: NOW })
  assert.equal(r.confidence, 'medium')
})

test('real athlete case: CP ~295 W, W′ ~5 kJ, low with an unrealistic-W′ warning', () => {
  const points = [pt(2, 338), pt(3, 327), pt(5, 314), pt(10, 305), pt(20, 298)]
  const r = estimateCp({ points, ftpW: 290, now: NOW })
  assert.equal(r.source, 'fit')
  // Work-time fit: 293 W / 6.0 kJ; the P = W′/t + CP comparison fit: 296 W / 5.3 kJ.
  assert.ok(Math.abs(r.cp_w - 295) <= 3, `cp ${r.cp_w}`)
  assert.ok(r.w_prime_j >= 4500 && r.w_prime_j <= 6500, `w' ${r.w_prime_j}`)
  assert.ok(Math.abs(r.fit.power_inverse.cp_w - 295) <= 3)
  assert.ok(Math.abs(r.fit.power_inverse.w_prime_j - 5000) <= 500)
  assert.equal(r.confidence, 'low')
  const w = r.warnings.find((x) => x.code === 'w_prime_low')
  assert.ok(w, 'w_prime_low warning')
  assert.match(w.message, /not maximal/)
  assert.match(w.message, /only [56]\.\d kJ/)
  assert.equal(r.recommend_test, true)
  assert.match(r.recommendation, /3 \+ 12 min/)
  assert.ok(r.fit.power_inverse)
})

test('insufficient: too few points -> FTP fallback, W′ unknown', () => {
  const r = estimateCp({ points: [pt(3, 400), pt(20, 300)], ftpW: 290, now: NOW })
  assert.equal(r.confidence, 'insufficient')
  assert.equal(r.source, 'ftp_fallback')
  assert.equal(r.cp_w, 296)
  assert.equal(r.w_prime_j, null)
  assert.ok(r.warnings.some((w) => w.code === 'too_few_points'))
  assert.equal(r.recommend_test, true)
})

test('insufficient: no short point / no long point', () => {
  const noShort = estimateCp({ points: [pt(10, 320), pt(15, 310), pt(20, 300)], ftpW: 300, now: NOW })
  assert.equal(noShort.confidence, 'insufficient')
  assert.ok(noShort.warnings.some((w) => w.code === 'no_short_point'))
  const noLong = estimateCp({ points: [pt(2, 420), pt(3, 400), pt(5, 360), pt(10, 330)], ftpW: 300, now: NOW })
  assert.equal(noLong.confidence, 'insufficient')
  assert.ok(noLong.warnings.some((w) => w.code === 'no_long_point'))
})

test('insufficient without FTP: no CP at all, never a population value', () => {
  const r = estimateCp({ points: [], ftpW: null, now: NOW })
  assert.equal(r.cp_w, null)
  assert.equal(r.w_prime_j, null)
  assert.equal(r.source, null)
})

test('low: CP far from FTP, mixed sources, stale efforts, high W′', () => {
  const far = estimateCp({ points: synthetic(300, 20000, [3, 5, 10, 20]), ftpW: 250, now: NOW })
  assert.equal(far.confidence, 'low')
  assert.ok(far.warnings.some((w) => w.code === 'cp_vs_ftp'))

  const mixed = synthetic(300, 20000, [3, 5, 10, 20])
  mixed[0] = { ...mixed[0], power_source: 'strava|indoor' }
  const m = estimateCp({ points: mixed, ftpW: 300, now: NOW })
  assert.equal(m.confidence, 'low')
  assert.ok(m.warnings.some((w) => w.code === 'mixed_sources'))

  const old = synthetic(300, 20000, [3, 5, 10, 20])
  old[1] = { ...old[1], activity_date: daysAgo(75) }
  const s = estimateCp({ points: old, ftpW: 300, now: NOW })
  assert.ok(s.warnings.some((w) => w.code === 'stale_points'))

  const h = estimateCp({ points: synthetic(300, 40000, [3, 5, 10, 20]), ftpW: 300, now: NOW })
  assert.ok(h.warnings.some((w) => w.code === 'w_prime_high'))
})

test('low R² warning', () => {
  const pts = [pt(3, 300), pt(5, 400), pt(12, 250), pt(20, 330)]
  const r = estimateCp({ points: pts, ftpW: null, now: NOW })
  assert.ok(r.r2 < 0.98)
  assert.ok(r.warnings.some((w) => w.code === 'low_r2'))
})

test('recent CP test wins over the fit and is high confidence', () => {
  const test3 = 300 + 20000 / 180
  const test12 = 300 + 20000 / 720
  const r = estimateCp({
    points: [pt(2, 338), pt(3, 327), pt(5, 314), pt(10, 305), pt(20, 298)],
    ftpW: 290,
    test: { activity_id: 't1', activity_date: daysAgo(20), short_w: test3, long_w: test12 },
    now: NOW,
  })
  assert.equal(r.source, 'test')
  assert.equal(r.confidence, 'high')
  assert.equal(r.cp_w, 300)
  assert.equal(r.w_prime_j, 20000)
  assert.equal(r.test.activity_id, 't1')
})

test('a test older than 6 weeks is ignored', () => {
  const r = estimateCp({
    points: synthetic(300, 20000, [3, 5, 10, 20]),
    ftpW: 300,
    test: { activity_id: 't1', activity_date: daysAgo(50), short_w: 420, long_w: 330 },
    now: NOW,
  })
  assert.equal(r.source, 'fit')
})

test('manual value wins and keeps the automatic estimate alongside', () => {
  const r = estimateCp({ points: synthetic(300, 20000, [3, 5, 10, 20]), ftpW: 300, manual: { cp_w: 310, w_prime_j: 18000, effective_from: '2026-12-01', set_by_coach: true }, now: NOW })
  assert.equal(r.source, 'manual')
  assert.equal(r.cp_w, 310)
  assert.equal(r.w_prime_j, 18000)
  assert.equal(r.automatic.cp_w, 300)
  assert.match(r.reasons[0], /by the coach/)
})

test('two-point test from a power stream', () => {
  const watts = [
    ...Array(1200).fill(150), // warm-up
    ...Array(180).fill(420), // 3 min all-out
    ...Array(1800).fill(140), // easy
    ...Array(720).fill(330), // 12 min all-out
    ...Array(600).fill(120),
  ]
  const t = cpTestFromStream(watts)
  assert.equal(t.short_w, 420)
  assert.equal(t.long_w, 330)
  const exp = twoPointCp(420, 180, 330, 720)
  assert.ok(Math.abs(t.cp_w - exp.cp_w) < 1e-9)
  assert.ok(Math.abs(t.cp_w - 300) < 1e-9)
  assert.ok(Math.abs(t.w_prime_j - 21600) < 1e-6)
  assert.equal(cpTestFromStream(Array(500).fill(200)), null)
})

test('mmpPoints: best per duration in range, rides only, with attribution', () => {
  const acts = [
    { id: 'a', title: 'A', activity_date: daysAgo(5), power: { '1m': 600, '2m': 400, '3m': 380, '20m': 290, '30m': 280 }, source: 'garmin' },
    { id: 'b', title: 'B', activity_date: daysAgo(30), power: { '3m': 390, '20m': 300 }, ride_type: 'virtual', import_source: 'intervals' },
    { id: 'c', activity_date: daysAgo(120), power: { '3m': 500 } },
    { id: 'd', activity_date: daysAgo(3), activity_type: 'run', power: { '3m': 600 } },
  ]
  const pts = mmpPoints(acts, { now: NOW, days: 90 })
  assert.deepEqual(pts.map((p) => [p.duration_s, p.power_w, p.activity_id]), [[120, 400, 'a'], [180, 390, 'b'], [1200, 300, 'b']])
  assert.equal(pts[1].power_source, 'intervals|indoor')
  assert.equal(powerSourceKey({ source: 'garmin' }), 'garmin|outdoor')
})

test('model curve, history row and change detection, summary', () => {
  assert.deepEqual(modelCurve(300, 18000, [180, 600]), [{ duration_s: 180, power_w: 400 }, { duration_s: 600, power_w: 330 }])
  const r = estimateCp({ points: [pt(2, 338), pt(3, 327), pt(5, 314), pt(10, 305), pt(20, 298)], ftpW: 290, now: NOW })
  const row = historyRow(r)
  assert.equal(row.source, 'fit')
  assert.deepEqual(row.warnings, ['w_prime_low'])
  assert.equal(historyChanged(null, row), true)
  assert.equal(historyChanged({ ...row }, row), false)
  assert.equal(historyChanged({ ...row, cp_w: row.cp_w + 1 }, row), true)
  const s = cpSummary(r)
  assert.equal(s.cp_source, 'fit')
  assert.equal(s.cp_confidence, 'low')
  assert.ok(s.cp_warnings[0].includes('kJ'))
  assert.ok(s.cp_recommendation)
})

test('manual entry validation', () => {
  assert.deepEqual(validateCpEntry({ effective_from: '2026-12-09', cp_w: '301.4', w_prime_j: '' }).entry, { effective_from: '2026-12-09', cp_w: 301, w_prime_j: null })
  assert.ok(validateCpEntry({ effective_from: '2026-12-09', cp_w: '20' }).error)
  assert.ok(validateCpEntry({ effective_from: 'x', cp_w: '300' }).error)
  assert.ok(validateCpEntry({ effective_from: '2026-12-09', cp_w: '300', w_prime_j: '50' }).error)
})

test('view helpers: durations, kJ and the history series', async () => {
  const { formatDuration, formatKj, cpHistorySeries } = await import('../criticalPowerView.js')
  assert.equal(formatDuration(180), '3 min')
  assert.equal(formatDuration(90), '1:30')
  assert.equal(formatDuration(45), '45 s')
  assert.equal(formatKj(18250), '18.3 kJ')
  const s = cpHistorySeries([
    { effective_from: '2026-12-05', cp_w: 310, w_prime_j: null, source: 'manual' },
    { effective_from: '2026-12-05', cp_w: 300, w_prime_j: 18000, source: 'fit' },
    { effective_from: '2026-11-01', cp_w: 290, w_prime_j: 17000, source: 'fit' },
  ])
  assert.deepEqual(s.map((p) => [p.day, p.cp, p.wPrimeKj]), [['2026-11-01', 290, 17], ['2026-12-05', 310, null]])
})
