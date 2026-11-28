// Live morning measurement over Bluetooth (docs/morning-check.md): parsing of the standard BLE Heart Rate
// Measurement characteristic (service 0x180D, characteristic 0x2A37), RR-interval cleaning, rMSSD and resting
// HR. Pure helpers; the Web Bluetooth glue lives in components/MorningCheckLive.js.

export const HR_SERVICE = 0x180d
export const HR_MEASUREMENT = 0x2a37
export const SETTLE_S = 60
export const MEASURE_S = 120
export const RR_MIN_MS = 300
export const RR_MAX_MS = 2000
export const RR_MAX_CHANGE = 0.2
// After this many rejected beats in a row the reference beat is reset (a bad first beat must not lock out the rest).
export const RR_RESET_AFTER = 5
export const MIN_CLEAN_BEATS = 60
export const MAX_ARTIFACT_SHARE = 0.2
// Seconds into the measurement phase after which "no RR intervals" is reported.
export const NO_RR_AFTER_S = 15

/** True when the browser offers Web Bluetooth (Chrome on Android / desktop; not iOS Safari). */
export function webBluetoothAvailable(nav = typeof navigator !== 'undefined' ? navigator : undefined) {
  return !!(nav && nav.bluetooth && typeof nav.bluetooth.requestDevice === 'function')
}

/**
 * Parses one Heart Rate Measurement value (DataView or array of bytes):
 * flags bit 0 = HR as uint16, bits 1-2 = sensor contact, bit 3 = energy expended present, bit 4 = RR present.
 * RR intervals are uint16 in 1/1024 s. Returns { hr, rr: [ms], contact: true|false|null }.
 */
export function parseHeartRateMeasurement(value) {
  const bytes = value instanceof DataView
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : Uint8Array.from(value || [])
  if (bytes.length < 2) return { hr: null, rr: [], contact: null }
  const u16 = (o) => bytes[o] | (bytes[o + 1] << 8)
  const flags = bytes[0]
  let o = 1
  let hr
  if (flags & 0x01) {
    if (bytes.length < 3) return { hr: null, rr: [], contact: null }
    hr = u16(o)
    o += 2
  } else {
    hr = bytes[o]
    o += 1
  }
  const contactSupported = (flags & 0x04) !== 0
  const contact = contactSupported ? (flags & 0x02) !== 0 : null
  if (flags & 0x08) o += 2
  const rr = []
  if (flags & 0x10) {
    for (; o + 1 < bytes.length; o += 2) rr.push(Math.round((u16(o) / 1024) * 1000))
  }
  return { hr: hr > 0 ? hr : null, rr, contact }
}

/**
 * Artifact filter: drops RR outside [RR_MIN_MS, RR_MAX_MS] and beats that change more than RR_MAX_CHANGE from
 * the previous accepted beat. Returns { beats: [{ ms, adjacent }], dropped, total } where `adjacent` means the
 * beat directly before it in the raw stream was accepted too (only those pairs count for rMSSD).
 */
export function cleanRr(rr, { min = RR_MIN_MS, max = RR_MAX_MS, maxChange = RR_MAX_CHANGE, resetAfter = RR_RESET_AFTER } = {}) {
  const beats = []
  let prevAccepted = null
  let lastWasAccepted = false
  let rejectRun = 0
  let dropped = 0
  const list = Array.isArray(rr) ? rr : []
  for (const raw of list) {
    const v = Number(raw)
    let ok = Number.isFinite(v) && v >= min && v <= max
    if (ok && prevAccepted != null && Math.abs(v - prevAccepted) / prevAccepted > maxChange) ok = false
    if (ok) {
      beats.push({ ms: v, adjacent: lastWasAccepted })
      prevAccepted = v
      lastWasAccepted = true
      rejectRun = 0
    } else {
      dropped++
      lastWasAccepted = false
      rejectRun++
      if (rejectRun >= resetAfter) {
        prevAccepted = null
        rejectRun = 0
      }
    }
  }
  return { beats, dropped, total: list.length }
}

/** rMSSD in ms (1 decimal) over successive accepted beats, or null with fewer than two pairs. */
export function rmssd(beats) {
  let sum = 0
  let n = 0
  for (let i = 1; i < (beats || []).length; i++) {
    if (!beats[i].adjacent) continue
    const d = beats[i].ms - beats[i - 1].ms
    sum += d * d
    n++
  }
  return n >= 2 ? Math.round(Math.sqrt(sum / n) * 10) / 10 : null
}

/** Resting HR (bpm, integer) from the mean accepted RR interval, or null. */
export function restingHrFromRr(beats) {
  const list = beats || []
  if (!list.length) return null
  const mean = list.reduce((a, b) => a + b.ms, 0) / list.length
  return mean > 0 ? Math.round(60000 / mean) : null
}

/** Resting HR from plain HR samples (straps that send no RR intervals). */
export function restingHrFromSamples(samples) {
  const v = (samples || []).map(Number).filter((n) => Number.isFinite(n) && n >= 25 && n <= 220)
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null
}

/**
 * Result of a measurement from the raw RR intervals (and HR samples) of the measurement phase:
 * { ok, restingHr, rmssd, beats, dropped, artifactShare, reason }. Without usable RR intervals the resting HR
 * still comes from the HR samples and `rmssd` is null (reason says why).
 */
export function summarizeMeasurement({ rr = [], hr = [] } = {}) {
  const { beats, dropped, total } = cleanRr(rr)
  const artifactShare = total ? Math.round((dropped / total) * 1000) / 1000 : 0
  const hrFallback = restingHrFromSamples(hr)
  if (!total) {
    return { ok: false, restingHr: hrFallback, rmssd: null, beats: 0, dropped: 0, artifactShare: 0, reason: 'no_rr' }
  }
  if (beats.length < MIN_CLEAN_BEATS || artifactShare > MAX_ARTIFACT_SHARE) {
    return { ok: false, restingHr: restingHrFromRr(beats) ?? hrFallback, rmssd: null, beats: beats.length, dropped, artifactShare, reason: 'poor_signal' }
  }
  return { ok: true, restingHr: restingHrFromRr(beats), rmssd: rmssd(beats), beats: beats.length, dropped, artifactShare, reason: null }
}

export const MEASURE_REASONS = Object.freeze({
  no_rr: 'Your strap sends heart rate but no RR intervals, so HRV cannot be measured here. Resting HR is filled in; enter rMSSD from your HRV app, or leave it empty.',
  poor_signal: 'Too many irregular beats for a reliable HRV value. Moisten the strap, lie still and try again, or enter the values manually.',
})

/** Phase of the guided protocol after `elapsedS` seconds: settle, measure or done (+ seconds left in it). */
export function measurementPhase(elapsedS, { settleS = SETTLE_S, measureS = MEASURE_S } = {}) {
  const t = Math.max(0, Number(elapsedS) || 0)
  if (t < settleS) return { phase: 'settle', remainingS: Math.ceil(settleS - t), inMeasureS: 0 }
  if (t < settleS + measureS) return { phase: 'measure', remainingS: Math.ceil(settleS + measureS - t), inMeasureS: t - settleS }
  return { phase: 'done', remainingS: 0, inMeasureS: measureS }
}
