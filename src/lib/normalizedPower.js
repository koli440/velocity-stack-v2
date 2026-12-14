// src/lib/normalizedPower.js
//
// The one Normalized Power implementation in JS (activity summary, intervals/templates, stream stats and the
// decoupling variability index all use it). api/analyze.py has the Python twin for .fit files.

/** 4th root of the mean 4th power of the 30 s rolling average (missing samples count as 0). Needs >= 30 samples. */
export function normalizedPower(watts, windowSec = 30) {
  if (!watts || watts.length < windowSec) return null
  const w = Array.from(watts, (v) => v || 0)
  let sum = 0
  for (let i = 0; i < windowSec; i++) sum += w[i]
  let acc = Math.pow(sum / windowSec, 4)
  let count = 1
  for (let i = windowSec; i < w.length; i++) {
    sum += w[i] - w[i - windowSec]
    acc += Math.pow(sum / windowSec, 4)
    count++
  }
  return Math.pow(acc / count, 0.25)
}
