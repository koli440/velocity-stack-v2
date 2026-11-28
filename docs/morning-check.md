# Morning check (readiness)

A short daily protocol: the rider logs resting HR, HRV (rMSSD) and three 1-5 ratings every morning, sees the
trend, and gets a calm daily status. Coaches read their athletes' checks; Claude reads (and can log) them through
the MCP connector (docs/mcp.md). No new secrets, no cron jobs.

## The protocol (shown on the page)

Right after waking, lying on the back, chest strap on: 1 min settle + 1-2 min measurement. Record resting HR and
HRV (rMSSD in ms, e.g. from HRV4Training or Elite HRV, not a 1-100 score), rate sleep, legs and mood 1 (bad) to 5
(good), optional note. Same time and position every day.

## Pages and entry points

- `/morning-check` (own): today's status, the entry form, the trend chart and the list of checks. `?date=YYYY-MM-DD`
  opens a past day; the date field also switches days (never a future day). Plain client page (`MorningCheckView`),
  listed in `PRIVATE_PATHS`, works as a home-screen shortcut of the installed PWA.
- Menu: **Training › Morning check** (own) and **Training › Morning check** in the athlete context.
- Calendar: today's cell has a sun button to log the check (own calendar, until it is logged); every day with a check
  shows a small status chip that opens that day (`/morning-check?date=` or `/coach/<id>/morning-check?date=`).
- `/coach/<riderId>/morning-check`: the same view read-only (no form, no edit).

## Data (`20270194000000_morning_checks.sql`)

`morning_checks(id, rider_id -> profiles ON DELETE CASCADE, check_date, measured_at, resting_hr_bpm 25-150,
rmssd_ms 1-300 NULL, ln_rmssd GENERATED (ln of rmssd_ms, 4 decimals), sleep_score / legs_score / mood_score 1-5,
note <= 500 (trimmed), source manual|ble, created_at, updated_at)`, `UNIQUE (rider_id, check_date)`.

- RLS: SELECT for the rider and the rider's ACTIVE coach (`is_coach_of`, checked per statement); INSERT / UPDATE /
  DELETE for the rider only. No followers, feed, public profile, ended or pending coaches.
- Column privileges: clients can write only the input columns (`ln_rmssd`, timestamps and `rider_id` on update are not
  writable); a trigger stamps `updated_at`, keeps `created_at` and refuses moving a row to another rider.
- Client helpers and validation: `src/lib/morningCheck.js` (`validateMorningCheck`, `fetchMorningChecks`,
  `saveMorningCheck` = update by id or insert, `deleteMorningCheck`).

## Interpretation (`src/lib/morningReadiness.js`, pure, unit-tested)

For every day with a check:

- **Baseline** = checks of the 60 days before that day (the day itself excluded). Needs >= 14 checks; before that
  the status is **Building baseline** (with "n of 14").
- **HRV**: 7-day rolling average of ln rMSSD (the day and the 6 before, >= 3 values) against the **normal range** =
  baseline mean ± 0.5 SD of the baseline's daily ln rMSSD.
- **Flags**: resting HR >= baseline + 5 bpm; HRV 7-day average outside the normal range on this day and the day
  before (either direction: high HRV under heavy load can also mean fatigue); any of sleep / legs / mood <= 2.
- **Status**: 0-1 flags **Normal**; 2+ flags **Easy day suggested**; 2+ flags on 3+ consecutive days (all with a
  ready baseline) **Consider recovery**.
- Shown as guidance, never as a verdict: neutral chips for normal / building, soft amber for the suggestions, no red,
  and one flag alone never changes the status. `LOOKBACK_DAYS` (70) of history are loaded before any shown range.

`trendSeries(checks, from, to)` feeds the chart: per calendar day the 7-day average, the band `[low, high]`, the
day's ln rMSSD, resting HR, RHR baseline and the three scores.

## Live measurement (Web Bluetooth, optional)

`src/components/MorningCheckLive.js` + pure helpers in `src/lib/hrvMeasure.js`:

- Chrome on Android / desktop only (`webBluetoothAvailable`). Elsewhere (iOS Safari, Firefox) the form says so and
  manual entry is the way; manual entry is always available.
- Connects to the standard Heart Rate Service `0x180D`, characteristic Heart Rate Measurement `0x2A37`
  (`parseHeartRateMeasurement`: uint8/uint16 HR, sensor contact, energy expended, RR in 1/1024 s).
- Guided: 60 s settle (data discarded) + 120 s measurement with a progress bar.
- Artifact filter (`cleanRr`): drop RR outside 300-2000 ms and beats > 20 % different from the previous accepted beat
  (reference reset after 5 rejects in a row). rMSSD only over successive accepted beats (`rmssd`); resting HR from the
  mean accepted RR.
- Result (`summarizeMeasurement`): needs >= 60 clean beats and <= 20 % artifacts, else "poor signal" (resting HR is
  still filled in, rMSSD left for manual entry). Straps that send no RR intervals: the UI says so after 15 s of
  measurement and only resting HR (from the HR samples) is filled in.
- The values only fill the form (`source = ble`, `measured_at` = end of measurement); the rider saves as usual.

## WHOOP (automatic device values)

Riders who connect WHOOP on `/connections` get a `source = 'whoop'` check every morning with resting HR, rMSSD and
sleep (duration, efficiency, bedtime, wake time; `20270195000000_whoop.sql`, details in docs/integrations.md "WHOOP").
Only raw values: WHOOP's recovery score / colour is never imported, the readiness rules above apply unchanged. The rider
rates sleep / legs / mood in the form afterwards (the form says the values came from WHOOP); until then the scores are
null and raise no flag. A manual entry of that day keeps its values; WHOOP only fills empty device fields. The page
shows the sleep line ("Slept 7 h 15 min · 93% efficiency") and a WHOOP tag in the list.

## MCP connector

`list_morning_checks(from, to, athlete_id?)` (plans:read), `create_morning_check` / `update_morning_check`
(plans:write, own account only) and `update_athlete_thresholds` (plans:write), see docs/mcp.md.

## Tests

`src/lib/__tests__/morningCheck.test.js` (validation, readiness rules, BLE parsing, RR cleaning, rMSSD, phases,
migration shape), `src/lib/__tests__/mcpMorningCheck.test.js` (tools). DB harness:
`scripts/db-harness/morning-checks-adversarial.mjs`.
