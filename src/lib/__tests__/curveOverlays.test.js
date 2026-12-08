// Run with: node --test src/lib/__tests__/curveOverlays.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { curveOverlays, hasOverlay } from '../curveOverlays.js'

const activity = {
  ftp_at_activity_w: 300,
  lt1_power_at_activity_w: 220,
  lt2_power_at_activity_w: 300,
  lt1_hr_at_activity: 145,
  lt2_hr_at_activity: 168,
}

test('power: six zone bands and one line per threshold value', () => {
  const o = curveOverlays('Power', activity)
  assert.equal(o.bands.length, 6)
  assert.equal(o.bands[0].from, 0)
  assert.equal(o.bands[5].to, null)
  // FTP and LT2 are both 300 W: drawn once.
  assert.deepEqual(o.lines.map((l) => `${l.label} ${l.value}`), ['FTP 300', 'LT1 220'])
  assert.equal(o.estimated, false)
})

test('W/kg divides by the weight; without a weight there is nothing', () => {
  const o = curveOverlays('PowerWkg', activity, { weightKg: 75 })
  assert.equal(o.lines[0].value, 4)
  assert.equal(hasOverlay(curveOverlays('PowerWkg', activity)), false)
})

test('heart rate gets LT lines, other metrics nothing; FTP alone gives estimated zones', () => {
  assert.deepEqual(curveOverlays('HeartRate', activity).lines.map((l) => l.value), [145, 168])
  assert.equal(hasOverlay(curveOverlays('Cadence', activity)), false)
  assert.equal(hasOverlay(curveOverlays('Power', null)), false)
  assert.equal(curveOverlays('Power', { ftp_at_activity_w: 280 }).estimated, true)
})
