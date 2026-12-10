# Rider data model

| Layer | Contents | Who can read |
|-------|----------|--------------|
| `auth.users` | Credentials only (email, password, metadata used once at signup) | Auth service |
| `public.profiles` | Identity (`first_name`, `last_name`, `nickname`), training defaults, `theme_preference`, privacy zone, `route_map_sharing` (off/coach/followers/public, default public, opt-out in Settings), `require_follow_approval`, `discoverable_by_email`, `avatar_url`, `is_bot`, `bot_persona` (bots removed in `20270206000000_remove_bots.sql`; always false) | Own row only (RLS); legacy, kept for backward compatibility (see Connections) |
| `public.profile_secrets` | `intervals_athlete_id`, `intervals_api_key` | Own row only (RLS) |
| `public.public_profiles` (view) | `id, display_name, nickname, first_name, last_name, require_follow_approval, is_bot, avatar_url` (blocked riders filtered out) | Authenticated riders |
| `search_riders` / `get_rider_profile` (SECURITY DEFINER RPCs) | Ranked search and profile with follow state, ride counts, last ride | Authenticated riders |

## Profile image
`profiles.avatar_url` holds the public URL of the rider's image in the public `avatars` storage bucket
(`<user_id>/avatar-<timestamp>.<ext>`; max 10 MB, JPEG/PNG/WebP, enforced by the bucket; limit raised from 2 MB by `20261023000000_avatar_size_limit.sql`). Storage RLS lets
a rider insert/replace/delete only objects under their own `<user_id>/` prefix, and a CHECK constraint only
accepts URLs pointing at that folder. Images are uploaded as-is and cropped with CSS (`Avatar` component,
square + `object-cover` + rounded); without an image an initials placeholder is shown. `avatar_url` is
returned by `public_profiles`, `search_riders` and `get_rider_profile`. Migration `20261022000000_profile_images.sql`.

## Display name
`display_name = nickname`, else `first_name + last_name`, else `'Rider'`.
Users without any name were backfilled with their e-mail local-part as nickname.

## Signup
A trigger on `auth.users` (`handle_new_user`) creates the profile from `options.data`
(`first_name`, `last_name`) so a signup can never leave an account without a profile.
The register page no longer upserts the profile itself.

## Search
Nickname / first / last name: trigram match. E-mail: **exact, case-insensitive, full address only**,
evaluated inside the RPC against `auth.users`; the e-mail is never returned, at most one result,
blocks respected.

### Privacy decision (please review)
Exact e-mail search lets a signed-in user confirm whether an address has an account (enumeration).
Mitigations: exact match only, one result, no e-mail in output, and the opt-out
`profiles.discoverable_by_email` (default `true`, toggle in profile settings).
Consider rate limiting at the API gateway if abuse appears.
Backfilling nicknames from e-mail local-parts makes that part publicly visible as a display name.

## Migration
`20261020000000_profile_model.sql` backfills names (metadata, `full_name` split, e-mail local-part)
and copies `intervals_*` into `profile_secrets` **before** dropping the old columns; it is idempotent.

## Activity provenance and duplicates
`20270122000000_activity_title_lock.sql` adds `activities.title_locked boolean not null default false`, set when the rider edits the activity name so imports and source upgrades never overwrite it (see Activity names in `docs/integrations.md`).

`20261025000000_activity_sources.sql` adds to `public.activities`: `source` (`manual`|`intervals`|`strava`|`bot`,
default `manual`), `external_source` and `external_id` (platform activity id; both set or both null).
`uq_activities_user_external` is a unique partial index on `(user_id, external_source, external_id)` where
`external_id IS NOT NULL`. The `BEFORE INSERT` trigger `guard_activity_duplicate()` rejects (SQLSTATE `23505`) a new
activity whose `file_sha256` matches, or whose `start_time` and `elapsed_time_s` are both within 5s, of an existing
activity of the same user - unless the new source outranks an existing **Strava** copy (`activity_source_priority()`:
intervals 3 = wahoo 3 = garmin 3 > strava 2 > other 1), so an Intervals.icu import can replace a Strava copy. Manual and bot activities are
never replaced (deleting them would cascade to kudos/comments/photos), so a matching import is skipped instead.
`20261029000000_activity_guard_replace_strava_only.sql` tightened the guard to this rule (the first version let imports
outrank manual rows). Existing rows are never checked.
Client mirror: `sourcePriority` / `resolveDuplicate` in `src/lib/activityDuplicates.js`.

## Server-side activity import
Both the Intervals.icu modal and (later) background sync share one pipeline, `importActivity()` in
`src/lib/server/importActivity.js`: provider adapter fetch -> analyze (`.fit` via `/api/analyze`, else
`analyzeStreams()` in `src/lib/streamAnalysis.js`) -> `planImport()` (same external id => skip; duplicate =>
`resolveDuplicate`: `upgrade` inserts the new copy then deletes the Strava copy it outranks, `skip` inserts nothing) ->
insert `activities` + `activity_curves`. `POST /api/sync/intervals` (`action: 'list' | 'import'`) validates the
Supabase bearer token (`getRequestUser`), reads credentials from the caller's own `profile_secrets` row (never from
the request body) and returns `409 { duplicate: true }` for a skipped duplicate, else
`{ success, status: 'imported'|'upgraded', activityId, replacedId }`.

Provider adapter contract: `{ source, fetchActivity(externalId, { gearing, analyzeFit }) -> { title, startDateLocal,
summary, curves, time_series } }` (see `src/lib/server/intervalsProvider.js`). Env vars for future steps (hosting
settings only, never committed): see `.env.example`.

## Connections (`20261026000000_connections.sql`)
`public.planned_workout_wahoo_pushes` (`workout_id` PK without FK so deletes leave a `pending_delete` tombstone, `rider_id`, `wahoo_plan_id`,
`wahoo_workout_id`, `pushed_hash`, `push_status` pending|pushed|error|pending_delete, claim and error columns, `warnings`): mapping of planned
workouts to Wahoo plans/workouts (rider/coach read via RLS, written by the service role). Migration `20270111000000_wahoo_planned_push.sql`.

`public.planned_workout_garmin_pushes` (same shape, `garmin_workout_id` + `garmin_schedule_id`): mapping of planned workouts to Garmin Training API workouts and
schedule entries. `public.garmin_activity_events` (`user_id`, `summary_id`, `callback_url`, `start_time_s`, `start_offset_s`, `status` pending|imported|skipped|error,
`attempts`; unique `(user_id, summary_id)`; service role only): queue of activity files pushed by Garmin and not yet imported. Migration `20270119000000_garmin.sql`.

