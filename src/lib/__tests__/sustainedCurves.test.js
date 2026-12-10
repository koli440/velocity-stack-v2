// Run with: node --test src/lib/__tests__/sustainedCurves.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  longestSustained,
  computeSustainedCurve,
  computeSustainedCurves,
  sustainedPoints,
  formatSustained,
  sustainedByDuration,
  sustainedValueAt,
  formatDurationTick,
} from '../sustainedCurves.js'

const fill = (n, v) => Array.from({ length: n }, () => v)

// Reference: every window that starts and ends at or above x, dropouts <= grace * length.
function bruteForce(stream, x, grace) {
  const g = Math.round(grace * 1000)
  let best = 0
  for (let i = 0; i < stream.length; i++) {
    if (!(stream[i] >= x)) continue
    let drops = 0
    for (let j = i; j < stream.length; j++) {
      if (!(stream[j] >= x)) drops++
      else if (drops * 1000 <= g * (j - i + 1)) best = Math.max(best, j - i + 1)
    }
  }
  return best
}

test('longestSustained: longest unbroken run, not an average', () => {
  // 60 s at 400 W, then 120 s at 250 W: the best 3-min average is ~300 W, but nothing was held at 300 W for 3 min.
  const s = [...fill(60, 400), ...fill(120, 250)]
  assert.equal(longestSustained(s, 300, 0), 60)
  assert.equal(longestSustained(s, 250, 0), 180)
  assert.equal(longestSustained(s, 401, 0), 0)
})

test('longestSustained: dropout grace scales with the run length', () => {
  // 5 min at 300 W with a 2 s blip in the middle.
  const fiveMin = [...fill(149, 300), 0, 0, ...fill(149, 300)]
  assert.equal(longestSustained(fiveMin, 300, 0.01), 300) // 2 s <= 1% of 300 s
  assert.equal(longestSustained(fiveMin, 300, 0), 149)
  // 30 s with a 2 s blip: 1% of 30 s is 0.3 s, so the blip breaks it.
  const short = [...fill(14, 300), 0, 0, ...fill(14, 300)]
  assert.equal(longestSustained(short, 300, 0.01), 14)
})

test('longestSustained: never starts or ends on a dropout; missing samples are dropouts', () => {
  assert.equal(longestSustained([0, 0, 300, 300, 0], 300, 0.5), 2)
  assert.equal(longestSustained([300, null, 300], 300, 0), 1)
  assert.equal(longestSustained([], 300), 0)
  assert.equal(longestSustained(null, 300), 0)
})

test('longestSustained matches a brute-force reference', () => {
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  for (let t = 0; t < 400; t++) {
    const n = 1 + Math.floor(rand() * 150)
    const p = rand()
    const s = Array.from({ length: n }, () => (rand() < p ? 1 : 0))
    const grace = [0, 0.01, 0.05, 0.2, 0.5][t % 5]
    assert.equal(longestSustained(s, 1, grace), bruteForce(s, 1, grace), `case ${t}`)
  }
})

test('computeSustainedCurve: buckets up to the max, never increasing', () => {
  const s = [...fill(30, 520), ...fill(300, 310), ...fill(600, 150)]
  const curve = computeSustainedCurve(s, 10, 0.01)
  assert.equal(curve['10'], 930)
  assert.equal(curve['150'], 930)
  assert.equal(curve['160'], 330)
  assert.equal(curve['310'], 330)
  assert.equal(curve['320'], 30)
  assert.equal(curve['520'], 30)
  assert.equal(curve['530'], undefined)
  const values = Object.values(curve)
  for (let i = 1; i < values.length; i++) assert.ok(values[i] <= values[i - 1])
  assert.equal(computeSustainedCurve(fill(10, 5), 10), null)
})

test('computeSustainedCurves: one curve per available stream', () => {
  const out = computeSustainedCurves({ watts: fill(10, 200), cadence: fill(10, 95), speed: [], heartrate: null })
  assert.deepEqual(Object.keys(out).sort(), ['Cadence', 'Power'])
  assert.equal(out.Cadence['95'], 10)
  assert.deepEqual(computeSustainedCurves(null), {})
})

test('sustainedPoints and formatSustained', () => {
  assert.deepEqual(sustainedPoints({ 20: 5, 10: 9, x: 3, 30: 0 }), [
    { value: 10, seconds: 9 },
    { value: 20, seconds: 5 },
  ])
  assert.equal(formatSustained(45), '45 s')
  assert.equal(formatSustained(380), '6:20')
  assert.equal(formatSustained(3725), '1:02:05')
})

test('sustainedByDuration: staircase with time ascending and value falling', () => {
  const pts = sustainedPoints({ 150: 930, 160: 330, 310: 330, 320: 30, 520: 30 })
  const front = sustainedByDuration(pts)
  assert.deepEqual(front.map((p) => [p.seconds, p.value]), [[30, 520], [330, 310], [930, 150]])
  assert.equal(sustainedValueAt(front, 1).value, 520)
  assert.equal(sustainedValueAt(front, 30).value, 520)
  assert.equal(sustainedValueAt(front, 31).value, 310)
  assert.equal(sustainedValueAt(front, 930).value, 150)
  assert.equal(sustainedValueAt(front, 931), null)
  assert.deepEqual(sustainedByDuration(null), [])
})

test('formatDurationTick', () => {
  assert.equal(formatDurationTick(5), '5s')
  assert.equal(formatDurationTick(300), '5m')
  assert.equal(formatDurationTick(90), '1:30')
  assert.equal(formatDurationTick(3600), '1h')
  assert.equal(formatDurationTick(5400), '1h30')
})
