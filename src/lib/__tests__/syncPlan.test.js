import test from 'node:test'
import assert from 'node:assert/strict'
import {
  syncWindowStart, selectNewRides, classifySyncError, pickDueConnections, manualCooldownRemaining, describeSyncResult,
} from '../syncPlan.js'
import { syncConnection } from '../server/intervalsSync.js'
import { ImportError } from '../server/importErrors.js'

const now = new Date('2026-10-14T12:00:00Z')

test('syncWindowStart: backfill on first run, cursor minus overlap afterwards', () => {
  assert.equal(syncWindowStart({ lastSyncedAt: null, backfillDays: 30, now }), '2026-09-14')
  assert.equal(syncWindowStart({ lastSyncedAt: null, backfillDays: null, now }), undefined)
  assert.equal(syncWindowStart({ lastSyncedAt: '2026-10-13T10:00:00Z', backfillDays: 30, now }), '2026-10-11')
})

test('selectNewRides drops known external ids and sorts newest first', () => {
  const rides = [
    { id: 'b', start_date_local: '2026-10-02T08:00:00' },
    { id: 'a', start_date_local: '2026-10-01T08:00:00' },
    { id: 'c', start_date_local: '2026-10-03T08:00:00' },
  ]
  const existing = [{ external_source: 'intervals', external_id: 'b' }, { external_source: 'strava', external_id: 'c' }]
  assert.deepEqual(selectNewRides(rides, existing).map((r) => r.id), ['c', 'a'])
})

test('classifySyncError: auth errors are fatal', () => {
  assert.equal(classifySyncError(new ImportError('x', 401)).fatal, true)
  assert.equal(classifySyncError(new ImportError('x', 502)).fatal, false)
})

test('pickDueConnections filters, orders and limits', () => {
  const rows = [
    { id: 1, status: 'active', api_key: 'k', external_athlete_id: 'i1', last_attempt_at: '2026-10-14T11:59:00Z' },
    { id: 2, status: 'active', api_key: 'k', external_athlete_id: 'i2', last_attempt_at: '2026-10-14T11:00:00Z' },
    { id: 3, status: 'active', api_key: 'k', external_athlete_id: 'i3', last_attempt_at: null },
    { id: 4, status: 'error', api_key: 'k', external_athlete_id: 'i4', last_attempt_at: null },
  ]
  assert.deepEqual(pickDueConnections(rows, { now }).map((r) => r.id), [3, 2])
  assert.deepEqual(pickDueConnections(rows, { now, limit: 1 }).map((r) => r.id), [3])
})

test('manualCooldownRemaining', () => {
  assert.equal(manualCooldownRemaining(null, now), 0)
  assert.equal(manualCooldownRemaining('2026-10-14T11:59:30Z', now), 30)
  assert.equal(manualCooldownRemaining('2026-10-14T11:58:00Z', now), 0)
})

test('describeSyncResult', () => {
  assert.equal(describeSyncResult({ imported: 2, skipped: 1, complete: false }), '2 imported, 1 already there (more to come)')
  assert.equal(describeSyncResult({}), 'Up to date')
  assert.equal(describeSyncResult({ error: 'boom' }), 'boom')
  assert.equal(describeSyncResult({ imported: 3, error: 'rate limit' }), '3 imported. rate limit')
})

function fakeService() {
  const calls = []
  return { calls, rpc: async (n, a) => { calls.push([n, a]) }, from: () => ({ select: () => ({ eq: () => Object.assign(Promise.resolve({ data: [], error: null }), { maybeSingle: async () => ({ data: {} }) }) }) }) }
}
const conn = { user_id: 'u', external_athlete_id: 'i1', api_key: 'k', backfill_days: 30, last_synced_at: '2026-10-01T00:00:00Z', backfill_complete: true }

test('syncConnection: imports, caps fetches and keeps a cursor', async () => {
  const svc = fakeService()
  const rides = [1, 2, 3].map((n) => ({ id: String(n), start_date_local: `2026-10-0${n}T08:00:00` }))
  const out = await syncConnection(svc, conn, {
    concurrency: 1,
    now: () => new Date('2026-10-04T00:00:00Z'),
    maxFetches: 2,
    createProvider: () => ({ source: 'intervals', listActivities: async () => rides }),
    importFn: async () => ({ status: 'imported' }),
  })
  assert.equal(out.imported, 2)
  assert.equal(out.complete, false)
  const [, args] = svc.calls[0]
  assert.equal(args.p_synced_at, null) // forward part unfinished: cursor stays
  assert.equal(args.p_error, null)
})

test('syncConnection: 401 is fatal and surfaces as error', async () => {
  const svc = fakeService()
  const out = await syncConnection(svc, conn, {
    createProvider: () => ({ source: 'intervals', listActivities: async () => { throw new ImportError('no', 401) } }),
  })
  assert.equal(out.fatal, true)
  assert.equal(svc.calls[0][1].p_fatal, true)
  assert.ok(svc.calls[0][1].p_error)
})

test('syncConnection: a failing ride does not stop the others', async () => {
  const svc = fakeService()
  const rides = [{ id: '1', start_date_local: '2026-10-01T08:00:00' }, { id: '2', start_date_local: '2026-10-02T08:00:00' }]
  let n = 0
  const out = await syncConnection(svc, conn, {
    createProvider: () => ({ source: 'intervals', listActivities: async () => rides }),
    importFn: async () => { if (n++ === 0) throw new Error('bad fit'); return { status: 'imported' } },
  })
  assert.equal(out.failed, 1)
  assert.equal(out.imported, 1)
  assert.equal(svc.calls[0][1].p_fatal, false)
})

test('pickDueConnections polls riders without recent rides hourly, unless their history import is running', async () => {
  const { pickDueConnections } = await import('../syncPlan.js')
  const now = new Date('2026-12-14T12:00:00Z')
  const ago = (min) => new Date(now.getTime() - min * 60000).toISOString()
  const base = { status: 'active', api_key: 'k', external_athlete_id: 'a', last_synced_at: ago(30), backfill_complete: true }
  const rows = [
    { ...base, id: 'active', user_id: 'u1', last_attempt_at: ago(20) },
    { ...base, id: 'idle-recent', user_id: 'u2', last_attempt_at: ago(20) },
    { ...base, id: 'idle-old', user_id: 'u3', last_attempt_at: ago(70) },
    { ...base, id: 'idle-backfill', user_id: 'u4', last_attempt_at: ago(20), backfill_complete: false },
  ]
  const ids = (opts) => pickDueConnections(rows, { now, ...opts }).map((r) => r.id).sort()
  assert.deepEqual(ids({ activeUserIds: new Set(['u1']) }), ['active', 'idle-backfill', 'idle-old'])
  // Without activity info (webhooks, chains, unknown) everyone keeps the normal interval.
  assert.deepEqual(ids({}), ['active', 'idle-backfill', 'idle-old', 'idle-recent'])
})
