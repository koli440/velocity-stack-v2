import test from 'node:test'
import assert from 'node:assert/strict'
import { computeGymLoad, summarizeHistory, typicalGymHr, repImpliedIntensity, nameKey, GYM_LOAD_CONSTANTS } from './gymLoad.js'

const round2 = (v) => Math.round(v * 100) / 100
const set = (reps, weight_kg, extra = {}) => ({ set_type: 'active', kind: 'working', load_mode: 'weighted', reps, weight_kg, metrics: {}, ...extra })
const rep = (n, w, extra) => Array.from({ length: n }, () => set(w.reps, w.kg, extra))
const priorSquat = (id, kg, reps) => ({ activity_id: id, name: 'Back Squat', sets: [set(reps, kg)] })
const richHistory = summarizeHistory([priorSquat('a', 100, 5), priorSquat('b', 110, 5), priorSquat('c', 120, 3)])

test('nameKey matches the SQL normalisation', () => {
  assert.equal(nameKey('  Back   Squat '), 'back squat')
})

test('summarizeHistory counts distinct sessions and best e1RM, ignores warm-ups', () => {
  const h = summarizeHistory([
    priorSquat('a', 100, 5),
    { activity_id: 'a', name: 'back squat', sets: [set(1, 200, { kind: 'warmup' })] },
    priorSquat('b', 120, 3),
  ])
  assert.equal(h['back squat'].sessions, 2)
  assert.equal(h['back squat'].bestE1rm, 132)
})

test('rep-implied intensity follows Epley', () => {
  assert.ok(Math.abs(repImpliedIntensity(3) - 0.909) < 0.001)
  assert.ok(Math.abs(repImpliedIntensity(10) - 0.75) < 0.001)
})

test('heavy triples with history use history intensity', () => {
  const r = computeGymLoad({ exercises: [{ name: 'Back Squat', sets: rep(5, { reps: 3, kg: 130 }) }], durationS: 1800, history: richHistory })
  assert.equal(r.breakdown[0].source, 'history')
  assert.ok(r.breakdown[0].intensity > 0.85 && r.breakdown[0].intensity < 1.01)
  assert.ok(!r.flags.some((f) => f.startsWith('ceiling_intensity')))
  assert.equal(r.inputsUsed.rpe, false)
})

test('history needs at least 3 prior sessions, else rep ceiling', () => {
  const thin = summarizeHistory([priorSquat('a', 100, 5), priorSquat('b', 110, 5)])
  const r = computeGymLoad({ exercises: [{ name: 'Back Squat', sets: rep(4, { reps: 5, kg: 100 }) }], history: thin })
  assert.equal(r.breakdown[0].source, 'reps')
  assert.ok(r.flags.includes('ceiling_intensity:Back Squat'))
})

test('no history: light high-rep set is lower stress per rep than heavy triples', () => {
  const heavy = computeGymLoad({ exercises: [{ name: 'Press', sets: rep(4, { reps: 3, kg: 80 }) }] })
  const light = computeGymLoad({ exercises: [{ name: 'Press', sets: rep(4, { reps: 15, kg: 30 }) }] })
  assert.ok(heavy.breakdown[0].intensity > light.breakdown[0].intensity)
  assert.ok(light.load > 0)
})

const PROFILE = { squat: { v0: 0.25, slope: 0.65 } }
test('velocity only refines intensity with a per-exercise profile (never a generic table)', () => {
  const sets = rep(5, { reps: 3, kg: 60 }, { metrics: { mean_velocity_ms: 0.9 } })
  const generic = computeGymLoad({ exercises: [{ name: 'Squat', sets }] })
  const plain = computeGymLoad({ exercises: [{ name: 'Squat', sets: rep(5, { reps: 3, kg: 60 }) }] })
  assert.equal(generic.breakdown[0].source, 'reps')
  assert.equal(generic.load, plain.load)
})

test('very high per-side reps are floored instead of following Epley down', () => {
  const r = computeGymLoad({ exercises: [{ name: 'Curl', sets: rep(1, { reps: 60, kg: 10 }) }] })
  assert.equal(r.breakdown[0].intensity, 0.6)
  assert.ok(r.flags.includes('high_rep_floor:Curl'))
})

test('unilateral assumption: reps > 10 or a unilateral name = total over both sides; stress on total reps', () => {
  const lunge = computeGymLoad({ exercises: [{ name: 'Barbell Lunges', sets: [set(16, 40)] }] })
  assert.ok(lunge.flags.includes('assumed_unilateral:Barbell Lunges'))
  assert.equal(lunge.breakdown[0].assumedUnilateral, true)
  assert.equal(lunge.breakdown[0].intensity, round2(repImpliedIntensity(8)))
  assert.equal(lunge.breakdown[0].stress, round2(16 * repImpliedIntensity(8) ** 2))
  const named = computeGymLoad({ exercises: [{ name: 'Bulgarian split squat', sets: [set(8, 40)] }] })
  assert.equal(named.breakdown[0].intensity, round2(repImpliedIntensity(4)))
  const bilateral = computeGymLoad({ exercises: [{ name: 'Squat', sets: [set(8, 40)] }] })
  assert.ok(!bilateral.flags.some((f) => f.startsWith('assumed_unilateral')))
  assert.equal(bilateral.breakdown[0].intensity, round2(repImpliedIntensity(8)))
})