`public.connections` (unique `(user_id, provider)`, provider `intervals`|`strava`|`wahoo`|`garmin`): `external_athlete_id`, secrets
`api_key` (Intervals), `access_token`/`refresh_token`/`token_expires_at` (Strava, Wahoo, Garmin), `status`
(`active`|`error`|`disconnected`), `last_error`, `last_synced_at`, `backfill_days` (default 30, NULL = full history),
`created_at`, `updated_at`. RLS: own rows; clients have `SELECT` only on the non-secret columns (column grants), so
secrets are readable only with the service role. Existing `profile_secrets` Intervals credentials are copied in
idempotently (`profile_secrets` is not dropped; the sync route falls back to it when `SUPABASE_SERVICE_ROLE_KEY` is
not configured, and `POST /api/connections/intervals` then mirrors the key there).

Own-row `SECURITY DEFINER` functions (execute for `authenticated`): `connect_intervals(p_athlete_id, p_api_key,
p_backfill_days default 30)`, `disconnect_connection(p_provider)` (clears all secrets, status `disconnected`; also clears
legacy `profile_secrets` Intervals fields), `set_connection_backfill(p_provider, p_backfill_days)`,
`record_connection_result(p_provider, p_error default null)` (null = success: status `active`, `last_synced_at = now()`).

API: `POST|PATCH|DELETE /api/connections/intervals` (connect after validating against Intervals.icu / set backfill /
disconnect). `/api/sync/intervals` `list` uses `backfill_days` (`backfillOldest()` in `src/lib/connections.js`).
Server helper: `loadIntervalsConnection({ supabase, userId }) -> { athleteId, apiKey, backfillDays, status, source }`
in `src/lib/server/connections.js`; `getServiceClient()` returns null without `SUPABASE_SERVICE_ROLE_KEY`.

## Automatic Intervals.icu sync (`20261027000000_intervals_auto_sync.sql`)
- `public.sync_settings(key, value, updated_at)` — service-role-only (RLS on, no client grants). Rows: `cron_token`
  (random, generated in the migration, never in the repo) and `app_base_url` (`https://www.velocity-stack.app`, set by `20261030000000_app_base_url_canonical_host.sql`;
  edit the row to repoint; if empty/missing the cron job is a no-op).
- `connections.last_attempt_at` — claim/ordering column for sync runs (not exposed to clients).
- `sync_trigger_intervals()` (SECURITY DEFINER, not executable by clients): if an active Intervals connection exists,
  `net.http_post` (pg_net) to `{app_base_url}/api/sync/intervals/run` with header `x-sync-token: <cron_token>`.
  pg_cron job `intervals-sync`, `*/15 * * * *`.
- `record_connection_result_for(p_user_id, p_provider, p_error default null, p_fatal default false,
  p_synced_at default null)` — service_role only. Success clears the error; `p_fatal` sets status `error` (cron then
  skips it until the user reconnects or runs a manual sync); non-fatal only records `last_error`; `p_synced_at` moves the
  cursor. Reusable for Strava (`p_provider = 'strava'`).
- `set_connection_backfill` resets the backfill state (see "Newest-first backfill") and `last_attempt_at`; it no longer
  touches the forward cursor `last_synced_at`.

Endpoint `POST /api/sync/intervals/run` (`maxDuration` 60 s, needs `SUPABASE_SERVICE_ROLE_KEY`, 503 otherwise):
- cron mode: header `x-sync-token` verified against `sync_settings.cron_token`; processes up to 10 active connections not
  attempted in the last 10 min, least recently attempted first.
- manual mode: `Authorization: Bearer <user token>`; syncs only the caller's connection, 429 within 60 s of the last attempt.
- Per connection (`src/lib/server/intervalsSync.js`): a forward phase lists rides since `last_synced_at` minus 2 days and
  imports them; then a backfill phase imports history newest to oldest (see "Newest-first backfill"). Rides already
  imported are dropped by external id, imports go through `importActivity` (duplicates skipped, Strava copies upgraded,
  unique violation 23505 = skipped); Intervals.icu imports 4 rides in parallel, the cap is the 45 s deadline, not a fixed
  count. 401/403/404 => status
  `error` with a message; other failures keep the status and only set `last_error`. One failing connection or ride never
  blocks others. Pure logic: `src/lib/syncPlan.js`.

## Newest-first backfill and Strava budget (`20261110000000_backfill_cursor_strava_budget.sql`)
- `connections.last_synced_at` is only the **forward** cursor (ongoing new rides; set to the run start when the forward
  phase finished). History uses separate, client-readable columns: `backfill_cursor` (TIMESTAMPTZ; everything newer than it
  inside the window is handled, NULL = start at the newest ride), `backfill_complete` (BOOLEAN, default false),
  `backfill_imported` (INT) and `backfill_total` (INT, known for Intervals.icu; NULL for Strava).
  Existing rows with `last_synced_at` are marked `backfill_complete = true` (the old oldest-first cursor already covered
  history; the forward sync catches the rest).
- Forward sync always runs first, so new rides never wait for an old backfill. The backfill lists the window
  `[backfillOldest(backfill_days), cursor]` (Intervals.icu: one list sorted newest-first; Strava: paginated newest-first
  with `before`), imports newest-first and moves the cursor backwards. Known rides are skipped, so overlaps are harmless.
- `set_connection_backfill` and reconnecting (trigger `trg_reset_backfill_on_reconnect`) reset cursor/complete/counters;
  already imported rides are skipped by external id, so nothing is imported twice and a longer window extends the history.
- `record_backfill_progress(p_user_id, p_provider, p_backfill_days, p_cursor, p_complete, p_imported_delta, p_total)` —
  service_role only; ignored if `backfill_days` changed meanwhile.
- `strava_rate_budget` — single row (id = 1), RLS on, no client grants. App-wide Strava usage from the
  `X-ReadRateLimit-*`/`X-RateLimit-*` headers: 15-minute and daily counters (read and overall) with limits (defaults
  200/2000 and 400/4000). `record_strava_rate_usage(...)` (service_role only) merges observations inside the current window
  (15-min windows at :00/:15/:30/:45, daily at 00:00 UTC) and resets counters when the window rolled over.
