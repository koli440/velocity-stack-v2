import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeRiderTerm,
  followButtonLabel,
  formatLastActive,
  formatRideCount,
  mergeRiderPages,
  fetchRidersPage,
  fetchRiderProfile,
  riderName,
  fetchNewestRiders,
  formatJoined,
  formatLastRideShort,
  NEWEST_RIDERS_COUNT,
} from '../riders.js'

test('normalizeRiderTerm enforces the minimum length and trims', () => {
  assert.equal(normalizeRiderTerm('a'), '')
  assert.equal(normalizeRiderTerm('  ab  '), 'ab')
  assert.equal(normalizeRiderTerm(null), '')
  assert.equal(normalizeRiderTerm('x'.repeat(300)).length, 254)
  assert.equal(normalizeRiderTerm(' Ann@Example.com '), 'Ann@Example.com')
})

test('followButtonLabel covers every state', () => {
  assert.equal(followButtonLabel({ follow_status: 'following' }), 'Unfollow')
  assert.equal(followButtonLabel({ follow_status: 'requested' }), 'Requested')
  assert.equal(followButtonLabel({ follow_status: 'none', require_follow_approval: true }), 'Request')
  assert.equal(followButtonLabel({ follow_status: 'none' }), 'Follow')
  assert.equal(followButtonLabel({ follow_status: 'self' }), null)
})

test('formatLastActive', () => {
  const now = new Date('2026-10-14T12:00:00Z')
  assert.equal(formatLastActive(null, now), 'No public rides yet')
  assert.equal(formatLastActive('2026-10-14', now), 'Rode today')
  assert.equal(formatLastActive('2026-10-13', now), 'Rode yesterday')
  assert.equal(formatLastActive('2026-10-09', now), 'Rode 5 days ago')
  assert.equal(formatLastActive('2026-06-01', now), 'Last ride 2026-06-01')
})

test('formatRideCount and riderName', () => {
  assert.equal(formatRideCount(1), '1 public ride')
  assert.equal(formatRideCount(0), '0 public rides')
  assert.equal(riderName({ display_name: 'Bob' }), 'Bob')
  assert.equal(riderName(null), 'Rider')
})

test('mergeRiderPages drops duplicates', () => {
  const merged = mergeRiderPages([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }])
  assert.deepEqual(merged.map((r) => r.id), [1, 2, 3])
})

test('fetchRidersPage requests limit+1 and reports hasMore', async () => {
  let args
  const client = {
    rpc: async (name, a) => {
      args = { name, ...a }
      return { data: [{ id: 1 }, { id: 2 }, { id: 3 }], error: null }
    },
  }
  const res = await fetchRidersPage(client, { term: 'a', botsOnly: true, offset: 4, limit: 2 })
  assert.equal(args.name, 'search_riders')
  assert.deepEqual(
    { t: args.p_term, b: args.p_bots_only, l: args.p_limit, o: args.p_offset },
    { t: '', b: true, l: 3, o: 4 }
  )
  assert.equal(res.riders.length, 2)
  assert.equal(res.hasMore, true)
})

test('fetchRidersPage and fetchRiderProfile surface errors / empty rows', async () => {
  const bad = { rpc: async () => ({ data: null, error: new Error('boom') }) }
  assert.equal((await fetchRidersPage(bad)).error.message, 'boom')
  const none = { rpc: async () => ({ data: [], error: null }) }
  assert.equal((await fetchRiderProfile(none, 'x')).rider, null)
  const one = { rpc: async () => ({ data: [{ id: 'x' }], error: null }) }
  assert.equal((await fetchRiderProfile(one, 'x')).rider.id, 'x')
})

test('fetchNewestRiders calls newest_riders with the grid size', async () => {
  let args
  const client = { rpc: async (name, a) => { args = { name, ...a }; return { data: [{ id: 1 }], error: null } } }
  const res = await fetchNewestRiders(client)
  assert.deepEqual(args, { name: 'newest_riders', p_limit: NEWEST_RIDERS_COUNT })
  assert.equal(NEWEST_RIDERS_COUNT, 6)
  assert.deepEqual(res, { riders: [{ id: 1 }], error: null })
  const bad = await fetchNewestRiders({ rpc: async () => ({ data: null, error: { message: 'x' } }) })
  assert.deepEqual(bad.riders, [])
  assert.ok(bad.error)
})

test('formatJoined', () => {
  const now = new Date('2026-12-10T08:00:00Z')
  assert.equal(formatJoined('2026-12-10T01:00:00Z', now), 'Joined today')
  assert.equal(formatJoined('2026-12-09T23:00:00Z', now), 'Joined yesterday')
  assert.equal(formatJoined('2026-12-05T10:00:00Z', now), 'Joined 5 days ago')
  assert.equal(formatJoined('2026-11-12T10:00:00Z', now), 'Joined 4 weeks ago')
  assert.equal(formatJoined('2026-03-02T10:00:00Z', now), 'Joined Mar 2026')
  assert.equal(formatJoined(null, now), 'New rider')
  assert.equal(formatJoined('nope', now), 'New rider')
})

test('formatLastRideShort', () => {
  const now = new Date('2026-12-10T08:00:00Z')
  assert.equal(formatLastRideShort('2026-12-10', now), 'Today')
  assert.equal(formatLastRideShort('2026-12-09', now), '1 d')
  assert.equal(formatLastRideShort('2026-09-01', now), '3 mo')
  assert.equal(formatLastRideShort('2023-12-01', now), '3 y')
  assert.equal(formatLastRideShort(null, now), '—')
})