test('fast sets lower the rep ceiling (velocity source); slow sets stay at the ceiling', () => {
  const fast = computeGymLoad({ constants: { velocityProfiles: PROFILE }, exercises: [{ name: 'Squat', sets: rep(5, { reps: 3, kg: 60 }, { metrics: { mean_velocity_ms: 0.9, velocity_loss_pct: 8 } }) }] })
  const slow = computeGymLoad({ constants: { velocityProfiles: PROFILE }, exercises: [{ name: 'Squat', sets: rep(5, { reps: 3, kg: 60 }, { metrics: { mean_velocity_ms: 0.3 } }) }] })
  const plain = computeGymLoad({ exercises: [{ name: 'Squat', sets: rep(5, { reps: 3, kg: 60 }) }] })
  assert.equal(fast.breakdown[0].source, 'velocity')
  assert.ok(fast.breakdown[0].intensity < plain.breakdown[0].intensity)
  assert.ok(fast.breakdown[0].intensity >= plain.breakdown[0].intensity - 0.15 - 1e-9)
  assert.equal(slow.breakdown[0].source, 'reps')
  assert.equal(slow.load, plain.load)
})

test('velocity loss is a flag, not load', () => {
  const a = computeGymLoad({ exercises: [{ name: 'Squat', sets: rep(3, { reps: 5, kg: 80 }, { metrics: { velocity_loss_pct: 35 } }) }] })
  const b = computeGymLoad({ exercises: [{ name: 'Squat', sets: rep(3, { reps: 5, kg: 80 }) }] })
  assert.ok(a.flags.includes('velocity_loss_high:Squat'))
  assert.equal(a.load, b.load)
})

test('warm-ups are excluded', () => {
  const r = computeGymLoad({ exercises: [{ name: 'Squat', sets: [set(5, 40, { kind: 'warmup' }), set(5, 100)] }] })
  assert.equal(r.breakdown[0].workingSets, 1)
})

test('no weights / bodyweight / jumps get fixed low-moderate stress', () => {
  const r = computeGymLoad({ exercises: [
    { name: 'Box Jump', sets: rep(3, { reps: 5, kg: null }) },
    { name: 'Push-up', sets: rep(3, { reps: 10, kg: 20 }, { load_mode: 'bodyweight' }) },
  ] })
  assert.deepEqual(r.breakdown.map((b) => b.source), ['dynamic', 'dynamic'])
  assert.equal(r.breakdown[0].stress, 3 * 5 * 0.25)
  assert.ok(r.flags.includes('dynamic_sets_fixed_stress'))
})

test('typical hard ~60 min strength session lands roughly TSS-comparable (45-75)', () => {
  const ex = ['Squat', 'Deadlift', 'Bench', 'Row', 'Press'].map((name) => ({ name, sets: rep(4, { reps: 6, kg: 80 }) }))
  const r = computeGymLoad({ exercises: ex, durationS: 3600 })
  assert.ok(r.load >= 45 && r.load <= 75, `load ${r.load}`)
})

test('HR multiplier: clamped tie-breaker, skipped without reference or HR', () => {
  const exercises = [{ name: 'Squat', sets: rep(4, { reps: 6, kg: 80 }) }]
  const base = computeGymLoad({ exercises })
  const high = computeGymLoad({ exercises, avgHr: 200, typicalHr: 100 })
  const low = computeGymLoad({ exercises, avgHr: 50, typicalHr: 120 })
  const same = computeGymLoad({ exercises, avgHr: 110, typicalHr: 110 })
  assert.equal(high.inputsUsed.hrMultiplier, 1.12)
  assert.equal(low.inputsUsed.hrMultiplier, 0.88)
  assert.equal(same.load, base.load)
  assert.ok(computeGymLoad({ exercises, avgHr: 120 }).flags.includes('hr_skipped_no_reference'))
  assert.equal(base.inputsUsed.hr, false)
})

test('typicalGymHr needs 3 prior values and returns the median', () => {
  assert.equal(typicalGymHr([100, 110]), null)
  assert.equal(typicalGymHr([100, 140, 110, null]), 110)
})

test('density multiplier is clamped and rest is summed', () => {
  const exercises = [{ name: 'Squat', sets: [set(5, 100, { rest_s: 120 }), { set_type: 'rest', duration_s: 60 }, set(5, 100)] }]
  const dense = computeGymLoad({ exercises, durationS: 300 })
  assert.equal(dense.density.multiplier, 1.15)
  assert.equal(dense.density.restS, 180)
  const sparse = computeGymLoad({ exercises, durationS: 7200 })
  assert.equal(sparse.density.multiplier, 0.85)
})