- Budget rules (`src/lib/stravaBudget.js`): backfill may use at most 60% of the 15-minute and 70% of the daily read limit;
  the remainder is reserved for live (webhook/new-ride/forward) sync. Every Strava run checks the budget first and stops
  cleanly (no error) when exhausted. Strava backfills are round-robin (least recently attempted first) with an equal share
  of the remaining backfill budget per rider (max 10 rides per turn).
- Chaining: a run that ended with work left and progress made triggers the next run immediately (cron token, fire and
  forget, `{ "chain": n }` body, max depth 20, 3 s minimum gap); Strava stops chaining when the backfill budget is spent.
  The 15-minute cron stays the safety net.

## Strava (`20261028000000_strava.sql`, #109 step 5)
- `sync_settings.strava_webhook_verify_token` — random, generated by the migration (service-role only, never in the repo);
  echoed to Strava when it validates the webhook subscription (`GET /api/webhooks/strava`).
- `sync_trigger_strava()` + pg_cron job `strava-sync` (`*/15 * * * *`): fallback polling, `POST {app_base_url}/api/sync/strava/run`
  with the shared `cron_token` (no-op without active Strava connections). `/api/sync/intervals/run` and `/api/sync/strava/run`
  share `src/lib/server/syncRoute.js` (cron mode may take `{ "userId": ... }` to sync a single rider; manual mode = caller).
- Strava `connections` rows use `external_athlete_id` (Strava athlete id), `access_token`, `refresh_token`,
  `token_expires_at`; tokens are refreshed 5 min before expiry (`getFreshAccessToken`) and persisted. Revoked/invalid
  grants or a 401 set status `error` (UI asks to reconnect); HTTP 429 or nearly exhausted `X-RateLimit-*` budgets stop the
  run non-fatally and resume on the next one.
- OAuth: `GET /api/connections/strava/authorize` (Bearer auth; returns `{ url }`, scope `activity:read_all`, HMAC-signed
  state bound to the user, 10 min expiry, keyed with `STRAVA_CLIENT_SECRET`) and `GET /api/connections/strava/callback`
  (verifies state, exchanges the code, upserts the connection with the service client, redirects to `/settings?strava=<flag>`).
  `GET|PATCH|DELETE /api/connections/strava`: configured flag / backfill / disconnect (best-effort Strava deauthorization).
- Adapter `src/lib/server/stravaProvider.js` (`source: 'strava'`): lists Ride/VirtualRide/... activities since a date
  (paginated), uses the list item (name, start_date(_local), elapsed/moving time; the import needs nothing else from the detail endpoint) and fetches only streams (no .fit); the detail endpoint is called only as a fallback for ids not seen in a list which are resampled to 1 Hz and analysed by `analyzeStreams`;
  `start_time`/`elapsed_time_s` come from the Strava activity so duplicate detection works. Pure helpers: `src/lib/strava.js`.
- Webhook `POST /api/webhooks/strava` (`src/lib/server/stravaWebhook.js`): activity create/update for a known athlete resets
  `last_attempt_at` and triggers that rider's sync (delete events are ignored); `athlete` events with
  `authorized=false` are verified against Strava before the connection's tokens are cleared (status `disconnected`).
  Webhook subscription: created automatically on the first rider connect, or `POST /api/webhooks/strava/subscribe`
  (signed in, or `x-sync-token`); idempotent (Strava allows one subscription per app).
- Priority: Intervals.icu (3) > Strava (2) > manual (1), but only Strava copies are ever replaced. Strava arriving after
  Intervals (or after a manual upload) is dropped before fetching (`selectNewRides`) or skipped by the DB guard; Intervals
  arriving after Strava replaces the Strava copy (`upgraded`).

See [integrations.md](integrations.md) for the user-facing flow, env vars and setup.

## Calendar (`/calendar`)

Month calendar of a rider's activities (Monday-start weeks). Each week row ends with a prominent summary card (time, distance, count); on mobile it is a bar under the week.
`ActivityCalendar` takes an optional `riderId` (defaults to the signed-in user) and a `fetchEvents` function, so a
coach view can reuse it later. Only the visible range is queried (`activity_date >= start AND < end`) with a minimal
column list; days are bucketed in the browser's local time. Day cells hold generic events (`kind: 'activity' | 'planned'`)
so planned workouts can be added alongside activities. Pure logic lives in `src/lib/calendar.js`. Day cells also carry calendar notes (see below).

## Coaching (`20261129000000_coaching_relationships.sql`)

`coaching_relationships(id, coach_id, rider_id, status pending|active|declined|ended, initiated_by, created_at, responded_at, ended_at, ended_by)`.
RLS is on and clients hold no table privileges; all reads/writes go through SECURITY DEFINER RPCs
(`invite_athlete`, `request_coach`, `accept_coaching`, `decline_coaching`, `end_coaching`, `my_coaching`,
`coaching_status_with`, `get_athlete_profile`). One active coach per rider (partial unique index).
`is_coach_of(rider)` is block-aware and drives extra SELECT policies on activity curves, template runs/templates,
PBs, aero tests, ftp/weight/lactate/power-zone history, and the `shared_activities` view / `can_view_activity`
(photos). The base `activities` table stays owner-only; coaches read the masked view. See [coaching.md](coaching.md).

## Coach edits (`20261130000000_coach_edits.sql`)

- History tables (`ftp_history`, `weight_history`, `lactate_threshold_history`, `power_zone_history`) gain
  `changed_by UUID`, `changed_at TIMESTAMPTZ`, `set_by_coach BOOLEAN` (trigger `stamp_history_row`, always computed from
  `auth.uid()`); `profiles` gains `training_set_by`, `training_set_at`, `training_set_by_coach` (trigger
  `stamp_profile_training`, set only when a training default changes).
- Coach write policies `*_insert_coach/_update_coach/_delete_coach` on those four tables (`is_coach_of(user_id)`).
  `coach_update_athlete_profile(p_rider, p_changes)` is the only coach write path to `profiles` (whitelist of four fields).
- `coach_edits(id, rider_id, coach_id, table_name, row_id, action, old_values, new_values, created_at)`: audit trail
  written by triggers (`audit_history_row`, `record_coach_edit`); SELECT for the rider and (while active) the coach.
- `notifications.type` gains `coach_edited` (max one unread per user/actor, `uq_notifications_coach_edited_unread`).
- `get_athlete_profile` now also returns the training stamp; `coach_dashboard()` lists active athletes with last activity
  and 7-day volume.

`template_executions` also has `by_coach`, `run_by_coach_id`, `coach_key` (uniqueness with activity+template) and name/slug/category
snapshot columns; see *Coach template runs* in coaching.md.

