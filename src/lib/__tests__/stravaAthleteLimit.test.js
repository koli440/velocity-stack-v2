import test from 'node:test'
import assert from 'node:assert/strict'
import { exchangeCode, isAthleteLimit } from '../server/stravaProvider.js'

const LIMIT_BODY = {
  message: 'Limit of connected athletes exceeded',
  errors: [{ resource: 'Athlete', field: 'access_token', code: 'limit of connected athletes exceeded' }],
}

test('isAthleteLimit recognises Strava athlete capacity errors only', () => {
  assert.equal(isAthleteLimit(403, LIMIT_BODY), true)
  assert.equal(isAthleteLimit(403, { message: 'Authorization Error' }), false)
  assert.equal(isAthleteLimit(200, LIMIT_BODY), false)
  assert.equal(isAthleteLimit(403, null), false)
})

test('exchangeCode throws StravaAthleteLimitError when Strava is at capacity', async () => {
  process.env.STRAVA_CLIENT_ID ||= 'id'
  process.env.STRAVA_CLIENT_SECRET ||= 'secret'
  const fetchImpl = async () => new Response(JSON.stringify(LIMIT_BODY), { status: 403, headers: { 'Content-Type': 'application/json' } })
  await assert.rejects(() => exchangeCode('code', { fetchImpl }), (err) => err.name === 'StravaAthleteLimitError')
})
