import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPowerBasis } from '../pushPower.js'
import { buildZwiftWorkout, buildZwiftBundle, canExportToZwift, zwiftFileName, xmlEscape, normalizeZwiftMode } from '../zwiftWorkout.js'

const basis = buildPowerBasis({ ftp: 300, lt: { lt1Power: 220, lt2Power: 290 } })
const wk = (dsl, over = {}) => ({ id: 'w1', workout_date: '2026-12-02', discipline: 'ride', title: 'Threshold', description: '', structure_dsl: dsl, structure_manifest: null, ...over })

test('work/recovery repeat becomes IntervalsT with warm-up and cool-down ramps', () => {
  const r = buildZwiftWorkout(wk('warmup 15min\n4x\nwork 8min @ 95-105%FTP\nrecovery 4min @ <55%FTP\ncooldown 10min'), { basis })
  assert.equal(r.error, null)
  assert.match(r.xml, /<Warmup Duration="900" PowerLow="0.45" PowerHigh="0.7"\/>/)
  assert.match(r.xml, /<IntervalsT Repeat="4" OnDuration="480" OffDuration="240" OnPower="1" OffPower="0.55"\/>/)
  assert.match(r.xml, /<Cooldown Duration="600"/)
  assert.equal(r.seconds, 900 + 4 * 720 + 600)
  assert.doesNotMatch(r.xml, /ftpOverride/)
})

test('%LT2, zones and watts are converted through the rider thresholds to fractions of FTP', () => {
  const r = buildZwiftWorkout(wk('work 3min @ 100-110%LT2\nwork 1min @ 270-330W'), { basis })
  assert.match(r.xml, /<SteadyState Duration="180" Power="1.015"\/>/) // 290 W * 1.05 / 300
  assert.match(r.xml, /<SteadyState Duration="60" Power="1"\/>/)
})

test('watts mode pins the Velocity Stack FTP with ftpOverride', () => {
  const r = buildZwiftWorkout(wk('work 10min @ 90%FTP'), { basis, mode: 'watts' })
  assert.match(r.xml, /<ftpOverride>300<\/ftpOverride>/)
  assert.match(r.xml, /Power="0.9"/)
})

test('watts mode without an FTP is refused', () => {
  const r = buildZwiftWorkout(wk('work 10min @ 90%FTP'), { mode: 'watts' })
  assert.equal(r.xml, null)
  assert.match(r.error, /FTP/)
})

test('%FTP bands export without any thresholds; LT bands need them', () => {
  const r = buildZwiftWorkout(wk('work 10min @ 90%FTP\nwork 5min @ 100-110%LT2'))
  assert.match(r.xml, /Power="0.9"/)
  assert.match(r.xml, /<FreeRide Duration="300"\/>/)
  assert.ok(r.warnings.some((w) => /FTP/.test(w)))
})

test('distance steps are left out and heart-rate steps become free rides, with warnings', () => {
  const r = buildZwiftWorkout(wk('work 500m @ best speed\nwork 10min @ 140-150bpm'), { basis })
  assert.match(r.xml, /<FreeRide Duration="600"\/>/)
  assert.ok(r.warnings.some((w) => /Distance/.test(w)))
  assert.ok(r.warnings.some((w) => /Heart-rate/.test(w)))
})

test('workouts without steps, fixed patterns and gym sessions cannot be exported', () => {
  assert.match(buildZwiftWorkout(wk('')).error, /no interval structure/)
  assert.match(buildZwiftWorkout(wk(null, { structure_manifest: { pattern: 'flying_lap' } })).error, /flying lap/)
  assert.match(buildZwiftWorkout(wk('work 10min @ 90%FTP', { discipline: 'gym' })).error, /ride and track/)
})

test('text is escaped and file names are safe', () => {
  const r = buildZwiftWorkout(wk('work 10min @ 90%FTP', { title: 'A & B <C>', description: 'Go "hard"' }))
  assert.match(r.xml, /<name>A &amp; B &lt;C&gt;<\/name>/)
  assert.match(r.xml, /<description>Go &quot;hard&quot;<\/description>/)
  assert.equal(zwiftFileName({ workout_date: '2026-12-02', title: 'VO2: 5x3/3' }), '2026-12-02 VO2 5x3 3.zwo')
  assert.equal(xmlEscape('a\u0001b'), 'ab')
  assert.equal(normalizeZwiftMode('nope'), 'pct_ftp')
})

test('bulk export skips skipped, gym and unstructured workouts and keeps same-named files apart', () => {
  const bundle = { ftpHistory: [{ effective_from: '2026-01-01', ftp_w: 300 }], ltHistory: [], zoneHistory: [] }
  const list = [
    wk('work 10min @ 90%FTP', { id: 'a' }),
    wk('work 5min @ 100%FTP', { id: 'b' }),
    wk('work 5min @ 100%FTP', { id: 'c', status: 'skipped' }),
    wk('', { id: 'd' }),
    wk('work 5min @ 100%FTP', { id: 'e', discipline: 'gym' }),
  ]
  const r = buildZwiftBundle(list, { bundle, mode: 'watts' })
  assert.deepEqual(r.files.map((f) => f.name), ['2026-12-02 Threshold.zwo', '2026-12-02 Threshold (2).zwo'])
  assert.match(r.files[0].xml, /<ftpOverride>300<\/ftpOverride>/)
  assert.equal(r.skipped.length, 0)
  assert.equal(canExportToZwift(list[3]), false)
})
