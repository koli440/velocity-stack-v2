// Readiness interpretation of morning checks (docs/morning-check.md). Pure, no I/O.
//
// Per day with a check:
//  * Baseline = checks of the BASELINE_DAYS days before that day (the day itself excluded). It needs at least
//    BASELINE_MIN_ENTRIES checks; before that the status is "building baseline".
//  * HRV: the 7-day rolling average of ln rMSSD (day and the 6 days before, >= ROLLING_MIN values) is compared
//    with the normal range = baseline mean +- BAND_SD x SD of the baseline's daily ln rMSSD.
//  * Flags (at most three):
//      rhr_high      resting HR >= baseline mean + RHR_FLAG_BPM
//      hrv_low/high  7-day HRV average outside the normal range on this day AND the day before (either
//                    direction: a high HRV during heavy load can also mean fatigue)
//      subjective    any of sleep / legs / mood <= LOW_SCORE
//  * Status: 0-1 flags "normal"; 2+ flags "easy day suggested"; 2+ flags on RECOVERY_DAYS consecutive days
//    "consider recovery". Guidance, never a verdict: a single number on a single day decides nothing.

export const BASELINE_DAYS = 60
export const BASELINE_MIN_ENTRIES = 14
export const ROLLING_DAYS = 7
export const ROLLING_MIN = 3
export const BAND_SD = 0.5
export const RHR_FLAG_BPM = 5
export const HRV_FLAG_DAYS = 2
export const LOW_SCORE = 2
export const RECOVERY_DAYS = 3
// Days of history needed before the first day to judge it fully (baseline + rolling + consecutive-day rules).
export const LOOKBACK_DAYS = BASELINE_DAYS + ROLLING_DAYS + RECOVERY_DAYS

export const STATUS_LABELS = Object.freeze({
  building: 'Building baseline',
  normal: 'Normal',
  easy: 'Easy day suggested',
  recovery: 'Consider recovery',
})
export const STATUS_HINTS = Object.freeze({
  building: `Your normal range appears after ${BASELINE_MIN_ENTRIES} morning checks.`,
  normal: 'Nothing unusual. Train as planned and listen to your body.',
  easy: 'Several signals are off today. An easier session may pay off; check how you feel.',
  recovery: 'Signals have been off for several days. Consider a recovery day or talk to your coach.',
})
export const GUIDANCE_NOTE = 'Guidance from your own trends, not a verdict. How you feel matters too.'

const DAY_MS = 86400000
const idx = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS)
const dayOf = (i) => new Date(i * DAY_MS).toISOString().slice(0, 10)
export const addDaysKey = (day, n) => dayOf(idx(day) + n)

const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10)
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000)

function stats(values) {
  const n = values.length
  if (!n) return { n, mean: null, sd: null }
  const mean = values.reduce((a, b) => a + b, 0) / n
  const sd = n > 1 ? Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0
  return { n, mean, sd }
}

const lnOf = (c) => {
  const v = c?.ln_rmssd != null ? Number(c.ln_rmssd) : c?.rmssd_ms != null && Number(c.rmssd_ms) > 0 ? Math.log(Number(c.rmssd_ms)) : null
  return Number.isFinite(v) ? v : null
}
const rhrOf = (c) => {
  const v = c?.resting_hr_bpm != null ? Number(c.resting_hr_bpm) : null
  return Number.isFinite(v) && v > 0 ? v : null
}

/** Index of checks by day number (last row of a day wins). */
function indexChecks(checks) {
  const m = new Map()
  for (const c of checks || []) if (c?.check_date) m.set(idx(c.check_date), c)
  return m
}

function baselineAt(m, i) {
  const ln = []
  const rhr = []
  let entries = 0
  for (let d = i - BASELINE_DAYS; d < i; d++) {
    const c = m.get(d)
    if (!c) continue
    entries++
    const l = lnOf(c)
    if (l != null) ln.push(l)
    const h = rhrOf(c)
    if (h != null) rhr.push(h)
  }
  const s = stats(ln)
  const h = stats(rhr)
  const hrvReady = s.n >= BASELINE_MIN_ENTRIES
  return {
    entries,
    ready: entries >= BASELINE_MIN_ENTRIES,
    hrvReady,
    rhrReady: h.n >= BASELINE_MIN_ENTRIES,
    lnMean: s.mean,
    lnSd: s.sd,
    low: hrvReady ? s.mean - BAND_SD * s.sd : null,
    high: hrvReady ? s.mean + BAND_SD * s.sd : null,
    rhrMean: h.mean,
  }
}

function rollingAt(m, i) {
  const vals = []
  for (let d = i - ROLLING_DAYS + 1; d <= i; d++) {
    const l = lnOf(m.get(d))
    if (l != null) vals.push(l)
  }
  return vals.length >= ROLLING_MIN ? vals.reduce((a, b) => a + b, 0) / vals.length : null
}

function hrvState(m, i) {
  const b = baselineAt(m, i)
  const r = rollingAt(m, i)
  if (!b.hrvReady || r == null) return { state: null, rolling: r, baseline: b }
  return { state: r < b.low ? 'low' : r > b.high ? 'high' : 'in', rolling: r, baseline: b }
}