## Calendar notes (`20261205000000_calendar_notes.sql`)

`calendar_notes(id, rider_id -> profiles ON DELETE CASCADE, note_date DATE, title TEXT 1-80, body TEXT <= 1000, created_by / updated_by -> profiles ON DELETE SET NULL,
set_by_coach BOOLEAN, created_at, updated_at)`, index `(rider_id, note_date)`. RLS: SELECT/INSERT/UPDATE/DELETE for `rider_id = auth.uid()` or `is_coach_of(rider_id)`.
Client grants are column-level (INSERT: rider_id, note_date, title, body; UPDATE: note_date, title, body); trigger `calendar_notes_stamp` trims text, stamps
`created_by` / `updated_by` / `set_by_coach` / timestamps from `auth.uid()`, pins `rider_id`, and caps 20 notes per rider and day. Notes survive the end of coaching and the deletion of the
coach account (FK `SET NULL`). See *Calendar notes* in coaching.md.



## Calendar races (`20261210000000_calendar_races.sql`)

`calendar_races(id, rider_id -> profiles ON DELETE CASCADE, race_date DATE, race_time TIME NULL, name TEXT 1-80, discipline TEXT ride|track|other, priority TEXT A|B|C,
location TEXT <= 120, format_note TEXT <= 200, notes TEXT <= 1000, activity_id -> activities ON DELETE SET NULL, created_by / updated_by -> profiles ON DELETE SET NULL,
set_by_coach BOOLEAN, created_at, updated_at)`, index `(rider_id, race_date)`, unique partial index on `activity_id`. RLS for `rider_id = auth.uid()` or `is_coach_of(rider_id)`
(SELECT/INSERT/UPDATE/DELETE). Client grants are column-level (INSERT: rider_id, race_date, race_time, name, discipline, priority, location, format_note, notes, activity_id;
UPDATE: the same without rider_id). SECURITY DEFINER trigger `calendar_races_stamp` trims text, verifies the activity belongs to the race's rider, stamps authors / timestamps
from `auth.uid()`, pins `rider_id` and caps 10 races per rider and day. See *Calendar races* in coaching.md.

## Planned workouts (`20261206000000_planned_workouts.sql`)

`planned_workouts(id, rider_id -> profiles ON DELETE CASCADE, workout_date DATE, discipline ride|track|gym|run|other (CHECK widened by 20270123000000; run activities link only to run workouts, enforced client-side; run workouts have no load estimate and are not pushed to Wahoo/Garmin; Intervals.icu type `Run`), title 1-80, description <= 2000,
structure_dsl TEXT <= 4000, structure_manifest JSONB <= 20 kB, source_template_name TEXT, status planned|skipped, activity_id -> activities ON DELETE SET NULL (unique where not null),
created_by / updated_by -> profiles ON DELETE SET NULL, set_by_coach, created_at, updated_at)`, index `(rider_id, workout_date)`.
- The structure is a **snapshot copy** of a template's `dsl_source` + `manifest` (no template id / FK; only the template name for display).
- RLS: SELECT/UPDATE/DELETE for `rider_id = auth.uid()` or `is_coach_of(rider_id)`; there is **no INSERT policy** (creation is via RPC only).
  Client UPDATE grant: `workout_date, discipline, title, description, status`. Structure, link and stamps cannot be named by clients.
- Trigger `planned_workouts_stamp` stamps `created_by` / `updated_by` / `set_by_coach` from `auth.uid()`, pins `rider_id`, trims text, caps 20 workouts per rider and day,
  and verifies that a linked activity belongs to the same rider. CHECK: a linked workout is never `skipped`.
- SECURITY DEFINER RPCs (pinned `search_path`, `auth.uid()` + `is_coach_of` checked, not executable by `anon`): `planned_workout_create(rider, date, discipline, title, description, dsl, manifest, template_name)`,
  `planned_workout_set_structure(id, dsl|NULL, manifest|NULL, template_name)` (migration `20261207000000`; no table reads of `analysis_templates`), `planned_workout_duplicate(id, date)`, `planned_workout_link(id, activity)`, `planned_workout_unlink(id)`.
  A template is snapshotted server-side from the **caller's own or a system** template only.
- Status shown in the UI: completed (linked) / skipped / missed (derived: past, unlinked, not skipped; never stored) / planned. See *Planned workouts* in coaching.md.

## Intervals.icu push (`20261208000000_planned_workout_intervals_push.sql`)
- `planned_workout_pushes(workout_id PK (no FK: tombstones outlive the workout), rider_id -> profiles ON DELETE CASCADE, intervals_event_id, pushed_hash,
  pushed_at, pushed_date, push_status pending|pushed|error|pending_delete, attempted_hash, last_error, last_attempt_at, claimed_until, warnings JSONB)`.
  RLS: select for the rider / active coach (never `pending_delete`); no client writes (service_role only).
- `link_source` (`auto|manual|NULL`) and `auto_link_suppressed` (set by any unlink) are maintained by `planned_workouts_stamp`; `planned_workout_auto_link` (`20261231000000`) links new activities, see docs/coaching.md.
- Trigger `planned_workouts_push_tombstone` (AFTER DELETE): a pushed workout leaves a `pending_delete` row, a never-pushed one leaves nothing.
- `connections` gains non-secret `push_planned_workouts` (default FALSE), `planned_push_attempt_at`, `planned_push_at`, `planned_push_error`
  (SELECT granted to authenticated; written by `set_planned_push_enabled(bool)` / the service role). Trigger `connections_reset_planned_push`
  clears the flag and the rider's mappings on disconnect or athlete change.
- RPC `planned_push_context(p_rider)` -> `{connected, auto_enabled, is_self}` for the rider / active coach. Cron `planned-workout-push` via `sync_trigger_planned_push()`.

## Onboarding and news state (`20261211000000_user_onboarding_state.sql`)
`user_onboarding_state(user_id PK -> profiles ON DELETE CASCADE, welcome_seen_at, onboarding_dismissed_at, news_seen_through TEXT, created_at, updated_at)`. Own-row SELECT/UPDATE
RLS only (no coach/admin read, no client INSERT/DELETE); column-level UPDATE grant; trigger keeps `news_seen_through` monotonic. Created by a trigger on `profiles` or
`ensure_my_onboarding_state()`; existing accounts are backfilled as onboarding done and news seen up to the migration date. See docs/news.md.

