# Critical Power (CP) and W′

First version of the 2-parameter CP model. Code: `src/lib/criticalPower.js` (pure, unit tested),
`src/lib/server/criticalPowerData.js` (loading and history), `GET /api/critical-power`, `CriticalPowerPanel`
(Settings → Physiology and the coach's athlete Physiology page), MCP `get_athlete` / `estimate_cp`.
Migration `20270203000000_critical_power.sql` (table `cp_history`, template `sys_test_cp_3_12`).

## Estimate

1. **Points**: best average power per duration (mean-maximal power) from rides of the last 90 days (42 / 90 / 180
   selectable; MCP 14-365). Durations come from the stored curves (`activities.curves_data.Power`), so the grid is
   2, 3, 5, 10, 15 and 20 min (no 8 / 12 min keys are stored); nothing outside 2-20 min is used.
2. **Model**: work-time linear regression `W = CP·t + W′`. `P = W′/t + CP` is fitted too and shown for comparison.
3. **Recent test wins**: a ride completed from the "CP test 3 + 12 min" template (planned workout from the template,
   or a run of the template) in the last 6 weeks. CP / W′ come from its best 12 min and the best non-overlapping 3 min
   (two-point model). Confidence high (low only when W′ is outside 8-35 kJ: an effort was not all-out).
4. **Manual value wins over everything**: the newest manual entry (rider or coach, "set by coach" stamp and audit as
   for FTP) until it is deleted. The automatic estimate is still shown next to it.

## Confidence

- **insufficient**: fewer than 3 points, or no point ≤ 5 min, or no point ≥ 12 min. CP falls back to FTP × 1.02
  ("Estimate from FTP"), W′ is unknown (never derived from thresholds or a population average). No FTP → no CP.
- **low**: any warning: W′ < 8 kJ or > 35 kJ, CP more than ±8 % from the profile FTP, points from different power
  sources, a point older than 60 days, R² < 0.98.
- **high**: a recent test, or ≥ 4 points across the range without warnings. **medium**: 3 points without warnings.

Low / insufficient recommend the test (UI and MCP). "Different power sources" is a proxy: activities carry no
power-meter id, so the source is the import route (Garmin, Wahoo, Strava, Intervals.icu, partner, upload) plus
indoor (ride type indoor / virtual) vs outdoor.

## History

`cp_history` keeps CP / W′ over time. The server records the 90 day estimate (one automatic row per day, only when the
value, source or confidence changed) whenever the panel or MCP `get_athlete` computes it. Automatic rows are
service-role only; clients (rider, active coach) can only write `source = 'manual'` rows, and the fit columns of a
manual row are cleared by a trigger. Adversarial SQL checks: `scripts/db-harness/critical-power-adversarial.mjs`.

## Later (not in this version)

W′ balance (Skiba) in the activity detail, feasibility check of planned intervals above CP, domain zones
(moderate < LT1, heavy LT1-CP, severe > CP).
