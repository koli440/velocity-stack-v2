import test from 'node:test'
import assert from 'node:assert/strict'
import { loadFingerprintsFor, loadExistingActivityFingerprints } from '../activityDuplicates.js'
import { planImport } from '../server/importActivity.js'
import { selectNewRides } from '../syncPlan.js'

// Filtering stand-in for the PostgREST builder (eq / in / gte / lte / order / range).
function db(rows) {
  const calls = []
  const client = {
    calls,
    from() {
      const preds = []
      const b = {
        select: () => b,
        eq: (c, v) => (preds.push((r) => r[c] === v), b),
        in: (c, vs) => (preds.push((r) => vs.includes(r[c])), b),
        gte: (c, v) => (preds.push((r) => r[c] != null && Date.parse(r[c]) >= Date.parse(v)), b),
        lte: (c, v) => (preds.push((r) => r[c] != null && Date.parse(r[c]) <= Date.parse(v)), b),
        order: () => b,
        range: (a, z) => (calls.push('range'), Promise.resolve({ data: rows.filter((r) => preds.every((p) => p(r))).slice(a, z + 1), error: null })),
        then: (res, rej) => { calls.push('all'); return Promise.resolve({ data: rows.filter((r) => preds.every((p) => p(r))), error: null }).then(res, rej) },
      }
      return b
    },
  }
  return client
}

const U = 'u'
const rows = [
  { id: 'a', user_id: U, external_source: 'strava', external_id: '1', source: 'strava', start_time: '2026-12-01T07:00:00Z', elapsed_time_s: 3600 },
  { id: 'b', user_id: U, external_source: 'intervals', external_id: 'i9', source: 'intervals', start_time: '2026-12-02T07:00:03Z', elapsed_time_s: 1800 },
  { id: 'c', user_id: U, external_source: 'strava', external_id: '3', source: 'strava', start_time: '2025-01-01T07:00:00Z', elapsed_time_s: 100 },
  { id: 'd', user_id: 'other', external_source: 'strava', external_id: '4', source: 'strava', start_time: '2026-12-02T07:00:00Z', elapsed_time_s: 1800 },
]

test('loadFingerprintsFor returns only rows that can match, and the same decisions as the full history', async () => {
  const listed = [
    { id: '1', start_time: '2026-12-01T07:00:00Z', elapsed_time_s: 3600 }, // known by id
    { id: '2', start_time: '2026-12-02T07:00:00Z', elapsed_time_s: 1800 }, // duplicate of the Intervals copy
    { id: '5', start_time: '2026-12-03T07:00:00Z', elapsed_time_s: 900 }, // new
  ]
  const near = await loadFingerprintsFor(db(rows), U, { source: 'strava', externalIds: listed.map((r) => r.id), startTimes: listed.map((r) => r.start_time) })
  assert.deepEqual(near.map((r) => r.id).sort(), ['a', 'b'])
  const all = await loadExistingActivityFingerprints(db(rows), U)
  assert.deepEqual(selectNewRides(listed, near, 'strava'), selectNewRides(listed, all, 'strava'))
  assert.deepEqual(selectNewRides(listed, near, 'strava').map((r) => r.id), ['5'])

  const cand = { source: 'intervals', externalId: 'x', startTime: '2026-12-01T07:00:04Z', elapsedTimeS: 3602 }
  const one = await loadFingerprintsFor(db(rows), U, { source: 'intervals', externalIds: ['x'], startTimes: [cand.startTime] })
  assert.deepEqual(planImport(cand, one), planImport(cand, all))
  assert.equal(planImport(cand, one).action, 'upgrade')
})

test('loadFingerprintsFor with no candidates reads nothing', async () => {
  const client = db(rows)
  assert.deepEqual(await loadFingerprintsFor(client, U, { source: 'strava' }), [])
  assert.deepEqual(client.calls, [])
})
