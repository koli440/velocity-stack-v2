// src/lib/sustainedCurves.js
//
// "Sustained" curves (the v1 model): for every value bucket X of a metric (watts, rpm, km/h, ...),
// the LONGEST CONTINUOUS time the rider stayed at or above X. Unlike the durational curves
// (best rolling AVERAGE per fixed duration, see computeDurationalCurve in streamAnalysis.js) this
// never mixes high and low seconds into one number: "300 W: 6:20" means 6:20 spent at >= 300 W.
//
// Dropouts: a run may contain a few seconds below X (coasting blip, missing sample), as long as
// all of them together are at most SUSTAINED_GRACE_FRACTION of the run's length. So the grace
// scales with the interval: 1% allows 3 s in 5 min, 6 s in 10 min and none under 100 s.
// A run always starts and ends on a second at or above X.
//
// Streams are per-sample arrays and, like the durational curves, 1 sample is taken as 1 second.
// Stored shape (activities.sustained_curves): { Power: { "300": 380, "310": 211, ... }, Cadence: {...} }
// with the bucket threshold as key and the longest run in seconds as value.

export const SUSTAINED_GRACE_FRACTION = 0.01

/** Bucket width per metric (value units). */
export const SUSTAINED_BUCKETS = Object.freeze({
  Power: 10, // W
  Cadence: 5, // rpm
  Speed: 1, // km/h
  Torque: 5, // Nm
  HeartRate: 5, // bpm
})

/** time_series key per metric. */
export const SUSTAINED_STREAMS = Object.freeze({
  Power: 'watts',
  Cadence: 'cadence',
  Speed: 'speed',
  Torque: 'torque',
  HeartRate: 'heartrate',
})

// Integer arithmetic: the grace fraction in per-mille, so window sums compare exactly.
const SCALE = 1000

/**
 * Longest run (seconds) at or above `threshold`, allowing dropouts that add up to at most
 * `grace` (fraction) of the run's length. Missing/non-numeric samples count as dropouts.
 */
export function longestSustained(stream, threshold, grace = SUSTAINED_GRACE_FRACTION) {
  if (!Array.isArray(stream) || stream.length === 0) return 0
  const n = stream.length
  const g = Math.max(0, Math.min(SCALE - 1, Math.round(grace * SCALE)))

  // Window [i, j) is valid when dropouts <= grace * length, i.e. sum(w) <= 0 with
  // w = SCALE for a dropout second and 0 otherwise, minus g for every second.
  // Prefix sums P; longest valid window = max (j - i) with P[j] <= P[i], i < j.
  const above = new Uint8Array(n)
  const P = new Float64Array(n + 1)
  for (let k = 0; k < n; k++) {
    const v = stream[k]
    above[k] = typeof v === 'number' && v >= threshold ? 1 : 0
    P[k + 1] = P[k] + (above[k] ? 0 : SCALE) - g
  }
  // Only windows that start and end on a second at or above the threshold count:
  // leftMax[k] = max P[i] over starts i <= k (above[i]), rightMin[k] = min P[j] over ends j >= k (above[j - 1]).
  const leftMax = new Float64Array(n + 1)
  let run = -Infinity
  for (let k = 0; k <= n; k++) {
    if (k < n && above[k] && P[k] > run) run = P[k]
    leftMax[k] = run
  }
  const rightMin = new Float64Array(n + 1)
  run = Infinity
  for (let k = n; k >= 0; k--) {
    if (k > 0 && above[k - 1] && P[k] < run) run = P[k]
    rightMin[k] = run
  }

  // Two pointers over the monotone envelopes ("maximum width ramp").
  let best = 0
  let i = 0
  let j = 0
  while (i <= n && j <= n) {
    if (rightMin[j] <= leftMax[i]) {
      if (j - i > best) best = j - i
      j++
    } else {
      i++
    }
  }
  return best
}

/** { [threshold]: seconds } for one stream, from the first bucket up to the stream's maximum. */
export function computeSustainedCurve(stream, step, grace = SUSTAINED_GRACE_FRACTION) {
  if (!Array.isArray(stream) || stream.length === 0 || !(step > 0)) return null
  let max = -Infinity
  for (const v of stream) if (typeof v === 'number' && v > max) max = v
  if (!(max >= step)) return null
  const curve = {}
  // Longest time at >= X never grows with X, so stop at the first empty bucket.
  for (let x = step; x <= max; x = Math.round((x + step) * 1000) / 1000) {
    const secs = longestSustained(stream, x, grace)
    if (secs <= 0) break
    curve[String(x)] = secs
  }
  return Object.keys(curve).length ? curve : null
}

/** All metrics of an activity's time_series. Returns {} when there is nothing to compute. */
export function computeSustainedCurves(timeSeries, grace = SUSTAINED_GRACE_FRACTION) {
  const out = {}
  if (!timeSeries || typeof timeSeries !== 'object') return out
  for (const [metric, key] of Object.entries(SUSTAINED_STREAMS)) {
    const curve = computeSustainedCurve(timeSeries[key], SUSTAINED_BUCKETS[metric], grace)
    if (curve) out[metric] = curve
  }
  return out
}

/** Sorted chart points [{ value, seconds }] from a stored curve (keys are thresholds). */
export function sustainedPoints(curve) {
  if (!curve || typeof curve !== 'object') return []
  return Object.entries(curve)
    .map(([k, v]) => ({ value: Number(k), seconds: Number(v) }))
    .filter((p) => Number.isFinite(p.value) && Number.isFinite(p.seconds) && p.seconds > 0)
    .sort((a, b) => a.value - b.value)
}

/** "45 s", "6:20", "1:02:05" */
export function formatSustained(seconds) {
  const s = Math.round(Number(seconds) || 0)
  if (s < 60) return `${s} s`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/**
 * The same curve turned round for a chart with time on X and the value on Y (like the durational
 * curves): for each held time t, the highest bucket held for at least t seconds. Returns the
 * corner points of that staircase, ascending by seconds (value strictly falling).
 * @param {{ value: number, seconds: number }[]} points - from sustainedPoints() (extra fields are kept)
 */
export function sustainedByDuration(points) {
  const front = []
  const sorted = [...(points || [])]
    .filter((p) => Number.isFinite(p?.value) && Number(p?.seconds) > 0)
    .sort((a, b) => b.seconds - a.seconds || b.value - a.value)
  for (const p of sorted) {
    // Walking from the longest time down: keep a point only if it beats every longer one.
    if (front.length && p.value <= front[front.length - 1].value) continue
    front.push(p)
  }
  return front.reverse()
}

/** Highest value held for at least `seconds` on a sustainedByDuration() staircase (null past its end). */
export function sustainedValueAt(front, seconds) {
  for (const p of front || []) if (p.seconds >= seconds) return p
  return null
}

/** Compact time tick for the log axis: 30s, 5m, 1h, 1h30. */
export function formatDurationTick(seconds) {
  const s = Math.round(Number(seconds) || 0)
  if (s < 60) return `${s}s`
  if (s < 3600) return s % 60 ? formatSustained(s) : `${s / 60}m`
  const h = Math.floor(s / 3600)
  const m = Math.round((s % 3600) / 60)
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`
}
