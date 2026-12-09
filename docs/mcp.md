# MCP connector (Claude and other MCP clients)

Claude (Settings → Connectors → Add custom connector) or any other MCP client can connect to a rider's account, plan
workouts in the calendar and evaluate completed training. It reuses the partner OAuth provider (docs/partner-api.md);
there are no new secrets and no JWT signing.

## Setup (Claude)

1. Sign in, open `/developers` and register an app, e.g. "Claude":
   - Redirect URI: `https://claude.ai/api/mcp/auth_callback` (Anthropic says this may move to
     `https://claude.com/api/mcp/auth_callback` later, so add both).
   - Scopes: tick `profile:read`, `plans:read`, `plans:write`, `activities:read` (all four: Claude requests exactly
     these, see "Discovery", and the authorize request fails if one is missing on the app).
   - Keep it confidential and copy the client secret (shown once).
2. An admin approves the app at `/admin/partner-apps`.
3. In Claude: Settings → Connectors → Add custom connector. URL `https://www.velocity-stack.app/api/mcp`; under
   Advanced settings enter the client id and secret. Connect → the Velocity Stack consent page lists the four
   permissions → Allow.

Riders can disconnect the app on the Connections page (revokes the grants); tokens of a suspended app stop working at once.

User-facing help: the public page `/claude` (what Claude can do, connecting, permissions, tools, example prompts,
privacy). It is the documentation link of the directory listing and the protected resource metadata.

## Claude Connectors Directory

Listing in Claude's directory (claude.ai/directory/manage → Submit new → MCP connector) makes the connector available
to every Velocity Stack user without a custom connector. What it needs from us:

- **Authentication: Anthropic-held client credentials.** Register a dedicated production app at `/developers` (for
  example owned by the team account, not a personal test app): redirect URIs `https://claude.ai/api/mcp/auth_callback`
  and `https://claude.com/api/mcp/auth_callback`, the four MCP scopes, confidential. Approve it, then enter its client
  id and secret in the portal's Authentication step. Every rider then authorizes through that one app.
- **Claude Code** signs in with its Client ID Metadata Document instead (next section), so it needs no app.
- **Listing data:** name, one-liner, description, categories, icon, docs URL `https://www.velocity-stack.app/claude`,
  privacy policy `https://www.velocity-stack.app/privacy`, support contact, company details.
- **Reviewer access:** a test account with a populated history (activities with power and HR, planned workouts, FTP,
  zones, a race), plus confirmation that every tool was run.
- **Tool rules** (checked by `mcpDirectory.test.js`): every tool has a title; read tools `readOnlyHint: true`; every tool
  that changes stored data (`create/update/move/skip/delete_planned_workout`, races, notes, morning checks,
  `update_athlete_thresholds`, `update_gym_session`, `run_template`) `destructiveHint: true`,
  so Claude asks before calling it; names <= 64 characters; no catch-all tool.

## Claude Code and other CIMD clients

`src/lib/cimd.js`: a client may use an https URL as `client_id` (Client ID Metadata Document). Only URLs on trusted
hosts (`claude.ai`, `claude.com`) are accepted, so the server never fetches arbitrary URLs. On the first authorize
request the document is fetched (no redirects, 5 s, 10 kB), validated (`client_id` matches, `client_name`, valid
`redirect_uris`, public client) and stored as an **ownerless, approved** `developer_apps` row (`owner_user_id` NULL,
no secret, the four MCP scopes, slug `cimd-<hash>`, audit event `cimd_registered`). It is re-read at most daily
(`cimd_fetched_at`); a failed fetch keeps the stored row; name / redirect URIs are refreshed, status and scopes are
never touched, so an admin can suspend it at `/admin/partner-apps` like any app. The authorization server metadata
advertises `client_id_metadata_document_supported: true`.

Redirect URIs: a registered loopback `http://localhost/...`, `http://127.0.0.1/...` or `http://[::1]/...` URI matches
on any port (RFC 8252 §7.3; Claude Code listens on an ephemeral port). Everything else is an exact match.

Claude Code: `claude mcp add --transport http velocity-stack https://www.velocity-stack.app/api/mcp`, then `/mcp`.

## Endpoint