## Activity comments (`20261204000000`, `20261212000000`, `20261214000000`, `20261215000000`)
`activities.comments_enabled` (default true), `activity_comments` (flat stream, nullable `reply_to`, 1..2000 chars, `edited_at`),
`activity_comment_mentions`, `activity_comment_log` (rate limit), `comment_reports`, `activity_comment_reads`. Readable by everyone
who can see the activity (owner, active coach incl. private activities, others per `visibility`, blocks win); written **only** via
SECURITY DEFINER RPCs. Notifications `activity_comment` / `comment_mention` (one unread per user + activity). Details: docs/comments.md.

## Activity reactions (`20270138000000`)
`activity_reactions(activity_id, user_id, type, created_at)`, PK (activity, user, type), `type` CHECK list (only `respect` today; extend the CHECK for more).
No client table access; writes only via `set_activity_reaction(activity, on, type)` (SECURITY DEFINER: needs `user_can_view_activity`, never own activity, no bots,
owner's `profiles.reactions_enabled`, 60/hour and 300/day via `activity_reaction_log`). Reads: `activity_reaction_info(ids)` (counts for visible activities only, so coach
views and private activities do not leak) and `activity_reactors(activity)` (owner only). Notification `activity_reaction` (`notifications.event_count`; one unread per owner +
activity, at most once per reactor via `activity_reaction_notified`; skipped when `profiles.reaction_notifications` is off). Details: docs/reactions.md.

## Gear inputs (chainring x cog)
Every gear input uses one component, `src/components/GearPicker.js`, and the helpers in `src/lib/gear.js` (one shared range of 8-100 teeth, parse/validate/ratio/gear inches/development). There are no presets.
- Gear is optional wherever it is stored (`activities`, `personal_bests`, `profiles.default_*`): empty is valid and means "no gear"; one field without the other is a validation error. Nothing falls back to 58/14 for stored data, including server-side imports.
- New uploads / bulk imports / PBs prefill from the signed-in rider's saved default only when one is set (`useGearState`, `fetchGearDefault` filter by the explicit owner id; coach context must pass the athlete's id, never their own).
- Calculators (Pursuit, Gear Architect) use the saved default, else a calculator-only start gear (`CALCULATOR_GEAR_START`, `PURSUIT_GEAR_START`) that is never saved.
- Pursuit Strategist's authenticated "Use my pacing" option (`src/lib/pacingCurve.js`) reads `personal_bests` rows of the same discipline and exact distance and takes the median relative lap-time profile of those with `lap_times` (resampled when the lap count differs, lightly smoothed). It reshapes lap times while keeping the target total; lap 1 is the recency-weighted average (half weight per 12 months, `FIRST_LAP_HALF_LIFE_MONTHS`) of the actual first laps of records with the same lap count/length (`weightedFirstLap`), clamped to [average lap, 40% of the target], and laps 2..N absorb the difference (no matching record: the shape-based lap 1 is kept), and the page draws a line chart of lap time per lap for "My pacing" vs the "Generic plan" (`lapTimeRange`: Y range from laps 2..N of both curves, lap 1 clipped with a marker); with no records or no usable splits it falls back to the generic model with a reason. No migration; power/speed variants are not possible as no such series are stored.

## Ride type and multiple gears (`20261225000000_ride_type_and_gears.sql`, #279)
- `ride_types` is an extensible lookup (`road`, `track`); `activities.ride_type` is a nullable FK. **Unset is treated as road** (`effectiveRideType`); there is no backfill and no auto-detection. `profiles.default_ride_type` (default road) is applied to new uploads, bulk imports and server-side imports (Intervals/Strava) unless the importer picks a type. The rider can change the type in both directions.
- Gear UI, gear-derived speed and gear prefills apply to **track** rides only. Switching to road keeps stored gear, hidden, not deleted. An unset (NULL, legacy) type is **road**, like everywhere else. **One rule** (`activityHasGear` in `src/lib/rideType.js`) decides whether stored gear counts: activity detail and feed, Gear Architect race records (`gearsUsed`) and PB Vault prefill (`gearForRange`) all use it, so a ride that is not a track ride never counts a stored chainring/cog (a road race is not a 58x14 record). The race tag never sets gear. `20270102000000_clear_default_gear_non_track.sql` cleared legacy auto-defaulted 58x14 (road/NULL type, no gear list, no `gear_set_by` stamp, no velodrome).
- `activities.gears` (jsonb, max 8 `{id, chainring, cog, note}`) and `activities.gear_segments` (jsonb, max 64 `{start_s, end_s, gear_id}`, elapsed seconds, ascending, non-overlapping). Time not covered by a segment uses the first (primary) gear. Validation lives in the `guard_activity_gears` trigger and mirrors `validateGearConfig` in `src/lib/gearSegments.js`.
- Back-compat: the trigger mirrors `gears[0]` into `activities.chainring`/`cog`, so existing readers keep working. With no `gears`, the legacy columns act as one virtual primary gear (`resolveGears`). Removing all gears clears `chainring`/`cog`.
- Stamps `gear_set_by`, `gear_set_at`, `gear_set_by_coach` are written by the trigger from `auth.uid()`; clients cannot forge them. `shared_activities` exposes the new columns.
- Derived speed (`speed_source = 'derived_from_cadence'`) is stored for the primary gear at import. With 2+ gears and segments the activity page recomputes speed and speed-dependent stats at display time with the gear active each second (`withSegmentSpeed`); one gear is exactly as before.
- PB Vault prefill (`buildPbPrefillFromEffort`) takes the gear active for most of the effort window (`gearForRange`). Aero Lab has no activity-based prefill, so it is unchanged.

## Race tag and Gear Architect records (`20261230000000_activity_race_tag.sql`, #294)
- `activities.is_race` is the **race tag**. It is set manually (rider, or the active coach through `set_activity_race()`; stamped `race_set_by` / `race_set_at` / `race_set_by_coach` from `auth.uid()`, audited in `coach_edits` and notified like other coach edits) **and** automatically when the activity is linked to a calendar race (`calendar_races.activity_id`, trigger `sync_race_tag`).
- `race_tag_auto` is TRUE only while the tag exists solely because of a link. **Unlinking (or deleting the race) removes an auto tag and never a manual one**; any manual set or clear makes the tag manual (clients cannot forge the flag or stamps). Linking an already tagged ride changes nothing; relinking after a manual clear tags again. Auto changes stamp `race_set_at` only (no author).
- No backfill, except activities already linked to a calendar race (tagged auto). `shared_activities` exposes the new columns. Coaches have no UPDATE policy on `activities`; `set_activity_race` is the only coach path.
- **Gear Architect** (`/gears`, `src/lib/gearRecords.js`, `GearRecords` component) shows, for the selected gear and the signed-in rider only (queries filter by owner explicitly): PB Vault records with that chainring/cog, and race-tagged rides that used it as primary gear **or** in any gear segment (`gearsUsed`). There is no all-rides toggle. Each record shows gear, date, event/venue (a linked calendar race's name and location, else the activity title and velodrome / the PB's event and track) and results (PB: time; race ride: average and max power, time). Road rides (explicit type without gear) count no gear.

