// Critical Power (CP) and W′ estimate, 2-parameter model (docs/critical-power.md).
//
// Pure functions only: callers hand in the athlete's mean-maximal power points (best average power per
// duration, from activities.curves_data.Power), the profile FTP, an optional recent "CP 3 + 12 min" test
// and an optional manual (coach) value. The result always says where the number comes from and how far it
// can be trusted; when the data cannot support an estimate it says so instead of inventing one.
//
// Model: work-time linear regression W = CP·t + W′ (slope CP in watts, intercept W′ in joules). The
// power / inverse-time form P = W′/t + CP is fitted too, for comparison only.

export const CP_DEFAULT_DAYS = 90
export const CP_MAX_DAYS = 365
export const CP_TEST_DAYS = 42 // a CP test done in the last 6 weeks wins over the MMP fit
export const CP_STALE_DAYS = 60
export const CP_FIT_MIN_SEC = 120
export const CP_FIT_MAX_SEC = 1200
export const CP_SHORT_MAX_SEC = 300 // a point at or below 5 min is required
export const CP_LONG_MIN_SEC = 720 // a point at or above 12 min is required
export const W_PRIME_MIN_J = 8000
export const W_PRIME_MAX_J = 35000
export const CP_FTP_TOLERANCE = 0.08
export const CP_MIN_R2 = 0.98
export const CP_FROM_FTP_FACTOR = 1.02

export const CP_TEST_SLUG = 'sys_test_cp_3_12'
export const CP_TEST_NAME = 'CP test 3 + 12 min'
export const CP_TEST_SHORT_SEC = 180
export const CP_TEST_LONG_SEC = 720

export const CP_CONFIDENCE = Object.freeze(['high', 'medium', 'low', 'insufficient'])
export const CP_SOURCES = Object.freeze(['fit', 'test', 'manual', 'ftp_fallback'])
export const CP_CONFIDENCE_LABELS = Object.freeze({ high: 'High', medium: 'Medium', low: 'Low', insufficient: 'Not enough data' })
export const CP_SOURCE_LABELS = Object.freeze({
  fit: 'Fit of best efforts',
  test: 'CP test 3 + 12 min',
  manual: 'Set manually',
  ftp_fallback: 'Estimate from FTP',
})

const DAY_MS = 86400000

