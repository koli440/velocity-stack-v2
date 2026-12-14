import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizedPower } from '../normalizedPower.js'
import { normalizedPower as fromSummary } from '../summaryMetrics.js'
import { computeNormalizedPower } from '../streamAnalysis.js'

// The three implementations this replaced, kept verbatim as the reference.
function legacySummary(watts) {
  const w = watts.map((v) => v || 0)
  if (w.length < 30) return null
  let sum = w.slice(0, 30).reduce((a, b) => a + b, 0)
  let acc = Math.pow(sum / 30, 4)
  let count = 1
  for (let i = 30; i < w.length; i++) {
    sum += w[i] - w[i - 30]
    acc += Math.pow(sum / 30, 4)
    count++
  }
  return Math.pow(acc / count, 0.25)
}
function legacyStream(wattsStream, windowSec = 30) {
  if (!wattsStream || wattsStream.length < windowSec) return null
  let sum = 0
  for (let i = 0; i < windowSec; i++) sum += wattsStream[i] || 0
  const rollingAvgs = [sum / windowSec]
  for (let i = windowSec; i < wattsStream.length; i++) {
    sum += (wattsStream[i] || 0) - (wattsStream[i - windowSec] || 0)
    rollingAvgs.push(sum / windowSec)
  }
  const q = rollingAvgs.map((v) => v ** 4)
  const quadMean = q.reduce((a, b) => a + b, 0) / q.length
  return Math.round(quadMean ** 0.25)
}

function ride(n, seed) {
  let x = seed
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648)
  return Array.from({ length: n }, () => {
    const r = rnd()
    return r < 0.03 ? null : r < 0.05 ? 0 : Math.round(100 + rnd() * 600)
  })
}

test('one Normalized Power implementation gives the same numbers as the three it replaced', () => {
  for (const [n, seed] of [[29, 1], [30, 2], [31, 3], [600, 4], [3600, 5], [7300, 6]]) {
    const w = ride(n, seed)
    assert.equal(normalizedPower(w), legacySummary(w))
    assert.equal(fromSummary(w), legacySummary(w))
    assert.equal(computeNormalizedPower(w), n < 30 ? null : legacyStream(w))
  }
  assert.equal(normalizedPower([]), null)
  assert.equal(computeNormalizedPower(null), null)
})