## Template run analysis and the re-run job (#283)

**Stored per-effort fields** (`src/lib/templateComparison.js`, written by `evaluateTemplate`, purely additive; `dropoff_pct` is kept):
- on work efforts: `rep` (1-based, by start time), `pct_of_best`, `delta_vs_rep1_pct`;
- `summary.rep_analysis` (object, `v` = format version): `metric`, `lower_is_better`, `reps_detected`, `reps_expected`, `missing_reps`, `low_reps`,
  `first_half_avg`, `second_half_avg`, `half_fade_pct`, `worst_rep`, `worst_rep_index`, `worst_rep_pct_below_best`, `slope_pct_per_rep`, `cv_pct`.
Runs without these fields keep working: the UI derives everything from `efforts[]`/`summary` (`analyzeRun`) and only a "lacking per-effort data" count differs.

**`template_reference_prefs`** (`20261228000000`): `(user_id, scope_id, template_slug)` -> `mode` (`previous` | `pb` | `median5` | `custom`) and `custom_execution_id` (plain UUID, no FK).
`user_id` is always the caller; `scope_id` is the caller or an athlete he actively coaches (`is_coach_of`). SELECT/UPDATE/DELETE only on own rows. The client also keeps a localStorage copy.

**Re-run job** (`20261228010000_template_rerun_job.sql`, `src/lib/server/templateRerun.js`): all tables and functions are service-only (RLS on, no client grants).
- `template_execution_backups(execution_id, efforts, summary, original_updated_at, verified_at, restored_at)` is written by `template_rerun_apply` in the same transaction as the update and never overwritten.
- `template_rerun_items(execution_id, dry_run, status done|skipped|failed|restored, reason, warning, attempts, efforts_before/after, ...)` is the report.
- `template_rerun_control` (single row): `state` idle|running|paused, `mode` apply|dry_run, `cursor`, `lease_until`, and the baseline recorded when the migration ran (`baseline_total`, `baseline_without_per_effort`).
- `template_rerun_apply` only changes `efforts`/`summary`; it verifies that id, activity link, owner, `created_at`, `updated_at`, `by_coach`, `run_by_coach_id`, `coach_key` and the name/slug/category snapshot are identical afterwards (otherwise rolls back). A run with a backup returns `already_done`; an `updated_at` that changed meanwhile returns `changed`. No rows are inserted, so no duplicates; PB Vault is not touched.
- `template_rerun_restore(id)` puts the backup back. pg_cron `template-rerun` (every 5 min) POSTs `/api/admin/template-rerun/run` with the shared cron token only while the state is `running`.