test('empty or unusable sessions give zero load and a flag', () => {
  const r = computeGymLoad({ exercises: [{ name: 'Squat', sets: [set(null, 100)] }] })
  assert.equal(r.load, 0)
  assert.ok(r.flags.includes('no_working_sets'))
})

const catLunge = { id: 'c-lunge', movement_type: 'strength', unilateral: true, set_fields: ['reps', 'weight'] }
const catBoxJump = { id: 'c-box', movement_type: 'jump', unilateral: false, set_fields: ['reps', 'height', 'weight'] }
const catSquat = { id: 'c-squat', movement_type: 'strength', unilateral: false, set_fields: ['reps', 'weight'] }

test('catalogue unilateral flag replaces the name / reps guess', () => {
  const sets = [set(12, 20), set(12, 20)]
  const guess = computeGymLoad({ exercises: [{ name: 'Zercher thing', sets }] })
  const linked = computeGymLoad({ exercises: [{ name: 'Zercher thing', catalogue: catLunge, sets }] })
  assert.ok(guess.flags.some((f) => f.startsWith('assumed_unilateral')))
  assert.ok(!linked.flags.some((f) => f.startsWith('assumed_unilateral')))
  assert.equal(linked.breakdown[0].unilateral, true)
  assert.equal(linked.breakdown[0].catalogue_id, 'c-lunge')
  // 12 reps with a bilateral exercise has a higher rep ceiling than 6 per side
  const bilateral = computeGymLoad({ exercises: [{ name: 'Zercher thing', catalogue: catSquat, sets }] })
  assert.ok(bilateral.breakdown[0].intensity < linked.breakdown[0].intensity)
})

test('a strength exercise with a jump-like name is not treated as dynamic when linked', () => {
  const r = computeGymLoad({ exercises: [{ name: 'Jump squat hold', catalogue: catSquat, sets: [set(5, 100)] }] })
  assert.notEqual(r.breakdown[0].source, 'dynamic')
})

test('box jump height scales the dynamic stress, added weight is not flagged as ignored', () => {
  const run = (h) => computeGymLoad({ exercises: [{ name: 'Box jump', catalogue: catBoxJump, sets: [set(5, null, { metrics: h ? { height_cm: h } : {} })] }] })
  const none = run(null), low = run(30), high = run(80)
  assert.ok(low.breakdown[0].stress < none.breakdown[0].stress)
  assert.ok(high.breakdown[0].stress > none.breakdown[0].stress)
  assert.equal(high.inputsUsed.height, true)
  const withKg = computeGymLoad({ exercises: [{ name: 'Box jump', catalogue: catBoxJump, sets: [set(5, 10, { metrics: { height_cm: 60 } })] }] })
  assert.ok(!withKg.flags.some((f) => f.startsWith('dynamic_with_weight')))
})

test('history is shared across aliases through the catalogue id', () => {
  const hist = summarizeHistory([
    { activity_id: 'a', name: 'Legpress', catalogue_id: 'c-lp', sets: [set(5, 200)] },
    { activity_id: 'b', name: 'Leg press', catalogue_id: 'c-lp', sets: [set(3, 220)] },
    { activity_id: 'c', name: 'LP', catalogue_id: 'c-lp', sets: [set(3, 230)] },
  ])
  assert.equal(hist['c:c-lp'].sessions, 3)
  const r = computeGymLoad({ exercises: [{ name: 'LEG  PRESS', catalogue_id: 'c-lp', catalogue: { id: 'c-lp', movement_type: 'strength', unilateral: false }, sets: [set(5, 200)] }], history: hist })
  assert.equal(r.breakdown[0].source, 'history')
})

test('bodyweight sets with a known body weight: added load raises intensity, assistance lowers it, plain sets stay', () => {
  const bw = (reps, w, mode = 'bodyweight') => ({ set_type: 'active', kind: 'working', reps, weight_kg: w ?? null, load_mode: mode })
  const run = (sets, bodyKg, name = 'Dřep s vestou') => computeGymLoad({ exercises: [{ name, sets }], bodyKg }).breakdown[0]
  // Without a body weight: unchanged (fixed dynamic intensity).
  assert.equal(run([bw(10, 14)], null).source, 'dynamic')
  // 79 kg + 14 kg vest: 0.5 x 93 / 79 = 0.59.
  const vest = run([bw(10, 14)], 79)
  assert.equal(vest.source, 'bodyweight')
  assert.equal(vest.intensity, 0.59)
  assert.equal(run([bw(10)], 79).intensity, 0.5)
  assert.equal(run([bw(5, 20, 'assisted')], 80, 'Pull-up').intensity, 0.38)
  // Jumps keep their fixed value.
  assert.equal(run([bw(6, 10)], 79, 'Výskoky na bednu').source, 'dynamic')
  // A heavy vest is capped.
  assert.equal(run([bw(5, 80)], 79).intensity, GYM_LOAD_CONSTANTS.BODYWEIGHT_INTENSITY_MAX)
})