const num = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}
const round = (v, digits = 0) => {
  const f = 10 ** digits
  return Math.round(v * f) / f
}
const dayOf = (v) => {
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}
const kj = (j) => `${(j / 1000).toFixed(1)} kJ`
const durationLabel = (sec) => (sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`)

/** Curve key ('30s', '3m', '1h') -> seconds, or null. */
export function curveKeySeconds(key) {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(String(key || '').trim())
  if (!m) return null
  const n = Number(m[1])
  return Math.round(n * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1))
}

/**
 * Where an activity's power came from, as far as the stored data tells: the import route (Garmin, Wahoo,
 * Strava, Intervals.icu, partner app, file upload) plus indoor (trainer / virtual) vs outdoor. Activities
 * carry no power-meter id, so this is the best available proxy for "a different power meter".
 */
export function powerSourceKey(activity) {
  if (!activity) return 'unknown'
  const ext = typeof activity.external_source === 'string' && activity.external_source.startsWith('partner:') ? activity.external_source : null
  const route = activity.import_source || ext || activity.source || 'upload'
  const indoor = ['indoor', 'virtual'].includes(activity.ride_type) ? 'indoor' : 'outdoor'
  return `${route}|${indoor}`
}

const ROUTE_LABELS = { strava: 'Strava', garmin: 'Garmin', wahoo: 'Wahoo', intervals: 'Intervals.icu', upload: 'file upload' }
export function powerSourceLabel(key) {
  const [route, place] = String(key || 'unknown|outdoor').split('|')
  const name = route.startsWith('partner:') ? route.slice('partner:'.length) : ROUTE_LABELS[route] || route
  return `${name} ${place === 'indoor' ? 'indoor' : 'outdoor'}`
}

const isRide = (a) => a?.activity_type == null || a.activity_type === '' || a.activity_type === 'ride'

/**
 * Best power per duration in the fit range (2-20 min) over rides in the window.
 * @param {Array<{id, title?, activity_date, activity_type?, ride_type?, source?, import_source?, external_source?, power: Record<string, number>}>} activities
 * @returns {Array<{duration_s, power_w, activity_id, activity_title, activity_date, power_source}>} sorted by duration
 */
export function mmpPoints(activities, { now = new Date(), days = CP_DEFAULT_DAYS } = {}) {
  const end = new Date(now).getTime()
  const start = end - days * DAY_MS
  const best = new Map()
  for (const a of activities || []) {
    if (!a || !isRide(a) || !a.power || typeof a.power !== 'object') continue
    const t = new Date(a.activity_date).getTime()
    if (!Number.isFinite(t) || t < start || t > end) continue
    for (const [key, raw] of Object.entries(a.power)) {
      const sec = curveKeySeconds(key)
      const p = num(raw)
      if (sec == null || sec < CP_FIT_MIN_SEC || sec > CP_FIT_MAX_SEC || p == null || p <= 0) continue
      const cur = best.get(sec)
      if (!cur || p > cur.power_w || (p === cur.power_w && t < Date.parse(cur.activity_date))) {
        best.set(sec, {
          duration_s: sec,
          power_w: round(p, 1),
          activity_id: a.id ?? null,
          activity_title: a.title ?? null,
          activity_date: new Date(t).toISOString(),
          power_source: powerSourceKey(a),
        })
      }
    }
  }
  return [...best.values()].sort((x, y) => x.duration_s - y.duration_s)
}

function linreg(xs, ys) {
  const n = xs.length
  const mx = xs.reduce((s, v) => s + v, 0) / n
  const my = ys.reduce((s, v) => s + v, 0) / n
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2
    sxy += (xs[i] - mx) * (ys[i] - my)
    syy += (ys[i] - my) ** 2
  }
  if (sxx === 0) return null
  const slope = sxy / sxx
  const intercept = my - slope * mx
  let ssRes = 0
  for (let i = 0; i < n; i++) ssRes += (ys[i] - (intercept + slope * xs[i])) ** 2
  const r2 = syy === 0 ? 1 : 1 - ssRes / syy
  return { slope, intercept, r2 }
}

/** Work-time fit W = CP·t + W′ over { duration_s, power_w } points (needs 2+ distinct durations). */
export function fitWorkTime(points) {
  const pts = (points || []).filter((p) => num(p?.duration_s) > 0 && num(p?.power_w) > 0)
  if (pts.length < 2) return null
  const r = linreg(pts.map((p) => p.duration_s), pts.map((p) => p.power_w * p.duration_s))
  if (!r) return null
  return { cp_w: r.slope, w_prime_j: r.intercept, r2: r.r2, n: pts.length }
}

/** Comparison fit P = W′/t + CP (regression of power on 1/t). */
export function fitPowerInverse(points) {
  const pts = (points || []).filter((p) => num(p?.duration_s) > 0 && num(p?.power_w) > 0)
  if (pts.length < 2) return null
  const r = linreg(pts.map((p) => 1 / p.duration_s), pts.map((p) => p.power_w))
  if (!r) return null
  return { cp_w: r.intercept, w_prime_j: r.slope, r2: r.r2, n: pts.length }
}

/** CP and W′ from two all-out efforts (the 3 + 12 min test). */
export function twoPointCp(shortW, shortSec, longW, longSec) {
  const ps = num(shortW)
  const pl = num(longW)
  if (ps == null || pl == null || !(shortSec > 0) || !(longSec > shortSec)) return null
  const cp = (pl * longSec - ps * shortSec) / (longSec - shortSec)
  return { cp_w: cp, w_prime_j: (ps - cp) * shortSec }
}

function bestWindow(watts, len, exclude = null) {
  const n = watts.length
  if (n < len) return null
  let sum = 0
  for (let i = 0; i < len; i++) sum += num(watts[i]) ?? 0
  let best = null
  for (let i = 0; i + len <= n; i++) {
    if (i > 0) sum += (num(watts[i + len - 1]) ?? 0) - (num(watts[i - 1]) ?? 0)
    const overlaps = exclude && i < exclude.end && i + len > exclude.start
    if (!overlaps && (!best || sum > best.sum)) best = { start: i, end: i + len, sum }
  }
  return best ? { start: best.start, end: best.end, avg: best.sum / len } : null
}

/**
 * The 3 + 12 min test from a ~1 Hz power stream: best 12 min, then the best 3 min that does not overlap it.
 * Returns { short_w, long_w, cp_w, w_prime_j } or null when the stream cannot hold the test.
 */
export function cpTestFromStream(watts) {
  if (!Array.isArray(watts) || watts.length < CP_TEST_SHORT_SEC + CP_TEST_LONG_SEC) return null
  const long = bestWindow(watts, CP_TEST_LONG_SEC)
  if (!long) return null
  const short = bestWindow(watts, CP_TEST_SHORT_SEC, long)
  if (!short) return null
  const fit = twoPointCp(short.avg, CP_TEST_SHORT_SEC, long.avg, CP_TEST_LONG_SEC)
  if (!fit || !(short.avg > long.avg) || !(fit.cp_w > 0)) return null
  return { short_w: round(short.avg, 1), long_w: round(long.avg, 1), cp_w: fit.cp_w, w_prime_j: fit.w_prime_j }
}

const warning = (code, message) => ({ code, message })

function wPrimeWarnings(wPrime, { test = false } = {}) {
  if (wPrime < W_PRIME_MIN_J) {
    return [warning('w_prime_low', test
      ? `The 3 min effort was probably not all-out: W′ comes out at only ${kj(wPrime)} (plausible ${W_PRIME_MIN_J / 1000}-${W_PRIME_MAX_J / 1000} kJ).`
      : `Short efforts were probably not maximal: W′ comes out at only ${kj(wPrime)} (plausible ${W_PRIME_MIN_J / 1000}-${W_PRIME_MAX_J / 1000} kJ).`)]
  }
  if (wPrime > W_PRIME_MAX_J) {
    return [warning('w_prime_high', test
      ? `The 12 min effort was probably not all-out: W′ comes out at ${kj(wPrime)} (plausible ${W_PRIME_MIN_J / 1000}-${W_PRIME_MAX_J / 1000} kJ).`
      : `Longer efforts were probably not maximal: W′ comes out at ${kj(wPrime)} (plausible ${W_PRIME_MIN_J / 1000}-${W_PRIME_MAX_J / 1000} kJ).`)]
  }
  return []
}

const TEST_ADVICE = `Do the "${CP_TEST_NAME}" test (20 min warm-up, 3 min all-out, 30 min easy, 12 min all-out, cool-down) for a reliable CP and W′.`

/**
 * The CP / W′ estimate.
 * @param {object} input
 * @param {Array} input.points - mmpPoints() output
 * @param {number|null} input.ftpW - profile FTP today
 * @param {{activity_id, activity_date, short_w, long_w}|null} input.test - newest CP test in the last 6 weeks
 * @param {{cp_w, w_prime_j, effective_from, set_by_coach?}|null} input.manual - manual value (wins)
 * @param {Date|string} [input.now]
 * @param {number} [input.days] - MMP window, echoed in the result
 */
export function estimateCp({ points = [], ftpW = null, test = null, manual = null, now = new Date(), days = CP_DEFAULT_DAYS } = {}) {
  const nowMs = new Date(now).getTime()
  const ftp = num(ftpW) > 0 ? num(ftpW) : null
  const pts = (points || []).filter((p) => num(p?.duration_s) >= CP_FIT_MIN_SEC && num(p?.duration_s) <= CP_FIT_MAX_SEC && num(p?.power_w) > 0)
  const wt = fitWorkTime(pts)
  const pi = fitPowerInverse(pts)
  const fit = wt
    ? {
        cp_w: round(wt.cp_w),
        w_prime_j: round(wt.w_prime_j),
        r2: round(wt.r2, 4),
        power_inverse: pi ? { cp_w: round(pi.cp_w), w_prime_j: round(pi.w_prime_j), r2: round(pi.r2, 4) } : null,
      }
    : null

  const base = {
    days,
    computed_at: new Date(nowMs).toISOString(),
    ftp_w: ftp,
    point_count: pts.length,
    points: pts,
    fit,
    test: null,
    manual: null,
    r2: fit ? fit.r2 : null,
  }

  // 1. A recent CP test wins over the fit.
  let testView = null
  if (test && num(test.short_w) && num(test.long_w)) {
    const t = twoPointCp(test.short_w, CP_TEST_SHORT_SEC, test.long_w, CP_TEST_LONG_SEC)
    const age = (nowMs - new Date(test.activity_date).getTime()) / DAY_MS
    if (t && t.cp_w > 0 && test.short_w > test.long_w && age >= 0 && age <= CP_TEST_DAYS) {
      testView = {
        activity_id: test.activity_id ?? null,
        activity_title: test.activity_title ?? null,
        activity_date: test.activity_date,
        short_w: round(test.short_w, 1),
        long_w: round(test.long_w, 1),
        cp_w: round(t.cp_w),
        w_prime_j: round(t.w_prime_j),
      }
    }
  }

  let auto
  if (testView) {
    const warnings = wPrimeWarnings(testView.w_prime_j, { test: true })
    auto = {
      ...base,
      test: testView,
      source: 'test',
      cp_w: testView.cp_w,
      w_prime_j: testView.w_prime_j,
      confidence: warnings.length ? 'low' : 'high',
      warnings,
      reasons: [`From the ${CP_TEST_NAME} on ${dayOf(testView.activity_date)} (3 min ${round(testView.short_w)} W, 12 min ${round(testView.long_w)} W).`],
    }
  } else {
    // 2. Sufficiency of the best-effort fit.
    const insufficient = []
    if (pts.length < 3) insufficient.push(warning('too_few_points', `Only ${pts.length} best effort${pts.length === 1 ? '' : 's'} between 2 and 20 min in the last ${days} days (3 needed).`))
    if (!pts.some((p) => p.duration_s <= CP_SHORT_MAX_SEC)) insufficient.push(warning('no_short_point', 'No hard effort of 5 min or shorter in the window.'))
    if (!pts.some((p) => p.duration_s >= CP_LONG_MIN_SEC)) insufficient.push(warning('no_long_point', 'No hard effort of 12 min or longer in the window.'))

    if (insufficient.length || !fit || !(fit.cp_w > 0)) {
      if (!insufficient.length) insufficient.push(warning('no_fit', 'The best efforts do not give a usable fit.'))
      const fallback = ftp ? round(ftp * CP_FROM_FTP_FACTOR) : null
      auto = {
        ...base,
        source: fallback ? 'ftp_fallback' : null,
        cp_w: fallback,
        w_prime_j: null,
        confidence: 'insufficient',
        warnings: insufficient,
        reasons: fallback
          ? [`Estimate from FTP: ${ftp} W x ${CP_FROM_FTP_FACTOR} = ${fallback} W. W′ is unknown (it cannot be derived from thresholds).`]
          : ['No CP: not enough best efforts and no FTP in the profile. W′ is unknown.'],
      }
    } else {
      // 3. Plausibility of the fit.
      const warnings = [...wPrimeWarnings(fit.w_prime_j)]
      if (ftp) {
        const diff = fit.cp_w / ftp - 1
        if (Math.abs(diff) > CP_FTP_TOLERANCE) {
          warnings.push(warning('cp_vs_ftp', `CP ${fit.cp_w} W differs from the profile FTP ${ftp} W by ${diff > 0 ? '+' : ''}${round(diff * 100)}% (more than ±${CP_FTP_TOLERANCE * 100}%).`))
        }
      }
      const sources = [...new Set(pts.map((p) => p.power_source).filter(Boolean))]
      if (sources.length > 1) {
        warnings.push(warning('mixed_sources', `The best efforts come from different power sources (${sources.map(powerSourceLabel).join(', ')}); power meters and trainers can disagree.`))
      }
      const stale = pts.filter((p) => (nowMs - new Date(p.activity_date).getTime()) / DAY_MS > CP_STALE_DAYS)
      if (stale.length) {
        warnings.push(warning('stale_points', `Best efforts older than ${CP_STALE_DAYS} days (${stale.map((p) => `${durationLabel(p.duration_s)} from ${dayOf(p.activity_date)}`).join(', ')}); current form may differ.`))
      }
      if (fit.r2 < CP_MIN_R2) {
        warnings.push(warning('low_r2', `The best efforts fit the model poorly (R² ${fit.r2.toFixed(3)} < ${CP_MIN_R2}).`))
      }
      const confidence = warnings.length ? 'low' : pts.length >= 4 ? 'high' : 'medium'
      auto = {
        ...base,
        source: 'fit',
        cp_w: fit.cp_w,
        w_prime_j: fit.w_prime_j,
        confidence,
        warnings,
        reasons: [`Fit of ${pts.length} best efforts (${pts.map((p) => durationLabel(p.duration_s)).join(', ')}) from the last ${days} days, R² ${fit.r2.toFixed(3)}.`],
      }
    }
  }

  const recommendTest = auto.confidence === 'low' || auto.confidence === 'insufficient'
  auto.recommend_test = recommendTest
  if (recommendTest) auto.recommendation = TEST_ADVICE

  // 4. A manual (coach-confirmed or overridden) value wins; the automatic estimate stays alongside.
  const mCp = num(manual?.cp_w)
  if (manual && mCp > 0) {
    const mW = num(manual.w_prime_j)
    return {
      ...auto,
      source: 'manual',
      cp_w: round(mCp),
      w_prime_j: mW > 0 ? round(mW) : null,
      confidence: 'high',
      warnings: [],
      reasons: [`Set manually${manual.set_by_coach ? ' by the coach' : ''} on ${manual.effective_from || dayOf(manual.changed_at) || 'an earlier date'}.`],
      recommend_test: false,
      recommendation: undefined,
      manual: { cp_w: round(mCp), w_prime_j: mW > 0 ? round(mW) : null, effective_from: manual.effective_from ?? null, set_by_coach: !!manual.set_by_coach },
      automatic: { source: auto.source, cp_w: auto.cp_w, w_prime_j: auto.w_prime_j, confidence: auto.confidence, warnings: auto.warnings, reasons: auto.reasons },
    }
  }
  return auto
}

/** Model curve P(t) = W′/t + CP for charting, at the given durations (seconds). */
export function modelCurve(cpW, wPrimeJ, durations) {
  const cp = num(cpW)
  const w = num(wPrimeJ)
  if (!(cp > 0) || w == null) return []
  return (durations || []).filter((t) => t > 0).map((t) => ({ duration_s: t, power_w: round(cp + w / t, 1) }))
}

/** Compact row for the cp_history table (auto entries). */
export function historyRow(result) {
  if (!result || !(result.cp_w > 0) || result.source === 'manual' || !result.source) return null
  return {
    cp_w: result.cp_w,
    w_prime_j: result.w_prime_j ?? null,
    source: result.source,
    confidence: result.confidence,
    r2: result.r2 ?? null,
    warnings: (result.warnings || []).map((w) => w.code),
    points: (result.points || []).map((p) => ({ d: p.duration_s, w: p.power_w, a: p.activity_id })),
    source_activity_id: result.test?.activity_id ?? null,
  }
}

/** Whether an auto estimate differs from the last stored auto entry (so history only grows on change). */
export function historyChanged(last, row) {
  if (!row) return false
  if (!last) return true
  return last.cp_w !== row.cp_w || (last.w_prime_j ?? null) !== (row.w_prime_j ?? null) || last.source !== row.source || last.confidence !== row.confidence
}

/** Fields for get_athlete (MCP). */
export function cpSummary(result) {
  if (!result) return { cp_w: null, w_prime_j: null, cp_confidence: 'insufficient', cp_warnings: [], cp_source: null }
  return {
    cp_w: result.cp_w ?? null,
    w_prime_j: result.w_prime_j ?? null,
    cp_confidence: result.confidence,
    cp_warnings: (result.warnings || []).map((w) => w.message),
    cp_source: result.source ?? null,
    cp_reasons: result.reasons || [],
    ...(result.recommend_test ? { cp_recommendation: result.recommendation } : {}),
  }
}

/** Validates a manual entry form; returns { error } or { entry }. */
export function validateCpEntry(raw) {
  const date = String(raw?.effective_from || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { error: 'Enter a valid date' }
  const cpText = String(raw?.cp_w ?? '').trim()
  const cp = Number(cpText)
  if (cpText === '' || !Number.isFinite(cp) || Math.round(cp) < 50 || Math.round(cp) > 2500) return { error: 'CP must be between 50 and 2500 W' }
  const wText = String(raw?.w_prime_j ?? '').trim()
  let w = null
  if (wText !== '') {
    const n = Number(wText)
    if (!Number.isFinite(n) || Math.round(n) < 1000 || Math.round(n) > 100000) return { error: "W′ must be between 1000 and 100000 J (or empty)" }
    w = Math.round(n)
  }
  return { entry: { effective_from: date, cp_w: Math.round(cp), w_prime_j: w } }
}