function flagsAt(m, i) {
  const c = m.get(i)
  const cur = hrvState(m, i)
  const b = cur.baseline
  const flags = []
  const rhr = rhrOf(c)
  const rhrDelta = b.rhrReady && rhr != null ? rhr - b.rhrMean : null
  if (rhrDelta != null && rhrDelta >= RHR_FLAG_BPM) {
    flags.push({ code: 'rhr_high', label: `Resting HR ${Math.round(rhrDelta)} bpm above baseline` })
  }
  if (cur.state === 'low' || cur.state === 'high') {
    let run = 1
    while (run < HRV_FLAG_DAYS) {
      const prev = hrvState(m, i - run).state
      if (prev !== 'low' && prev !== 'high') break
      run++
    }
    if (run >= HRV_FLAG_DAYS) {
      flags.push(cur.state === 'low'
        ? { code: 'hrv_low', label: `HRV 7-day average below your normal range for ${HRV_FLAG_DAYS}+ days` }
        : { code: 'hrv_high', label: `HRV 7-day average above your normal range for ${HRV_FLAG_DAYS}+ days (can also mean fatigue under heavy load)` })
    }
  }
  // Scores can be missing (a WHOOP row before the rider rates the day): only given scores count.
  const low = [['sleep_score', 'sleep'], ['legs_score', 'legs'], ['mood_score', 'mood']].filter(([k]) => c && c[k] != null && Number(c[k]) <= LOW_SCORE).map(([, l]) => l)
  if (low.length) flags.push({ code: 'subjective_low', label: `Low ${low.join(', ')}` })
  return { flags, hrv: cur, rhrDelta }
}

/**
 * Readiness for every day with a check: Map 'YYYY-MM-DD' -> {
 *   status: building|normal|easy|recovery, label, hint, flags: [{ code, label }],
 *   baseline: { entries, needed, ready, hrv_ln_mean, hrv_normal_low, hrv_normal_high, rhr_bpm },
 *   hrv_7d_ln, hrv_7d_state: low|in|high|null, rhr_delta_bpm }
 * Pass enough history (LOOKBACK_DAYS before the first day you show).
 */
export function readinessByDay(checks) {
  const m = indexChecks(checks)
  const days = [...m.keys()].sort((a, b) => a - b)
  const raw = new Map()
  for (const i of days) raw.set(i, flagsAt(m, i))
  const out = new Map()
  for (const i of days) {
    const { flags, hrv, rhrDelta } = raw.get(i)
    const b = hrv.baseline
    let status
    if (!b.ready) status = 'building'
    else if (flags.length < 2) status = 'normal'
    else {
      let run = 1
      while (run < RECOVERY_DAYS) {
        const prev = raw.get(i - run)
        if (!prev || !prev.hrv.baseline.ready || prev.flags.length < 2) break
        run++
      }
      status = run >= RECOVERY_DAYS ? 'recovery' : 'easy'
    }
    out.set(dayOf(i), {
      status,
      label: STATUS_LABELS[status],
      hint: STATUS_HINTS[status],
      flags,
      baseline: baselineView(b),
      hrv_7d_ln: r3(hrv.rolling),
      hrv_7d_state: hrv.state,
      rhr_delta_bpm: r1(rhrDelta),
    })
  }
  return out
}

function baselineView(b) {
  return {
    entries: b.entries,
    needed: BASELINE_MIN_ENTRIES,
    ready: b.ready,
    hrv_ln_mean: r3(b.lnMean),
    hrv_normal_low: r3(b.low),
    hrv_normal_high: r3(b.high),
    rhr_bpm: r1(b.rhrMean),
  }
}

/** Baseline as of `day` (from the checks before it), e.g. for "today" in a summary. */
export function baselineFor(checks, day) {
  return baselineView(baselineAt(indexChecks(checks), idx(day)))
}

/**
 * Daily chart series from `from` to `to` (inclusive): every calendar day, with the 7-day ln rMSSD average,
 * the normal band [low, high], resting HR, the RHR baseline and the three scores (null where missing).
 */
export function trendSeries(checks, from, to) {
  const m = indexChecks(checks)
  const out = []
  const a = idx(from)
  const z = idx(to)
  if (!(z >= a) || z - a > 1000) return out
  for (let i = a; i <= z; i++) {
    const c = m.get(i)
    const b = baselineAt(m, i)
    const r = rollingAt(m, i)
    out.push({
      day: dayOf(i),
      hrv7: r3(r),
      band: b.hrvReady ? [r3(b.low), r3(b.high)] : null,
      lnRmssd: r3(lnOf(c)),
      rmssd: c?.rmssd_ms != null ? Number(c.rmssd_ms) : null,
      rhr: rhrOf(c),
      rhrBase: b.rhrReady ? r1(b.rhrMean) : null,
      sleep: c?.sleep_score != null ? Number(c.sleep_score) : null,
      legs: c?.legs_score != null ? Number(c.legs_score) : null,
      mood: c?.mood_score != null ? Number(c.mood_score) : null,
    })
  }
  return out
}