`POST /api/mcp` - MCP Streamable HTTP, stateless: every POST carries one JSON-RPC message (or a batch of up to 20)
and gets a JSON response (`202` without body for notifications). No session id, no server-initiated stream:
`GET` / `DELETE` return `405`. Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (the
client's version is echoed when supported). Methods: `initialize`, `ping`, `tools/list`, `tools/call`, `prompts/list`, `prompts/get`. Hand-written
(`src/lib/mcp/protocol.js`), no SDK dependency.

- `Authorization: Bearer <access token>` of the OAuth provider (1 h, refreshed with rotating refresh tokens).
  Missing or invalid: `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp"`
  (plus `error="invalid_token"` when a token was sent).
- `tools/list` only lists tools whose scope the token has (and `get_macro_plan` only when the planner is available).
  A tool called without its scope returns a tool error naming the missing scope.
- Rate limit **per rider**: each `tools/call` counts against `developer_apps.rate_limit_per_user_min` (default 60) for
  that app and rider (`partner_user_rate_hit`, `partner_user_rate_counters`, `20270192000000_mcp_directory.sql`), so one
  directory app shared by all riders never throttles them together. Over the limit → `429` with `Retry-After`,
  logged as `rate_limited` (`window: user_minute`) in `partner_audit_log`.
- Audit: every successful write tool call is logged in `partner_audit_log` as `mcp_write` with `{ tool }`; the admin
  page shows it with the other partner events.
- Usage counters: every known tool call (read or write, success or tool error) is counted per app, UTC day and tool
  by `mcp_usage_hit` for the admin dashboard (docs/admin.md, "Third-party app stats"). Tool name and error flag only.

## Discovery

- `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728):
  `resource` = `<origin>/api/mcp`, `authorization_servers` = `[<origin>]`, `scopes_supported` = the four MCP scopes.
- `GET /.well-known/oauth-authorization-server` (RFC 8414): issuer = origin, `authorization_endpoint` `/oauth/authorize`
  (the consent page), `token_endpoint` `/api/oauth/token`, `revocation_endpoint` `/api/oauth/revoke`, PKCE `S256`
  only, `client_secret_basic` / `client_secret_post` / `none`. No `offline_access` (refresh tokens are always issued).
- The origin comes from the request (`appOrigin`), so previews describe themselves. No dynamic client
  registration: apps are registered at `/developers` and approved by an admin; trusted CIMD clients (Claude Code)
  are created automatically (see above). `resource_documentation` points to `/claude`.

## Scopes

| Scope | Consent label | Tools |
| --- | --- | --- |
| `profile:read` | Read your FTP, weight and units | `get_athlete` |
| `plans:read` | Read the planned workouts, races, notes and morning checks in your calendar (and your training plan) | `list_planned_workouts`, `get_macro_plan`, `list_races`, `list_notes`, `list_morning_checks` |
| `plans:write` | Plan, edit, move, skip and delete workouts, add, edit and delete races and notes, log your morning checks and gym sets, and update your FTP, thresholds and weight | `create_planned_workout`, `update_planned_workout`, `move_planned_workout`, `skip_planned_workout`, `delete_planned_workout`, `create_race`, `update_race`, `delete_race`, `create_note`, `update_note`, `delete_note`, `create_morning_check`, `update_morning_check`, `update_athlete_thresholds`, `update_gym_session` |
| `activities:read` | Read your activities, fitness and analysis results, and run your analysis templates on them | `list_activities`, `get_activity`, `list_templates`, `run_template`, `get_fitness`, `estimate_cp` |

Races and notes are part of the calendar, so they use the calendar scopes `plans:read` / `plans:write` instead of
new scopes: existing connections keep working without re-registering the app or reconnecting (only the consent
labels were extended). Morning checks (shown in the calendar), the threshold update and logging gym sets
(`update_gym_session`) follow the same rule: they
use `plans:read` / `plans:write` and the consent labels say so; no new scope, no reconnect.

Defined in `src/lib/partnerScopes.js` (the `/developers` form and the consent page use them); `developer_apps.scopes`
needs no schema change.

## Tools (`src/lib/mcp/tools.js`)

All inputs are validated before any database access (unknown arguments, UUIDs, `YYYY-MM-DD` dates, ranges <= 366
days, title <= 80, notes <= 2000, discipline `ride|track|gym|run|other`, limits). Database errors are mapped to
short messages (never internals).

- `get_athlete` - FTP (history at today, else profile), weight, W/kg, LT1/LT2, power zones in watts (same
  `computeZones` as the app), upcoming calendar races (goals), and `coached_athletes` for coaches.
- `list_planned_workouts(from, to, athlete_id?)` - status `planned|completed|skipped|missed` (derived like the
  calendar), DSL structure, summary lines, estimated duration and load.
- Planned-workout estimates (`estimated_duration_s`, `estimated_load`, `estimated_load_assumes_thresholds`) come from
  the calendar's own code path: `workoutSummary` / `plannedToEvent` with the RIDER's load context
  (`{ ftpHistory, ltHistory, zoneHistory }`, loaded like `useRiderLoadContext` by `data.loadContext`), so
  `estimated_load` is exactly the "~TL" the calendar shows (watt, zone and %LT bands count; runs have none). The
  context is loaded once per rider, only for the `rider_id` of rows the wrappers returned; when it cannot be loaded
  the estimate falls back like the calendar (only %FTP bands). Every tool that returns planned workouts uses it.
- `create_planned_workout(date, discipline, title, description?, structure?, athlete_id?)` - `structure` is the
  interval DSL (docs/template-dsl.md); it is parsed with the template parser (`parseStructure`) and stored as the
  usual snapshot (DSL + manifest), so the auto push to Intervals.icu / Wahoo / Garmin picks it up on its next cycle.
- `update_planned_workout(id, title?, description?, discipline?, date?, structure?, exercises?)` (`structure: ""`
  removes it, `exercises: []` removes the exercises), `move_planned_workout(id, date)`,
  `skip_planned_workout(id, skipped = true)`, `delete_planned_workout(id)`.
- Gym exercises (`src/lib/mcp/gym.js`). Planned gym workouts (`create_planned_workout` / `update_planned_workout`
  with `exercises`, discipline `gym` only) store the prescription in `planned_workouts.gym_exercises`:
  `[{ name, notes?, sets: [{ kind?, reps?, reps_max?, weight_kg?, duration_s?, rest_s?, rpe?, rir?, tempo?, side?,
  load_mode?, notes? }] }]` (<= 50 exercises, <= 300 sets; `reps_max` makes a rep range). `sets` may also be a count
  with the set fields on the exercise (`{ name: "Back squat", sets: 3, reps: 5, weight_kg: 100 }`); set fields on the
  exercise are defaults for every set. Values are checked with the gym editor's own `buildSavePayload`. Planned
  workouts return `exercises` (each with a one-line `summary` such as `3x5 @ 100 kg`), and the app shows them in the
  planned workout dialog (read only; the dialog has no editor for them yet). Duplicating a workout copies them.
- `update_gym_session(activity_id, exercises)` - replaces the exercises and sets of a completed gym session through
  the app's `save_gym_session` (owner or active coach, coach edits audited, "edited" flag so re-imports keep it), then
  recomputes the gym load (`computeAndStoreGymLoad`, best effort). Same input shape (no `reps_max`). Returns the saved
  detail like `get_activity`.
- `list_races(from, to, athlete_id?)` - calendar races (goals): id, date, time, name, discipline
  (`ride|track|other`), priority (`A` = main goal, `B`, `C`), location, format, notes, linked activity, added by coach.
- `create_race(date, name, discipline = ride, priority = B, location?, notes?, athlete_id?)`,
  `update_race(id, date?, name?, discipline?, priority?, location?, notes?)` (fields left out stay; time, format and
  the activity link are not touched), `delete_race(id)`. Validated with the app's `validateRace` (name <= 80,
  location <= 120, notes <= 1000).
- `list_notes(from, to, athlete_id?)` - calendar notes: id, date, title, text, written by coach.
- `create_note(date, text, title?, athlete_id?)` - the app's notes have a title (<= 80, shown in the calendar cell)
  and a text (<= 1000): without `title` the first line of `text` is the title (cut at 80) and the full text is kept
  when it is longer. `update_note(id, date?, title?, text?)`, `delete_note(id)`. Validated with `validateNote`.
- `list_morning_checks(from, to, athlete_id?)` - morning readiness checks (docs/morning-check.md): id, date,
  measured_at, resting HR, rMSSD, ln rMSSD, sleep / legs / mood (null on a WHOOP day not rated yet), note, source
  (`manual|ble|whoop`), the device sleep fields `sleep_duration_min`, `sleep_efficiency_pct`, `bedtime`, `wake_time`
  (WHOOP; null otherwise; WHOOP's recovery score is never stored) and per day `status`
  (`building|normal|easy|recovery`), `status_label`, `flags` ({ code, label }), `hrv_7d_ln`, `hrv_7d_vs_normal`,
  `rhr_vs_baseline_bpm`; plus `baseline` as of the last day (entries, needed 14, normal ln range, RHR), the status
  labels, the rules and a "guidance, not a verdict" note. The wrapper reads 70 days before `from` so the baseline and
  the multi-day rules are the same as in the app (`readinessByDay`); only the asked range is returned. Coaches may
  pass `athlete_id` (read-only).
- `create_morning_check(date, resting_hr_bpm, sleep, legs, mood, rmssd_ms?, note?, measured_at?)` and
  `update_morning_check(id, date?, ..., rmssd_ms: null clears)` - own account only (a coach never writes an athlete's
  checks); validated with the app's `validateMorningCheck` (RHR 25-150, rMSSD 1-300, scores 1-5, note <= 500, no
  future day). One check per day: create on a day that has one fails with "A morning check already exists for this
  day" (use update).
- `update_athlete_thresholds(effective_from?, ftp_w?, lt1_power_w?, lt1_hr_bpm?, lt2_power_w?, lt2_hr_bpm?,
  weight_kg?, athlete_id?)` - writes the effective-dated history like the app's Physiology page (default day today,
  no future day): FTP with `validateFtpEntry`, weight with `validateWeightEntry`, LT values merged into the LT entry
  valid on that day and validated with `validateLtEntry` (ranges, LT1 < LT2). An entry on the same day is replaced
  (`replaced_entries_on_that_day`); returns `previous` and `now`. Coaches pass `athlete_id` (active relationship; the
  coach-edit stamps and audit apply as in the app). The existing history triggers re-snapshot activities and sync
  the profile FTP.
- `list_activities(from, to, limit <= 100)` - newest first, compact summary with the linked planned workout.
  Day bounds are UTC. Gym sessions add `gym_exercises: [{ name, sets: "warm-up 1x5 @ 60 kg, 3x5 @ 100 kg" }]`
  (null when the source had no set data), loaded in two paged queries for the whole page.
- `get_activity(id, split_minutes = 5)` - summary, power / HR peaks (activity curves), time in power zones (the
  activity's own threshold snapshots), fixed-length splits (avg power, max power, HR, cadence, speed; at most 120
  blocks), the linked planned workout and the latest template results (scalar fields of summary and up to 40
  efforts). Never GPS. Gym sessions add `gym`: every exercise (name, category, notes, one-line summary, each set with
  kind, reps, weight_kg, load_mode, duration_s, rest_s, RPE / RIR, tempo, side, notes and recorded velocity metrics,
  defaults left out), `estimated_1rm_kg` (Epley, best non-warm-up set, an estimate), `totals` (exercises, sets, reps,
  volume_kg) and `edited_by_hand`. The linked planned gym workout includes its `exercises`.
- `list_templates(query?)` - own, public and system templates with a DSL (same visibility as the app's picker).
- `run_template(activity_id, template_id)` - runs the template on an own activity with the app's batch runner
  (`runTemplateBatch` + `ownStore`): the result is stored (or replaces the previous run of that template) exactly as
  if the rider ran it, and returned.
- `get_fitness(days = 42)` - fitness (CTL), fatigue (ATL), form (TSB), ramp per week and the daily series, computed
  with `dailyLoads` / `fitnessSummary` like the Fitness page (honours "include gym in fitness").
- `estimate_cp(days = 90, athlete_id?)` - Critical Power / W′ estimate (docs/critical-power.md): points, fit, R²,
  confidence, warnings, source and a test recommendation. Read only (nothing stored). `get_athlete` also returns
  `cp_w`, `w_prime_j`, `cp_confidence`, `cp_warnings`, `cp_source` (and records the 90 day estimate in `cp_history`
  when it changed, like opening the Physiology page).
- `get_macro_plan(athlete_id?)` - listed only when the token user has the `macro_planner` flag or a published plan
  from their coach. Own account: `my_macro_plan()` (published plan of the active coach); coach: `macro_plan_get`.
  Read only.

Coaches: the planning, race and note tools and `get_macro_plan` accept `athlete_id` (an ACTIVE coaching relationship, checked in
the database by `is_coach_of`; workouts are stamped `set_by_coach` as in the app).

**AI coach tools (`20270199000000_coach_ai.sql`).** With the `coach_ai` flag (default off; global switch + allow-list at
`/admin/coach-ai`, same mechanism as `macro_planner`) a coach also EVALUATES an athlete: `get_athlete`, `list_activities`,
`get_activity`, `list_templates`, `run_template`, `get_fitness` and `estimate_cp` accept `athlete_id`. `mcpData` resolves the rider through
`mcp_resolve_coach_ai_rider` (= `mcp_resolve_rider` + the flag) and then filters every read by that rider id explicitly.
`get_activity` returns no GPS for anyone. `run_template` on an athlete's activity allows only the coach's own and system
templates (`coachRunnableTemplates`) and goes through `mcp_coach_template_run_inputs` / `mcp_coach_save_template_run`
(acting as the token user, then the app's `coach_template_run_inputs` / `coach_save_template_run`), so the run is
stored as "run by coach". `mcp_capabilities` adds `coach_ai` and each athlete's `ai_access`; `get_athlete` (own) returns
`ai_coach_tools`.

`get_compliance(from, to, athlete_id?)` (max 92 days, own account too) pairs each planned workout (estimated load and
duration, as `list_planned_workouts`) with its linked activity, lists activities without a plan, and totals completed /
skipped / missed and planned vs done load per range and per ISO week; only days up to today count. `get_roster()` (listed
only with `coach_ai` and at least one athlete) gives one line per athlete: CTL / ATL / TSB, ramp, last-7-days compliance,
latest morning-check readiness, next A race and warnings with the fixed v1 limits in `src/lib/mcp/coachRoster.js`
(`ROSTER_LIMITS`: TSB < -30, ramp > 8 per week, < 70% of planned load in 7 days, a "consider recovery" check from today
or yesterday, no activity for 5+ days). Athletes with `ai_access = false` are listed without data; one athlete's failure
is reported on their line only.

**Messages and the "via Claude" label (`20270201000000_coach_ai_messages.sql`).** `draft_athlete_message(athlete_id, text)`
(not destructive) stores a draft in `mcp_message_drafts` (24 h, max 50 unsent per coach, no client access) and returns it;
`send_athlete_message(draft_id)` (destructive, so the client asks the coach first) sends only the token user's own unexpired,
unsent draft through the app's `send_chat_message` after re-checking flag, relationship and opt-out. Both are listed only
with `coach_ai` and at least one athlete. `mcp_act_as` also sets the transaction-local `app.via = 'claude'`; the
`stamp_via` trigger copies it into `coach_edits.via` and `chat_messages.via` on insert (client values overwritten, updates
keep the stored value). The coach-changes list shows "... via Claude" and the chat shows "· via Claude".

**Private coach notes (`20270202000000_coach_ai_private_notes.sql`).** `list_coach_notes(athlete_id, tag?, query?)`,
`create_coach_note(athlete_id, text, title?, date?, tags?, pinned?)` and `update_coach_note(id, ...)` expose the coach's own
notes about an athlete (`coach_notes`, the Notes tab of the coach module) so Claude has the athlete's goals and context.
Listed only with `coach_ai`, `coach_notes` (= `coach_module_enabled`, new in `mcp_capabilities`) and at least one athlete.
`mcp_coach_notes_list` / `mcp_coach_note_save` resolve the athlete through `mcp_resolve_coach_ai_rider` (active relationship,
flag, opt-out) and then call the app's `coach_notes_list` / `coach_note_save` acting as the coach. Claude never shares a
note: new notes are private, sharing / activity / workout links are kept, and notes already shared with the athlete are
read-only here. No delete tool (the coach deletes in the app). `coach_notes.via` is stamped by `stamp_via`; the Notes tab
shows "· via Claude".

**Prompts** (`src/lib/mcp/prompts.js`, `prompts/list` / `prompts/get`): `coach_weekly_review`, `coach_plan_block(athlete,
weeks?)`, `coach_review_activity(athlete)`. Static text that walks Claude through the tools; every write still waits
for the coach's confirmation.

**Athlete opt-out.** `profiles.coach_ai_access` (default TRUE, Settings > Coaching > Coach AI access, written by the
athlete like `route_map_sharing`). When FALSE, `mcp_resolve_rider` refuses every connector call by the coach that names
the athlete ("This athlete turned off AI access for their coach"), including the planning tools that need no flag.
Tools that act on a row by id (update / move / skip / delete planned workout, planned gym exercises, update / delete race
and note, `update_gym_session`) call `mcp_assert_ai_access(kind, id)` first (`20270200000000_coach_ai_by_id.sql`); it is
silent for own rows, unknown ids and riders the user does not coach, so the wrapper's own owner-or-active-coach check
(`planned_workouts_can_plan`, `is_coach_of`, `save_gym_session`) still decides and reports "... not found".

## Database (`20270190000000_mcp_connector.sql`)

The route runs with the service role. It authenticates the bearer with the provider (`authenticateBearer`) and
passes only the token's SHA-256 hash to the wrappers, which resolve the user themselves:

- `mcp_token_user(token_hash, scope)` - grant not revoked / rotated / expired, app approved, scope granted; raises
  `invalid_token` / `insufficient_scope`.
- `mcp_act_as(user)` - sets `request.jwt.claim.sub` / `request.jwt.claims` transaction-locally (pattern of
  `bots_coach_edit`), so `auth.uid()`, `is_coach_of()`, the stamps trigger and the existing RPCs behave exactly as
  for the signed-in rider.
- `mcp_resolve_rider`, `mcp_capabilities`, `mcp_planned_list`, `mcp_planned_create` (→ `planned_workout_create`),
  `mcp_planned_update` (the five client-updatable fields only), `mcp_planned_set_structure`
  (→ `planned_workout_set_structure`), `mcp_planned_delete`, `mcp_macro_plan_get`.
- `EXECUTE` for `service_role` only (revoked from `PUBLIC`, `anon`, `authenticated`). Additive, idempotent.

Races and notes (`20270191000000_mcp_races_notes.sql`): `mcp_races_list`, `mcp_race_create`, `mcp_race_update`,
`mcp_race_delete`, `mcp_notes_list`, `mcp_note_create`, `mcp_note_update`, `mcp_note_delete`. The app writes these
tables directly under RLS (no RPCs), so the wrappers act as the token user (`mcp_act_as`, so the stamp triggers set
`created_by` / `updated_by` / `set_by_coach` and enforce the per-day limits as in the app) and check the RLS rule
explicitly (`rider_id = user OR is_coach_of(rider_id)`; unknown or foreign ids give "Race not found" /
"Note not found"). Only the app's client-writable columns can be written; `rider_id` never changes. Constraint
violations become "Invalid race values" / "Invalid note values". Service role only. Harness:
`scripts/db-harness/mcp-races-notes-adversarial.mjs`.

Morning checks and thresholds (`20270194000000_morning_checks.sql`): `mcp_morning_checks_list` (plans:read,
`mcp_resolve_rider`, so a coach can read an athlete), `mcp_morning_check_create` / `mcp_morning_check_update`
(plans:write, `mcp_token_user`: the token user's own rows only, "Morning check not found" otherwise; only the input
columns; constraint and cast errors become "Invalid morning check values"), `mcp_thresholds_at` (entries valid on a
day, for the merge) and `mcp_thresholds_update` (plans:write, own or coached athlete; upserts `ftp_history`,
`lactate_threshold_history`, `weight_history` on `(user_id, effective_from)` acting as the token user, so
`stamp_history_row`, the coach-edit audit and the re-snapshot triggers run; re-checks LT1 < LT2; errors become
"Invalid threshold values"). Service role only. Harness: `scripts/db-harness/morning-checks-adversarial.mjs`.

Gym (`20270196000000_mcp_gym.sql`): `planned_workouts.gym_exercises` (JSON list, 1-50 items, <= 32 kB; no client
column grant), `planned_workout_duplicate` copies it, `mcp_planned_set_gym` (plans:write; `planned_workouts_can_plan`;
"Only gym workouts have exercises"; shape errors become "Invalid exercises") and `mcp_gym_session_save` (plans:write;
acts as the token user and calls `save_gym_session`, which re-checks owner / active coach, gym type and limits).
Service role only.

Own-account reads (activities, curves, template runs, thresholds, fitness) use the service client and filter every
query by the token's user id explicitly, like `/api/v1`.

## Tests

`src/lib/__tests__/mcpDirectory.test.js`: loopback port matching, CIMD validation / fetch limits / first-use
creation / refresh / suspension, the Claude Code sign-in end to end, tool annotations, per-rider limit, `/claude` page.
`src/lib/__tests__/mcpMorningCheck.test.js`: morning-check and threshold tools (lookback, status, validation, merge).
`src/lib/__tests__/mcp.test.js`: JSON-RPC handling, planned load = calendar TL (watt-band examples), race and note
tools, version negotiation, scope filtering and refusal, input
validation, data-call mapping, error mapping, discovery documents, output views and the migration's grants.

## Activity training load
`list_activities` / `get_activity` report `training_load` as the load the Fitness page counts (`activityLoad`): the stored power or gym-model value, else the heart-rate estimate (runs, swims, skiing, skating, Other, rides without FTP; LT2 HR from the activity snapshot or the LT history), with `training_load_estimated` telling them apart. No LT2 HR or no average HR: `null`.