## Fitness / Fatigue / Form (#290, phase 1)
No new tables or columns: computed on read in `src/lib/fitnessForm.js` from `activities` rows (`activity_date`, `training_load`, times, `avg_hr`, `lt2_hr_at_activity`) filtered by `user_id`, paginated past the 1000-row cap, over the displayed range plus a 180-day warm-up.
- Daily load = sum of that local day's rides. Stored `training_load` (power, FTP in effect on the ride date at import) is used as-is.
- Rides without it get an hrTSS-style **estimate** `hours x (avgHR / LT2 HR)^2 x 100` (intensity capped at 1.15; LT2 HR from the ride's snapshot, else `lactate_threshold_history` on that date). No threshold HR/average HR, under 5 min, or implausible values -> skipped (no duration-only guess). Estimates are in memory only and flagged in the UI; `training_load` is never written. No max HR is stored anywhere, so max-HR based estimates are not used.
- Fitness (CTL) = EWMA with tau 42 d, Fatigue (ATL) tau 7 d (`x += (load - x) / tau`, seeded at 0, rest days = 0). Form = previous day's Fitness - Fatigue. Ramp = Fitness change over 7 days (warning > 8/week). "Building baseline" while the first activity is < 42 days old.
- UI: `FitnessCard` (dashboard), `/fitness` (6w/12w/6m/1y, race markers from `calendar_races`). The helpers take plain rows, so the coach view (phase 2, consent-respecting, rider id passed explicitly) can reuse them.

## Fitness / Fatigue / Form, coach view (#290, phase 2)
New function `coach_fitness_activities(p_riders uuid[] default null, p_days int default 365)` (SECURITY DEFINER, `authenticated` only; `p_days` clamped 1..800): per-ride load inputs of the caller's active athletes, ordered by (rider, date, id) for `.range()` paging, plus the athlete's resolved `lthr` and `first_activity_at` (whole history, for the baseline flag). No new tables or policies. See docs/coaching.md.

## Swims (`20270185000000_swim_sport.sql`)
- `activities.activity_type` also allows `swim` (CHECK widened); new `ride_types` rows `pool_swim` and `open_water_swim` hold the flavour. `coach_fitness_activities` includes swims so coach fitness charts match the rider's own (TL from HR, else the default swim intensity, see docs/integrations.md).

## Activity type and gym sessions (`20270113000000_activity_type.sql`, #326 layer 1)
- `activities.activity_type` (`'ride'` default for every existing row | `'gym'`) and `activities.calories` (kcal, optional). Index `(user_id, activity_type, activity_date DESC)`.
- A gym session has no track, ride type, gear, power/speed/cadence curves, route or load. Kept: start, elapsed/moving time, avg/max HR, calories, the `HeartRate` curve and `time_series.heartrate` when the source has them (`src/lib/gymAnalysis.js` `prepareAnalysis`, applied on every ingestion path).
- Ride-only readers filter `activity_type = 'ride'`: the week stats card (fitness/fatigue/form now also include scored gym sessions, see Gym load below). The calendar shows gym sessions with discipline `gym`; they link only to `gym` planned workouts and rides never link to gym workouts. `shared_activities` exposes both new columns.
- Gym-vs-ride audit (`20270115000000_gym_not_rides.sql`): `rider_stats.public_ride_count`, `coach_dashboard()` week figures (new `week_gym_count`) and `get_athlete_baseline_curves` count rides only. Also ride-only: Strava repair gap queries, template batch search, gear race-ride records, race linking and planned-workout linking (gym only links to gym workouts). The calendar chip, feed title and session search label gym sessions as "Gym". Track sessions (non-gym with a `track_id`) are labelled "Track" (velodrome icon, amber) in the calendar, feed, search and activity detail via `isTrackActivity`/`activityChipLabel`; The edit dialog's activity type dropdown is Road / Track / Gym: Gym sets `activity_type='gym'` (clears the velodrome, hides gear) and unlinks a ride-workout link; switching back sets `'ride'` and unlinks a gym-workout link. Track is visual only, no column: they stay `activity_type = 'ride'` and are analysed like rides.
- Bar-velocity data is #327 (not built).

## Sport types (`20270120000000_sport_types.sql`)
- One source-independent model in `src/lib/sportType.js`: every provider (Strava, Intervals.icu, Wahoo, Garmin, .fit upload/bulk/SRM) is mapped to a canonical sport (road, mtb, gravel, ebike, indoor, virtual, run, trail_run, treadmill_run, gym). The same keys drive workload, calendar/feed icons, labels and tags.
- `activities.activity_type` is now `ride | run | gym` (CHECK widened). The flavour lives in `activities.ride_type` (new `ride_types` rows: `mtb`, `gravel`, `ebike`, `indoor`, `virtual`, `run`, `trail_run`, `treadmill_run`); no new activity column. A detected non-road flavour wins over the rider's default ride type; plain road rides keep it.
- Runs: stored without cycling power load, track, gear; load is the hrTSS estimate in `fitnessForm.activityLoad` (avg HR vs LT2 HR; no HR/threshold -> skipped). Fitness queries and `coach_fitness_activities` read `ride` and `run`. Runs are excluded from PBs, stats, planned-workout and race linking.
- `garmin_activity_events.activity_type` keeps the Garmin type pushed with the file (null = decide from the FIT sport).
- Existing activities are not reclassified.

## Gym exercises and sets (`20270114000000_gym_sets.sql`, #326 layer 2)
- `gym_exercises(id, activity_id -> activities ON DELETE CASCADE, user_id, position, name, category, subtype)` and `gym_sets(id, activity_id, exercise_id -> gym_exercises ON DELETE CASCADE, user_id, position, set_type active|rest, start_time, duration_s, reps, weight_kg, metrics jsonb '{}')`. `position` is unique per activity (sets are numbered across the whole session). `metrics` is reserved for per-set extras so per-rep data (#327) can be added later without schema churn.
- Filled only from `.fit` files that carry `set` / `exercise_title` messages: `api/analyze.py` returns them raw as `strength`; `src/lib/gymDetail.js` (`buildGymDetail`) groups consecutive sets of the same exercise, names them (title, else FIT subtype/category) and `prepareAnalysis` exposes it as `gym`. Strava and Intervals summaries (no file) have no rows: session summary + HR only.
- RLS: owner insert/update/delete; select for everyone who can see the activity (`can_view_gym_detail` -> `user_can_view_activity`: owner, active coach, public/followers per visibility, blocks win).
- `activities.gym_detail_checked_at`: stamped when sets were looked for in the file; the bounded repair (`src/lib/server/gymRepair.js`, 3 sessions per sync run, Intervals.icu / Wahoo only, never a Strava request) re-reads gym sessions imported by layer 1 that lack the stamp.
- The migration re-opens finished backfills once (Strava, Intervals.icu, Wahoo) so history synced before #328 picks up gym sessions; rides are skipped by external id and the normal backfill quotas / Strava budget bound the work. Gym sessions uploaded manually before layer 2 are not re-read.

## Gym editing (`20270116000000_gym_editing.sql`, #335)
- New `gym_sets` columns: `kind` (working|warmup|drop|failure, default working), `rest_s`, `rpe` (1-10, steps of 0.5; primary effort measure), `rir` (0-10, optional), `tempo` (`3-1-1-0`), `side` (left|right, NULL = both), `load_mode` (weighted|bodyweight|assisted), `notes`. `set_type` stays active|rest (imports); edited sessions hold only active sets and keep rest in `rest_s`. `gym_exercises` gets `notes` and `name_key` (generated: lower-cased, whitespace-collapsed name, for grouping / analysis, #336).
- Optional velocity fields live in `gym_sets.metrics`: `mean_velocity_ms`, `peak_velocity_ms`, `velocity_loss_pct`, `rom_cm` (hidden in the UI unless present or enabled; #327 import can fill the same keys). Weights are always stored in kg; kg / lb is a per-device display choice (no profile unit setting exists).
- Exercise names are free text; the editor suggests the rider's own previous names (owner-scoped query on `gym_exercises.name`). No seeded library.
- Write path: `save_gym_session(p_activity, p_exercises jsonb)` (SECURITY DEFINER) replaces the whole detail atomically for the owner or the ACTIVE coach (`is_coach_of`); everyone else, and missing ids, get "Activity not found". Table CHECKs validate every value. Coach edits are audited in `coach_edits` (`table_name = 'gym_sets'`, old/new exercise and set counts) and notify the rider; there is still no coach write policy on the gym tables.
- `gym_session_edits(activity_id PK, user_id, edited_at, edited_by, edited_by_coach)` is the "edited" flag, written only by `save_gym_session` (select follows `can_view_gym_detail`). `replaceGymDetail` (repair / re-import) skips edited sessions, and the RPC stamps `gym_detail_checked_at`, so imported values are never overwritten after an edit. A later rider edit clears the coach label.
- Derived, never stored: volume (reps x kg; bodyweight / assisted load counts as 0), estimated 1RM (Epley, Brzycki available; only for 1-12 reps, warm-ups excluded, always labelled an estimate), best set, totals. Manual sessions: `/gym/new` creates an `activity_type = 'gym'` activity (source `manual`), then opens the editor.

## Exercise catalogue

`exercise_catalogue`: name, generated `name_key`, `aliases`, `alias_keys`, `movement_type` (strength/dynamic/jump), `unilateral`, `set_fields` (reps, weight, height, duration), `category`, `owner_id` (NULL = public, otherwise private to that rider; readable by the rider, their coach and admin). No direct writes: riders use `suggest_exercise()`, which creates a private row plus an `exercise` suggestion (admin approval via `review_suggestion` sets `owner_id` to null). `gym_exercises.catalogue_id` links sessions (auto-linked by name/alias on insert). Set height is stored per set in `gym_sets.metrics.height_cm` (cm, 0–400); weight stays `weight_kg`. Admin: `admin_unmapped_exercises`, `admin_map_exercises` (UI `/admin/exercises`).

## Partner apps / OAuth provider (`20270129000000_partner_oauth.sql`)
`developer_apps` (client_id, optional hashed client secret, exact redirect URIs, scopes, `status` pending|approved|suspended, rate limits, `slug`), `oauth_authorization_codes` (hashed single-use codes, PKCE challenge, 10 min), `oauth_grants` (hashed access/refresh tokens, `family_id` for rotation + reuse detection, `revoked_at`) and `partner_audit_log`, plus `partner_rate_counters` (per-app per-minute hit counters, service role only, incremented by `partner_rate_hit(app)`). Tokens and secrets are SHA-256 hashes; token columns are not readable by riders (column grants), all writes use the service role. Apps are approved manually (set `status = 'approved'`).

`partner_uploads` (`20270130000000_partner_uploads.sql`): one row per upload (app, rider, external_id unique; status processing|completed|duplicate|failed; activity_id; kind json|fit|tcx|gpx). Service role only. `activities.source` also accepts `partner`; `activity_source_priority('partner') = 2` (same as Strava), mirrored in `sourcePriority()`.

## Web Push (`20270137000000_web_push.sql`)
`push_subscriptions` (user_id, unique https `endpoint`, `p256dh`, `auth`, `user_agent` label, created_at, last_used_at): one row per browser/device. RLS: owners can SELECT/DELETE their own rows; there is no INSERT/UPDATE policy, rows are written by `save_push_subscription(endpoint, p256dh, auth, user_agent)` (SECURITY DEFINER, upsert by endpoint, so a device signing in as someone else moves to that user; bots are refused) and removed with `delete_push_subscription(endpoint)`. `notifications.pushed_at` marks delivery (backlog stamped by the migration; reset together with `emailed_at` when a comment refreshes an unread notification). Delivery: trigger `trg_notification_push` + pg_cron `notification-push` (1 min) -> `POST /api/notifications/push/run`. Details: docs/push-notifications.md.

- **`tool_usage_events`** (`20270147000000_tool_usage_and_pb_stats.sql`): anonymous Gear Architect / Pursuit Strategist events (`tool` gear|pursuit, `event`, `logged_in` boolean, optional `discipline`, `distance_m`, `my_pacing`, `reason`, `created_at`). No user id/IP/identifier by design. RLS on and no client grants; written only by `track_tool_event()` (SECURITY DEFINER, anon + authenticated, allowlist, bot exclusion, global 300/min cap), read only by `admin_tool_usage_stats()`, pruned after 90 days by pg_cron `tool-usage-prune`. `admin_pb_vault_stats()` aggregates `personal_bests` for the admin dashboard (no schema change).

## Season recap (`20270149000000_season_recap.sql`)
`season_recap_shares(user_id, season_year, slug)` (RLS on, no client grants) holds the opt-in public link; `season_recap(year)`, `get/enable/revoke_season_recap_share` and the anon `get_shared_season_recap(slug)` are SECURITY DEFINER RPCs. See `docs/season-recap.md`.

## Coach cards (feature flag `coach_module`)
`coach_cards` (one per coach: slug, headline, bio, accent, disciplines, languages, location, `is_public`, `is_listed`, `accepting_athletes`, `max_athletes`), `coach_packages` (text packages: kind subscription/one_time/free, interval, `amount_cents`, currency; reserved `stripe_*` ids), `coach_card_edit_log` (rate limit), `coach_card_reports`. RLS on, no client privileges; all access via RPCs (see docs/coaching.md). Migration `20270152000000_coach_cards.sql`.
`chat_threads` (id = coaching relationship id), `chat_messages` (body ≤ 4000, optional own-activity / planned-workout link, soft delete), `chat_reads`, `chat_log` (rate limit), `chat_reports` (body snapshot). RLS on; only a participant SELECT policy on `chat_messages` (for realtime); everything else via RPCs. Migration `20270154000000_coach_chat.sql`.
`licence_bodies` (admin-maintained body/level list), `coach_licences` (one per coach; status unverified/pending/verified/rejected/expired/revoked; trigger resets verification on change), `licence_audit`. RLS on, no client privileges; private bucket `licence-evidence` (owner + admin read). Migration `20270155000000_coach_licences.sql`.
`coach_billing_accounts` (Stripe Express account per coach, capability flags), `coach_subscriptions`, `payments_ledger`, `stripe_events` (webhook idempotency). RLS on, no client privileges; written only by service-role functions `billing_*`; clients read via `my_billing_status` / `my_rider_subscriptions` (flag enforced). Migration `20270156000000_coach_billing.sql`.

## Morning checks (`20270194000000_morning_checks.sql`)

`morning_checks(id, rider_id, check_date, measured_at, resting_hr_bpm, rmssd_ms, ln_rmssd GENERATED, sleep_score,
legs_score, mood_score, note, source manual|ble, created_at, updated_at)`, one row per rider and day. RLS: rider
read/write, active coach (`is_coach_of`) read only. Column grants for the input columns only. MCP wrappers
`mcp_morning_checks_list`, `mcp_morning_check_create`, `mcp_morning_check_update`, `mcp_thresholds_at`,
`mcp_thresholds_update` (service role only). See [morning-check.md](morning-check.md) and [mcp.md](mcp.md).
WHOOP (`20270195000000_whoop.sql`): nullable device columns `sleep_duration_min` (0-1440), `sleep_efficiency_pct`
(0-100), `bedtime`, `wake_time` (written by the server sync only), source `whoop`; resting HR and the three scores are
nullable for `whoop` rows only (manual / strap rows still need all four). `connections.provider` accepts `whoop`.

## Nordic skiing, ice skating and Other (`20270197000000_ski_skate_other_sports.sql`)
- `activities.activity_type` also allows `ski`, `skate` and `other`; `ride_types` rows `nordic_ski`, `skate_ski`, `backcountry_ski`, `roller_ski`, `ice_skate` and `other` hold the flavour.
- `activities.source_sport` (text, <= 64 chars): the provider's own sport name of an Other activity, used as its label; also the last column of `shared_activities`.
- `coach_fitness_activities` includes the new types (HR-based TL). The migration re-opened finished Strava / Intervals.icu / Wahoo backfills once.
