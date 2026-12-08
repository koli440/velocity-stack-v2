# Integrations (Strava, Wahoo, Garmin, Intervals.icu, WHOOP)

Riders connect a platform once on the stand-alone **Connections** page (`/connections`, linked from Settings); new rides then arrive without further action.

## Source order (presentation)
Sources are presented in priority order: **1 Garmin, 2 Wahoo, 3 SRM, 4 Intervals.icu, 5 Strava**. The order lives in one registry,
`src/lib/rideSources.js` (`RIDE_SOURCES`); `ConnectionsPage` renders the cards from it and onboarding/docs copy follows it.
- A new connect source needs a card in `CARDS` in `src/components/ConnectionsPage.js`; a registry entry with `status: 'coming-soon'` renders a placeholder.
- SRM (PC8/PC7/PC6/PC5) has no cloud API: it is a file-import card linking to `/import-help` and the bulk import, not a connect/disconnect integration.
- Intervals.icu is the bridge for Zwift, MyWhoosh and others; Strava is secondary because its API reads are capped.
- OAuth callbacks return to `/connections` (or `/` when started from the dashboard).
Data model details: [data-model.md](data-model.md).

## Connect / disconnect
- **Intervals.icu** (migration `20270112000000_intervals_oauth.sql`): OAuth2 with scopes `ACTIVITY:READ,CALENDAR:WRITE`
  (`ACTIVITY:WRITE` is not needed). `/api/connections/intervals/authorize` returns a URL with the HMAC-signed state (keyed with
  `INTERVALS_CLIENT_SECRET`) and a PKCE S256 challenge; the verifier travels in a short-lived httpOnly cookie. The callback exchanges the
  code (valid 2 minutes) at `POST https://intervals.icu/api/oauth/token`, stores the access token in `connections.access_token`
  (service role only; the token does not expire) and the athlete id from the response, so riders type nothing. API calls use
  `Authorization: Bearer` with athlete id `0`. Disconnect calls `DELETE /api/v1/disconnect-app`. Webhooks (#316) give near-real-time sync, see "Intervals.icu webhooks" below; the 15-minute cron stays the safety net.
  Existing **API-key connections keep working** (athlete id + API key, Basic auth); `connections.auth_method` (`oauth` | `api_key`, non-secret)
  drives the "Reconnect with one click" prompt in Settings. Reconnecting keeps the backfill settings and sync cursor
  (a previously disconnected row resets its backfill via `trg_reset_backfill_on_reconnect`) and drops the legacy API key.
  The API-key form remains available as a fallback.
- **Strava**: OAuth (`activity:read_all`). The authorize endpoint returns a URL with an HMAC-signed, 10-minute state bound
  to the user; the callback stores the tokens server-side with the service role.
- **Wahoo** (Wahoo Cloud, migration `20270110000000_wahoo.sql`): OAuth (`user_read workouts_read workouts_write plans_write offline_data`), same signed state as Strava
  (keyed with `WAHOO_CLIENT_SECRET`). Rides arrive as `.fit` files and are analysed with `analyzeFit`, like Intervals.icu. Access tokens last
  2 h and are refreshed just before an API call (Wahoo revokes the old token only after the new one is used; max 10 live tokens per user). Wahoo's
  list API has no date filter, so the newest-first listing is paged (binary search for the window start). Webhook `workout_summary` events
  (`/api/webhooks/wahoo`, verified by `WAHOO_WEBHOOK_TOKEN`) trigger the rider's sync; the 15-minute pg_cron job `wahoo-sync` is the fallback.
  Wahoo only exposes the rider's own recordings, not third-party workouts. Disconnect calls `DELETE /v1/permissions`.
- **Planned workout upload to Wahoo** (migration `20270111000000_wahoo_planned_push.sql`, same design as the Intervals push above): a planned
  ride/track workout becomes a Wahoo *plan* (`POST /v1/plans`, plan JSON 1.0.0 built by `src/lib/wahooPlan.js`: warm-up/cool-down, repeat blocks,
  `ftp`/watts/rpm/hr/speed targets, FTP from `profiles.ftp_w`) plus a scheduled *workout* (`POST /v1/workouts`, `plan_id`, day at noon UTC) that
  references it. Needs the `plans_write` and `workouts_write` scopes, so riders who connected earlier must reconnect (the API answers 403 and the
  UI says so). Manual push/update/remove from the workout dialog (`/api/planned-workouts/:id/wahoo`), opt-in auto push on the Wahoo card
  (`connections.push_planned_workouts` of the wahoo row, RPC `set_wahoo_push_enabled`) handled by the same 15-minute cron
  (`/api/planned-workouts/push/run` runs the Intervals cycle, then `runWahooPushCycle`). Mapping/status live in `planned_workout_wahoo_pushes`
  (own plan/workout ids, claim, hash, tombstones for deleted workouts); records are found again by `plan[external_id]` = `velocity-stack:<workout id>`
  if a response was lost. Steps Wahoo cannot express (HR %, W/kg, LT1/LT2, zones) are converted with a warning or kept as duration-only steps; workouts
  without steps are scheduled without a plan. Wahoo only shows a plan on the ELEMNT within 6 days before the workout; the portal's deauthorisation
  flags can delete upcoming workouts/plans. Rate limits (200/5 min) surface as `rate_limited`. Gym/other disciplines are not sent.

- **Garmin** (Garmin Connect Developer Program, **Starter**: Activity API + Training API; migration `20270119000000_garmin.sql`, #310): OAuth2 with PKCE
  (S256; verifier in an httpOnly cookie, signed state as for Strava; `/api/connections/garmin[/authorize|/callback]`). Starter is push-only with no history, so
  connecting sets `backfill_complete = true` and there is no backfill setting: the card says only new activities are imported (Intervals.icu / `.fit` upload cover
  history). Garmin pushes activity-file notifications to `POST /api/webhooks/garmin/GARMIN_WEBHOOK_TOKEN` (the portal strips query strings, so the secret is a path segment; the legacy `?token=` form still works) (one URL for activity files, deregistrations and
  user-permission changes; Garmin signs nothing, so the token is the shared secret, compared in constant time). The webhook only queues a pointer in
  `garmin_activity_events` (Garmin user id must match an active connection, `callbackURL` must be on `*.garmin.com`), kicks the rider's sync and returns 200; the
  sync (`garminProvider.js`) downloads the `.fit` with the rider's token, runs the same analyzer (rides and gym sessions incl. sets) and marks the event
  imported/skipped/error (runs, swims etc. are skipped; events expire after 24 h; the file URL is single-use, so a 410/412 or an analysis failure settles the event as an error instead of retrying; pushes of other sports are not queued, using the Activity API appendix A `activityType`). A deregistration callback disconnects like Disconnect; a
  permission-change callback sets/clears the sync and push warnings. Disconnect calls `DELETE /partner-gateway/rest/user/registration` best effort. pg_cron `garmin-sync` (15 min)
  is the safety net. Duplicate priority: Intervals.icu = Wahoo = Garmin > Strava.
- **Planned workout upload to Garmin** (Training API, `src/lib/garminPlan.js`, `server/garminPlans.js`, `server/garminPush.js`): a planned ride/track workout with
  steps becomes a Garmin workout (`POST /workoutportal/workout/v2`, `PUT/DELETE /training-api/workout/v2/{id}`; updates read the workout's `ownerId` first) plus a schedule entry (`/training-api/schedule/`); `workoutProvider` = `workoutSourceId` = `VelocityStack`, at most 100 steps; %FTP/%LT1/%LT2/zone targets are converted to absolute watts
  from the rider's Velocity Stack setup (see *Absolute watts* below); workouts without steps are not sent. Manual push in the workout dialog (`/api/planned-workouts/:id/garmin`), opt-in auto push on the Garmin
  card, mapping in `planned_workout_garmin_pushes`; the existing push cron runs `runGarminPushCycle`. Needs the rider's workout-import permission.
  Power targets use the rider's **power target type** (`connections.push_power_target`, set on the Garmin card; default `POWER_LAP` = interval average; also `POWER` = current,
  `POWER_3S`/`POWER_10S`/`POWER_30S`). The type decides which power field the Edge shows for a step, and it is part of the push hash (changing it re-sends pushed workouts, as does `GARMIN_CONVERTER_VERSION`).
  Warm-up/cool-down are OPEN time steps; steps carry one target only (no secondary target); cadence/HR data fields on the device are configured on the Garmin, not in the workout.
  Starter limits: 100 calls/min per app and 200 calls/day per rider. Endpoint URLs are configured at https://apis.garmin.com/tools/endpoints; the URLs are env-overridable (`GARMIN_TOKEN_URL`, `GARMIN_AUTHORIZE_URL`, `GARMIN_API_BASE`). Historical backfill is not available on Starter.
- **Disconnect** clears all credentials/tokens (Strava access is also deauthorized at Strava) and stops syncing; imported
  rides stay. Revoking the app at Strava is detected via webhook and disconnects automatically.
- Secrets are never selectable by clients (column grants on `connections` expose only non-secret columns).

## Sync now also pushes planned workouts
The manual `POST /api/sync/{intervals,wahoo,garmin}/run` (the "Sync now" button) imports first, then runs the same per-rider push as the cron (`src/lib/server/syncPush.js`, reusing `pushRider`/`pushWahooRider`/`pushGarminRider` with `autoPush` forced on, so the opt-in switch is not needed): planned workouts from today to +60 days, unchanged ones skipped by hash, changed ones updated, deletions applied, max 25 calls per run (protects Garmin Starter's per-rider limits), rate limits/permission errors stop the run and are shown (and stored in `connections.planned_push_error`). Strava has no push. The response carries `planned: { pushed, removed, failed, message? }`, summarised by `describeSyncResult`. A push failure never fails the import.

## Sync cadence
- pg_cron jobs `intervals-sync` and `strava-sync` run every 15 minutes and call `POST {app_base_url}/api/sync/<provider>/run`
  through pg_net with the shared token from `public.sync_settings` (generated in the database, never in the repo).
- Strava additionally pushes webhook events to `/api/webhooks/strava`, which trigger that rider's sync within seconds.
- **Sync now** in the settings card runs the caller's own sync (60 s cooldown).
- Each run is bounded by a 45 s time budget (Intervals.icu imports 4 rides in parallel). A run that ends with history
  left and made progress immediately triggers the next one (max 20 in a chain); the 15-minute cron is the safety net.
- Strava requests share one app-wide budget (200 reads/15 min, 2,000/day, tracked in the database from the response
  headers). History import may use 60% of the 15-minute and 70% of the daily budget; the rest is reserved for live rides
  (webhook/new rides), which are always synced first. Backfills are shared fairly between riders. When the budget is
  spent, runs stop quietly and resume after the window resets (:00/:15/:30/:45, daily at midnight UTC).

Riders with long Strava histories are pointed to the data-export ZIP import on the public guide `/import/strava` (`docs/import-pages.md`).

## Strava analysis and repair
- Strava has no .fit export, so rides are analysed from streams (`analyzeStreams`) into the same `{ summary, curves, time_series }`
  shape as the .fit path (`api/analyze.py`), including `time_series.heartrate` and the `HeartRate` curve.
- If saving `activity_curves` fails, the import is rolled back and reported as failed (retried on the next run) instead of
  leaving a ride without curves.
- Each Strava sync run also repairs earlier imports: rides without `activity_curves` rows get them rebuilt from the stored
  `curves_data` (no Strava request); rides without `time_series.heartrate` are re-fetched and re-analysed (max 3 per run,
  from the shared backfill budget). Intervals.icu rides are never touched.

## Failures and health
Each card shows a health line (Syncing normally / Sync looks delayed after 60 min / Sync stopped) and the last error.
- Invalid Intervals.icu key, revoked or invalid Strava grant: status `error`, automatic sync stops; use **Reconnect**.
- Strava athlete capacity reached (token exchange answers 403 "Limit of connected athletes exceeded"): the callback redirects with `?strava=capacity`, and the card points to Garmin, Wahoo, Intervals.icu and the export-ZIP import. The app stays on Strava's 10-athlete Standard tier (decision 2026-12-08: no capacity request, because the June 2026 API Policy would require Strava rides to be owner-only, kept out of coach views and the Claude connector, and cached for at most 7 days).
- Strava rate limit or other transient errors: shown as "Last sync issue", retried automatically.
- Not configured on this deployment (missing env vars): the Strava card says so; the run endpoints answer 503.

## Swims
- Imported by every source that delivers them, tagged `activity_type = 'swim'` with the flavour in `ride_type` (`pool_swim` | `open_water_swim`). Strava / Intervals.icu: `Swim` (pool) and `OpenWaterSwim`; Garmin: `LAP_SWIMMING`, `SWIMMING`, `OPEN_WATER_SWIMMING` and FIT sport `swimming`; Wahoo: workout types 25 (pool) and 26 (open water); .fit upload: `swimming` (`sub_sport = open_water` = open water). Strava and Intervals cannot tell pool from open water, so those default to pool and GPS in the recording upgrades the swim to open water. The GPS route map therefore only appears for open-water swims.
- Pool swims often have no streams: Strava / Intervals.icu fall back to the summary (distance, time, heart rate) like gym sessions.
- Load: with usable heart rate and LTHR the normal HR-based TL is used; otherwise a default intensity of 0.6 x duration (36 TL per hour, marked as an estimate). Swims count in CTL/ATL/TSB, the calendar load and the coach fitness feed. No FTP-based TL, gear or track.
- Shown in metres (km from 10 km) with a pace per 100 m; power, cadence and torque views are hidden. Swims never link to planned workouts or races, and are excluded from the Garmin/Wahoo workout push. The partner API accepts rides only.

## Gym sessions (#326)
- Imported by every source, tagged `activity_type = 'gym'`; rides are unchanged. Intervals.icu: `WeightTraining`, `Workout`, `Crossfit`, `HighIntensityIntervalTraining`; Strava: the same `sport_type`s; Garmin: `.fit` session sport; Wahoo: workout types 42 (WORKOUT) and 43 (CARDIO_CLASS); .fit upload (single and bulk): session `sport = training` or `sub_sport` `strength_training` / `hiit` (`api/analyze.py`).
- Sets: `.fit` files with `set` / `exercise_title` messages (upload, bulk, Intervals.icu file, Wahoo file) store exercises and sets (`gym_exercises`, `gym_sets`); the activity page shows them next to the HR series. Strava sessions and any summary-only import keep summary + HR only. History: a one-time backfill re-open (migration `20270114000000`) imports earlier gym sessions within the usual quotas and the Strava budget, and a repair of 3 sessions per run adds sets to file-backed sessions imported earlier (no Strava requests).
- Gym sessions without a file or streams (e.g. manual Strava workouts) are imported summary-only from the list fields (duration, avg/max HR, calories). Heart-rate series come from the file or streams when available.
- Not imported yet: exercises, sets, reps, weights (layer 2).

## Sport types (all sources)
All sources share one mapping (`src/lib/sportType.js`). Imported: every cycling variant (road, MTB incl. enduro/downhill, gravel/cyclocross, e-bike, indoor/virtual) and running (run, trail/ultra, treadmill/indoor/virtual), plus gym sessions. Strava: `*Ride`/`*Run` sport types; Intervals.icu: activity `type`; Wahoo: workout_type_id (run 1, 3, 4, 5, 67, 71; cycling 0, 11-16, 49, 61, 64, 68, 70); Garmin: Appendix A types (`_V2` stripped), else the FIT sport; .fit upload/bulk: FIT sport/sub_sport. Nordic skiing (`activity_type = 'ski'`; flavours nordic_ski, skate_ski, backcountry_ski, roller_ski) and ice skating (`'skate'`, ice_skate) are their own sports: Strava/Intervals `NordicSki`, `BackcountrySki`, `RollerSki`, `IceSkate`; Wahoo 30, 31, 32; Garmin `CROSS_COUNTRY_SKIING`, `SKATE_SKIING`, `BACKCOUNTRY_SKIING*`, `ROLLER_SKIING`, `SKATING` (`_WS` stripped); FIT `cross_country_skiing` (sub `skate_skiing`), `alpine_skiing`/`backcountry`, `ice_skating`. **Every other sport is imported as Other** (`activity_type = 'other'`, ride_type `other`) with the source's own type in `activities.source_sport` ("Walk", "INLINE_SKATING", FIT "rowing", Wahoo id -> name), shown as its label; inline skating, alpine skiing and snowboarding are Other. Not imported: items without a type, transitions and motorsports (Wahoo 17/63/65, Garmin `TRANSITION`/`MOTORCYCLING`...), FIT files with sport `generic` on the upload path (still read as rides). A Garmin push of a generic type defers to the file's own sport. Swims, skiing, skating and Other import from the provider's summary when there are no streams. Non-ride load (runs, skiing, skating, Other) is an hrTSS estimate (needs HR and LT2 HR); without HR they are not counted. They never link to planned workouts or races. Migration `20270197000000` re-opened finished backfills once (Strava, Intervals.icu, Wahoo) so earlier sessions of these sports are imported; Garmin only pushes new activities, so older Garmin sessions of these sports are not fetched.

## Activity names (new imports only)
`src/lib/activityNaming.js` (pure, deterministic, English, no place names) replaces a generic source name ("Garmin Sync", "Morning Ride", "Virtual Ride", "Cycling", empty, numeric file names...) on **new** inserts from every path (`importActivity`, bulk `.fit`, `FitUploader`). Format `"{time-of-day flavour}: {title}"` (flavour from the provider's local start hour: dawn, morning, lunch, afternoon, sunset, night). The title pool follows the sport (`sportType.js`) and the character: rides by IF (recovery < 0.55, endurance, tempo/sweet spot, threshold, VO2 / 3+ power blocks above 105% FTP, sprint, hills > 15 m/km, epic > 4 h or > 100 km) with MTB/gravel/e-bike/track/indoor flavour pools; runs (easy, long, tempo, intervals, trail, treadmill, hilly, race-like); gym (short, standard, hard). Without data a generic pool per sport is used. The pick is seeded by user + start time (the same activity from another source gets the same name) and skips titles in the rider's last 40 activities. Non-generic source names are kept. A rider edit sets `activities.title_locked` (migration `20270122000000`); an upgrade (higher-priority copy replaces a lower one) carries a locked or already generated name over. Existing activities are never renamed. The activity detail page has a **Reroll name** button (`rerollActivityTitle`) that picks a new name for that activity's sport, character and start hour, never equal to the current title or recent names; it works on locked names too and saves the result with `title_locked = true`.

## De-duplication and priority
- Same external id from the same provider is imported once (unique index).
- A ride matching an existing one (same user, start time and duration within 5 s, or same `.fit` hash) is not imported again.
- Priority Intervals.icu = Wahoo = Garmin > Strava (a tie keeps the first copy; a Wahoo copy replaces a Strava copy): when both deliver a ride, the Intervals.icu copy is kept (it replaces a Strava copy).
  Partner apps (`source = 'partner'`, see `docs/partner-api.md`) rank equal to Strava: first copy wins,.
  Manual uploads and bot rides are never replaced or deleted by an import.
- Deleting a ride on Strava does not delete it in the app.

## Backfill
Per connection: last 30 days (default), 90 days, 1 year or full history (`backfill_days` NULL). History is imported
**newest to oldest** so recent rides appear first; the card shows "Importing history, newest first: X of Y rides".
Changing the window restarts the backfill (rides already imported are skipped). New rides keep syncing during a backfill.
Strava lists rides with `before` only (never `after`, which Strava answers oldest-first) and applies the window's
lower bound client-side; the backfill cursor is the oldest start date on the page, so no order is assumed and the
backfill is only complete once a listing reaches the window start. Connections that finished a backfill with the old
(gapped) listing were re-opened once by migration `20261224000000_reopen_strava_backfill.sql`.
Strava costs about one read per ride (list item data is reused; only the streams endpoint is called per ride).

## Configuration (hosting env settings, never committed)
| Variable | Purpose |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Server only. Required for background sync, the Strava callback and webhook. Without it the run endpoints return 503. |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | Strava API app (https://www.strava.com/settings/api). The secret also signs the OAuth state. |

| `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET` | Intervals.icu OAuth app (not a public client; PKCE S256 is sent, "Require PKCE" not yet enabled). The secret also signs the OAuth state. Redirect URI `https://www.velocity-stack.app/api/connections/intervals/callback` (exact match). Without them the API-key form is the only option. |
| `INTERVALS_WEBHOOK_TOKEN` | Shared secret for `/api/webhooks/intervals`; set the same value as the app's *Webhook Authorization Header* on Intervals.icu. Without it the endpoint answers 503. |
| `WAHOO_CLIENT_ID`, `WAHOO_CLIENT_SECRET`, `WAHOO_WEBHOOK_TOKEN` | Wahoo API app. The secret also signs the OAuth state; the webhook token authenticates events. Redirect URI `https://www.velocity-stack.app/api/connections/wahoo/callback`, webhook `https://www.velocity-stack.app/api/webhooks/wahoo`. |
| `GARMIN_CLIENT_ID`, `GARMIN_CLIENT_SECRET`, `GARMIN_WEBHOOK_TOKEN` | Garmin Connect Developer Program app. The secret also signs the OAuth state; the webhook token is the last path segment of the push endpoint URL registered in the Garmin API Configuration Tool. Redirect URI `https://www.velocity-stack.app/api/connections/garmin/callback`, push endpoint `https://www.velocity-stack.app/api/webhooks/garmin/<GARMIN_WEBHOOK_TOKEN>`. Optional overrides: `GARMIN_AUTHORIZE_URL`, `GARMIN_TOKEN_URL`, `GARMIN_API_BASE`, `GARMIN_REDIRECT_URI`. |
| `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET` | WHOOP Developer app (recovery/sleep for the morning check). The secret also signs the OAuth state and verifies webhook signatures. Redirect URI `https://www.velocity-stack.app/api/connections/whoop/callback`, webhook `https://www.velocity-stack.app/api/webhooks/whoop` (model version v2). Optional override: `WHOOP_REDIRECT_URI`. Without them the WHOOP card says "not set up" and the run/webhook endpoints answer 503. |

Strava app settings: **Authorization Callback Domain** = `www.velocity-stack.app` (the canonical host; the apex `velocity-stack.app` 308-redirects to it).
The OAuth `redirect_uri` is built from the request host (`src/lib/server/appUrl.js`), so riders should connect via the canonical host. Reaching the app via the `vercel.app` alias still works, but Strava rejects the callback there because the domain does not match.
The webhook subscription (one per Strava app, callback `{app_base_url}/api/webhooks/strava`) is created automatically when
the first rider connects, or manually with `POST /api/webhooks/strava/subscribe` while signed in. The verify token and
the cron token live in `public.sync_settings`; `app_base_url` there decides where pg_cron calls.

## Intervals.icu webhooks (#316)
Configured once on the Intervals.icu *Manage App* page: URL `https://www.velocity-stack.app/api/webhooks/intervals`, the secret from
`INTERVALS_WEBHOOK_TOKEN`, and the types `ACTIVITY_UPLOADED`, `ACTIVITY_UPDATED`, `ACTIVITY_DELETED`, `CALENDAR_UPDATED`, `APP_SCOPE_CHANGED`
(not the legacy `CALENDAR_EVENT_*`). No migration or database secret is needed.
- **Payload**: `{ "secret": "...", "events": [{ "athlete_id": "...", "type": "...", "timestamp": "...", ... }] }`; one POST can carry several
  events. Authenticity: the body `secret` (as documented in the Intervals.icu API cookbook) or an `Authorization` header (raw or `Bearer`)
  must equal `INTERVALS_WEBHOOK_TOKEN` (constant-time); otherwise 403. Activity webhooks are not delivered for Strava-sourced rides.
- **Mapping**: `athlete_id` -> non-disconnected Intervals `connections` row (`external_athlete_id`, with or without the `i` prefix).
- **Events**: `ACTIVITY_*` make the rider's connection due and trigger `/api/sync/intervals/run` for that user (nothing from the payload is
  imported directly). `ACTIVITY_DELETED` only triggers a sync: imported rides are never deleted. `CALENDAR_UPDATED` makes the rider due for
  the planned push cycle (only when auto push is on; echoes of our own `velocity-stack:` events are skipped). `APP_SCOPE_CHANGED` sets an
  OAuth connection to `error` with a "Reconnect" message unless the payload still lists an `ACTIVITY:` scope.
- **Reliability**: the endpoint answers 200 quickly (errors are logged, the cron catches up); repeated deliveries are harmless because
  imports are de-duplicated and triggers only mark the rider due.

## Planned workouts -> Intervals.icu (`20261208000000_planned_workout_intervals_push.sql`)
**Absolute watts (Garmin, Wahoo, Intervals.icu)**: pushed power targets are computed in Velocity Stack, so they never depend on the FTP or
zones configured on the other platform or device. `src/lib/pushPower.js` (`buildPowerBasis`, `bandToWatts`) turns the rider's own numbers into
watts: `%FTP` x `profiles.ftp_w`; `%LT1`/`%LT2` x the LT power valid on the workout day (`lactate_threshold_history`; LT1 = 75% FTP and LT2 = FTP
when unset, with a warning); zones Z1-Z6 via `computeZones` with the rider's `power_zone_history` percentages. `server/pushPowerBasis.js` loads
them once per rider and push cycle. The push hash carries the basis (`<hash>~<ftp,lt1,lt2,zone pcts>`), so changing FTP, LT or zones re-sends
already pushed workouts (the browser compares the part before `~`). Without FTP/LT: Garmin/Wahoo keep the step length only, Intervals.icu falls
back to %FTP, each with a warning. Converter versions: Garmin 4, Wahoo 2, Intervals.icu 2.

A planned workout can be sent to the rider's Intervals.icu calendar as an event (`POST/PUT/DELETE /api/v1/athlete/{id}/events`,
category `WORKOUT`, type Ride/WeightTraining/Workout, name, `start_date_local` at `T00:00:00`, description in Intervals.icu workout
syntax, `external_id = velocity-stack:<planned workout id>`).

- **Converter**: `src/lib/intervalsWorkout.js` (pure; `buildIntervalsEvent`, `plannedPushHash`, `pushState`). Warm-up/cool-down are
  duration-only steps, repeats are `Main set Nx` blocks, sets are expanded (no nested repeats), `%FTP`/W/`% HR`/`% LTHR`/rpm bands are
  sent as targets (single-sided bands use their bound); `%FTP`, `%LT1`, `%LT2` and power zones are sent as absolute watts
  (see *Absolute watts* below; only without any FTP/LT they fall back to %FTP with a warning). Best-effort, bpm, `%LT1HR`, km/h and W/kg bands have no target: the step keeps its duration and the
  target is written as a note. Distance steps need a km/h band (duration = distance / mid speed), otherwise they are left out with a note.
  Fixed track patterns have no steps and become a plain-text description. Every degradation is returned as a warning and shown in the app.
- **Who / how**: `POST|DELETE /api/planned-workouts/<id>/intervals`. The request-scoped (RLS) client must see the workout (rider or ACTIVE,
  non-blocked coach); only then the athlete's connection is loaded with the service role. 503 without `SUPABASE_SERVICE_ROLE_KEY`.
  The key and athlete id never leave the server (not in responses, errors or logs).
- **Connection check**: only an `active` Intervals connection can push; otherwise the app shows a link to Settings -> Connections.
  401 (bad key) and 403 (read-only key) stop the push with an actionable message; network errors, 429 and 5xx are retried later.
- **Mapping**: `planned_workout_pushes` (service-role writes, rider/active coach read): `intervals_event_id`, `pushed_hash`, `push_status`
  (`pending|pushed|error|pending_delete`), `last_error`, `warnings`. A workout is *out of date* when its hash differs from `pushed_hash`.
  Only events whose id we stored (or that carry our `external_id`) are updated or deleted; an event with a foreign `external_id` is never deleted.
  If the event was deleted in Intervals.icu (404 on update) it is recreated (the plan in Velocity Stack wins).
- **Scheduled push**: `planned-workout-push` (pg_cron every 15 min -> pg_net -> `/api/planned-workouts/push/run`, `x-sync-token`, like
  `intervals-sync`; no external secrets). Riders opt in with `connections.push_planned_workouts` (default OFF, toggle in Settings ->
  Connections). It pushes new/changed planned workouts from today to +60 days (max 25 per rider, 10 riders and 45 s per run), removes
  skipped workouts, and always propagates deletions (tombstones) for riders with an active connection. A failing workout is retried
  after 6 h unless edited; a 401/403 stops that rider and is shown in Settings. Disconnecting or switching the Intervals athlete turns the
  setting off and forgets the mappings (existing events stay in Intervals.icu).
- Not included: `.fit` / `.zwo` export, W/kg targets (no rider weight is sent), live verification against Intervals.icu with a real key.

## Tests
CI runs `npm test` (`.github/workflows/test.yml`).

## IndexNow
The public key lives in `public/<key>.txt` (served at `https://velocity-stack.app/<key>.txt`; no secrets). After a deploy, run `npm run indexnow` to submit every URL from the live sitemap to `api.indexnow.org` in one request (`-- --dry-run` prints the payload; `-- --sitemap <url|file>` overrides the source). It is not run on build.

## Partner apps

Third-party apps (first: pedalmania.cc) connect through our own OAuth 2.0 provider and upload rides via `/api/v1`. They appear on the Connections page under Connected apps with a Disconnect button. Full reference: `docs/partner-api.md` and `public/openapi/v1.yaml`.

## Web Push (system notifications for the installed app)
Standards-based Web Push with VAPID (no third-party service). Env settings on the host (Vercel): `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, optional `VAPID_SUBJECT` (`mailto:` or https URL). Without the public key the Settings toggle is hidden; without the private key the sender endpoints no-op. See docs/push-notifications.md.

## WHOOP -> morning check (`20270195000000_whoop.sql`)
WHOOP is not a ride source: it fills the **morning check** (docs/morning-check.md) with nightly raw values. Card:
*Recovery and sleep* section of `/connections` (`WhoopCard`, same `OAuthProviderCard` as Strava/Wahoo/Garmin: connect,
Sync now, Disconnect, health line, "not set up" without env vars).
- **OAuth** (WHOOP Developer API v2): `GET /api/connections/whoop/authorize` returns
  `https://api.prod.whoop.com/oauth/oauth2/auth` with the HMAC-signed state (keyed with `WHOOP_CLIENT_SECRET`, > 8 chars as
  WHOOP requires) and scopes `offline read:recovery read:sleep read:profile` (no cycles, workouts or body data). The callback
  exchanges the code at `.../oauth2/token` (client credentials in the form body), reads the WHOOP user id
  (`/v2/user/profile/basic`) into `external_athlete_id`, stores the tokens (service role only), sets a fixed 60-day
  backfill and starts the first sync. Access tokens last about an hour; `getFreshAccessToken` refreshes shortly before
  expiry with `scope=offline` and persists the **rotated** refresh token before using it (a concurrent run's rotation is
  picked up, a revoked grant sets status `error` -> Reconnect). Disconnect calls `DELETE /v2/user/access` (best effort;
  WHOOP stops webhooks) and then `disconnect_connection`; morning checks already filled stay.
- **Sync** (`src/lib/server/whoopSync.js`, shared `handleSyncRequest` / claim / cooldown / `record_connection_result_for`):
  reads `/v2/activity/sleep` and `/v2/recovery` (25 per page, `nextToken`) from the window start: 60 days on the first
  sync (and after reconnecting), afterwards the last sync minus 3 days (WHOOP re-scores). `mapWhoopDays` (pure,
  `src/lib/whoop.js`) groups per **local wake-up day** (sleep `end` + `timezone_offset`), ignores naps and joins the
  recovery by `sleep_id`; several sleeps on one day: the recovery-linked one, else the longest.
- **Mapping** per day: `resting_hr_bpm` = recovery `resting_heart_rate` (rounded), `rmssd_ms` = `hrv_rmssd_milli`
  (1 decimal; `ln_rmssd` is generated by the database), `sleep_duration_min` = light + slow-wave + REM,
  `sleep_efficiency_pct` = `sleep_efficiency_percentage`, `bedtime` / `wake_time` = sleep start / end, `measured_at` =
  wake time, `source = 'whoop'`. Values outside the table ranges are dropped. **Not imported on purpose:** WHOOP's
  recovery score and colour, sleep performance, strain, SpO2, skin temperature; the platform's own baseline and 7-day
  trend interpret the raw values.
- **Merge** (`planMorningCheckWrite` + `mergeWhoopDay`, idempotent per rider and day): no row -> insert a `whoop` row
  without scores (the rider rates sleep/legs/mood later in the form); a `whoop` row -> refresh changed device fields;
  a manual / strap row -> fill only empty device fields. Subjective scores and the note are never written. Writes are
  optimistic (`updated_at` match, unique-violation re-merge), so a rider saving at the same moment is never overwritten.
  A deleted day comes back on the next sync while it is inside the 3-day window.
- **Webhooks** `POST /api/webhooks/whoop` (configured per app in the WHOOP Developer Dashboard, model version v2): verified
  with `X-WHOOP-Signature` = base64(HMAC-SHA256(`X-WHOOP-Signature-Timestamp` + raw body, client secret)), constant time,
  else 403. `recovery.updated` / `sleep.updated` map `user_id` -> active connection, make it due and trigger that rider's
  run at once (`minIntervalFor`: no 10-minute gap for a WHOOP webhook); other types (workouts, deletions) are
  acknowledged and ignored. Always 2XX quickly (WHOOP retries non-2XX); replays only trigger an idempotent sync.
- **Cadence / limits**: pg_cron `whoop-sync` hourly (`sync_trigger_whoop`), but a rider is re-read only every 3 h
  (`WHOOP_CRON_MIN_INTERVAL_S`) because the default quota is 100 requests/min and 10,000/day **per app**; a normal run
  costs 2 requests. `X-RateLimit-Remaining` <= 5 or HTTP 429 stops the run quietly ("rate limit reached, continuing on
  the next run"). The card's "delayed" warning starts after 6 h for WHOOP.
- **Setup**: create the app in the WHOOP Developer Dashboard (team -> app: name, scopes `read:recovery`, `read:sleep`,
  `read:profile` + offline access, redirect URI above, webhook URL above with model version v2), then set
  `WHOOP_CLIENT_ID` / `WHOOP_CLIENT_SECRET` in Vercel (Production + Preview) and redeploy. Until WHOOP approves the app,
  only a limited number of WHOOP members can connect.
- Tests: `src/lib/__tests__/whoop.test.js` (OAuth URL, tokens, signature, mapping, merge, idempotency, sync, migration).
