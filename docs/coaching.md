# Coaching (step 2: relationships, consent, read access)

- Any account can coach; no flag. Either side initiates (coach: *Invite as athlete*, rider: *Request as my coach*);
  the rider's acceptance (or own request) is the consent. Self-coaching and blocked pairs are refused. Bots are allowed (see *Coaching with bots*).
- A rider has at most one active coach. Accepting a new coach's invite swaps atomically (advisory lock + unique
  index); the UI warns first, naming the coach being replaced, and that coach gets a `coach_replaced` notification.
  `request_coach` is refused while the rider already has a coach, so a coach's acceptance never replaces one.
- Access has no expiry. The rider revokes, or the coach leaves (`end_coaching`); a block ends it.
- Declines are silent (declined rows look "pending" to the requester, 30-day re-request cooldown, max 25 pending per user).

**Notification links** (`notificationHref` in `src/lib/notifications.js`, computed client-side, so old rows work too):
`follow_request` → `/riders?tab=following#follow-requests`; `new_follower`/`follow_approved` → the rider's profile;
`coach_invite`/`coach_request`/`coach_accepted`/`coach_ended`/`coach_replaced` → `/settings/coaching`; `coach_edited` →
`/settings/physiology`. Both target pages scroll to the section and say so when the request is no longer pending.
Comment notifications (`activity_comment`, `comment_mention`) for the athlete's coach link into `/coach/<rider>/activities/<id>#comments`
and read as coaching context ("ann (your athlete) commented on their activity", "ann commented on Bob's activity"), never
"an activity you follow"; the notification email uses the same wording (`withCoachContext` in `src/lib/notificationEmail.js`).
Follow notifications are deduplicated (one unread per recipient + actor + type, none across a block) by a trigger.

## Privacy rules
- Coaches read everything of the athlete, including private activities, curves, templates, PBs and histories.
- Activities are read only via `shared_activities`. GPS (route map) is returned only if `can_view_route_map()` allows it
  (`profiles.route_map_sharing`: off / coach / followers / public (default); an active coach always qualifies unless `off`)
  and is trimmed server-side to the owner's privacy zone (`shared_route_gps`, `trim_gps_to_zone`); otherwise latitude/longitude
  are stripped. Raw GPS and `raw_file_url` never leave the owner-only `activities` table. `route_preview` follows the same rule.
- Never exposed: connection tokens, `profile_secrets`, email. `get_athlete_profile` returns training fields only.
- Known gap: `shared_activities` does not expose later snapshot columns (e.g. `ftp_at_activity_w`).

## Pushing planned workouts to Intervals.icu (`20261208000000_planned_workout_intervals_push.sql`)
The rider's ACTIVE coach (not pending/ended/blocked) can push, update and remove the athlete's planned workouts in the ATHLETE's Intervals.icu
calendar from the planned workout dialog. The server checks access through RLS on `planned_workouts` and then uses the athlete's connection
with the service role; the coach never sees the API key, the athlete id or the connection row (`planned_push_context` only returns
`connected` / `auto_enabled`). The automatic push is the rider's own setting (coaches cannot change it). See docs/integrations.md.

## Coach AI access (athlete opt-out)
`profiles.coach_ai_access` (default on) lets the athlete turn off their coach's use of an AI assistant through the
Velocity Stack connector (Settings > Coaching). Off: every connector call by the coach naming the athlete is refused in
`mcp_resolve_rider`; the coach's access in the app is unchanged. See docs/mcp.md.

## Own-account queries must filter by owner (data isolation)
**Queries on own-account pages must always filter by owner explicitly; RLS coach read access is only for athlete context.**
The `*_select_coach` policies (PBs, aero tests, templates, run results, histories, curves, ...) are OR-ed with the owner
policies, so an unfiltered `select` by a coach returns their own rows PLUS every coached rider's. On `/pb-vault`, `/lab/protocols` (aero test),
templates, dashboard, stats, search etc. always add `.eq('user_id', <signed-in user>)` (helper: `scopeToOwner` in
`src/lib/ownerScope.js`; templates: `visibleTemplatesFilter`). Athlete-context pages (`/coach/<riderId>/...`) pass the rider id
explicitly. Never rely on RLS alone to scope a read.

## Coach edits (step 3, `20261130000000_coach_edits.sql`)
Consent is wide: besides reading everything, the ACTIVE coach (`is_coach_of`) may write the rider's physiology and
training settings, and **only** those:
- `ftp_history`, `weight_history`, `lactate_threshold_history`, `power_zone_history`: extra INSERT/UPDATE/DELETE RLS
  policies (`*_coach`) next to the `*_own` ones, both USING and WITH CHECK require `is_coach_of(user_id)`.
  Moving a row to another rider is refused by trigger. Derived values (activity FTP/weight/zone snapshots, IF, TL,
  `profiles.ftp_w`) follow through the existing SECURITY DEFINER triggers.
- Profile training defaults (`home_track_id`, `default_chainring`, `default_cog`, `crank_length_mm`): only through
  `coach_update_athlete_profile(p_rider, p_changes jsonb)`. There is no coach UPDATE policy on `profiles`; any other
  key (FTP mirror, privacy zone, admin flag, names, avatar...) is rejected.
- Never writable by a coach: activities, connections, secrets, templates, PBs, aero tests, follows, blocks,
  relationships, notifications.

**Labelling and audit.** Triggers stamp `changed_by`, `changed_at`, `set_by_coach` on every history row (and
`training_set_by/at/by_coach` on the profile) from `auth.uid()`; client-supplied values are overwritten, so they cannot be
forged. An edit by the rider clears the label. Every coach edit is also written to `coach_edits` (rider_id, coach_id,
table, row, action, old/new values). The rider reads all of it, a coach only their own edits while the relationship is
active; no client can write the table. The UI shows a "set by coach" badge where those values appear.

**Notifications.** A coach edit creates a `coach_edited` notification for the rider. At most one *unread* one exists per
coach/rider (partial unique index); further edits only bump its timestamp, so editing is never spam.

**Revocation** takes effect immediately: `is_coach_of` is evaluated on every statement.

## Coach UI (step 3)
Context is URL based, never stored (`src/lib/coachContext.js` parses/builds the paths):

| Route | Shows |
|---|---|
| `/coach` | Dashboard: athletes with last activity, 7-day sessions/time/distance/load, pending invites |
| `/coach/<id>` | Overview: current FTP / weight / LT1 / LT2 (with coach badges), recent activities, audit list |
| `/coach/<id>/calendar` | `ActivityCalendar` for the athlete (replaces step 2's `/calendar?rider=`, which redirects) |
| `/coach/<id>/activities[/<activityId>]` | Athlete activities (masked `shared_activities`) and detail |
| `/coach/<id>/pb-vault` | Read-only list (coach access is SELECT-only) |
| `/coach/<id>/physiology` | The four history panels + gear defaults, editable by the coach |

- `app/coach/[riderId]/layout.js` checks `get_athlete_profile` (which only answers for an active coach), shows the
  persistent banner "Coaching: <Name> - Exit"; anyone else sees "not coaching". There is no in-page tab bar: the athlete pages live in the menu.
- The top-right user menu has a "Viewing as" section (Me + athletes, only when the user has athletes).
- In athlete context (`/coach/<id>/...`) the sidebar/mobile drawer shows ONLY the athlete menu (`buildAthleteTree` in `coachContext.js`): "Viewing <name>" header, Overview, Training (Activities, Calendar, Fitness, Morning check, Templates), Personal Bests, Physiology, Lab (features under Tests / Analysis / Data labels), Notes with the coach module, Messages and "Coach dashboard". Messages opens `/coach/<id>/chat` (the shared `ChatThread` with the coaching relationship id), so the coach stays in the athlete context; the unread badge is that athlete's thread. The mobile bottom bar shows Overview, Activities, Calendar, Messages and Menu. The coach's own pages are hidden: telemetry,
  tools, About/Feedback, own settings, search, Add/Sync, notifications bell, footer links, admin link (`chromeVisibility`).
  Leaving is always explicit: banner "Exit" / "Coach dashboard", and the user menu "Viewing as" (Me / athletes / Coach dashboard).
  In-page links of reused components (calendar chips, activity detail back link, template runs, curve tooltips) keep the
  context via `contextualHref` / `activityBackHref`. The Coach/Rider toggle was removed.
- Rider side: history rows and the "Gear defaults" heading show a "Set by coach <name> - date" badge
  (`CoachBadge`), settings lists the audit trail ("Coach changes"), and the `coach_edited` notification links to
  `/settings/physiology`.
- All of this is convenience only; every write is checked by RLS / SECURITY DEFINER functions (see above).

Choices made: "weekly volume" is the last 7 days; PBs/templates are read-only in athlete context; activity detail
opens the existing page (which falls back to the masked view) under `/coach/<id>/activities/<activityId>`.

## Coaching with bots (`20261201000000_coaching_with_bots.sql`)
Testing aid, since no real people are available. Bots cannot answer requests, so the SECURITY DEFINER paths answer for them:
- `invite_athlete(bot)`: the bot (rider) accepts at once. Same atomic logic as `accept_coaching` (shared internal
  `coaching_accept_as`): an existing coach of the bot is replaced and notified (`coach_replaced`), the inviter gets `coach_accepted`.
  So any user can take over a bot athlete; that is intended for a shared test fixture.
- `request_coach(bot)`: the bot (coach) accepts at once; still refused while the rider already has a coach.
- Bots never initiate (refused in `create_coaching_request`), blocks (either direction) look like "Rider not found",
  self-coaching and one-active-coach-per-rider hold. `coaching_accept_as` and `create_coaching_request` are not client-callable.
- Coach dashboard, `/coach/<botId>`, calendar and physiology edits work on the bot's generated rides; the bot receives
  `coach_edited` notifications (harmless).
- A bot coach edits a rider's data via the SQL-only `bots_coach_edit` (see docs/bots.md), executable by `service_role`/migrations only.

## Coach template runs (`20261202000000_coach_template_runs.sql`)
The active coach (`is_coach_of`) can run templates on an athlete's activity (`/coach/<id>/activities/<activityId>`, same picker).
- **Stored on the rider's account** (`template_executions.user_id = rider`). Stamped by the DB (`by_coach`, `run_by_coach_id`,
  `coach_key`); the only coach write path is `coach_save_template_run` / `coach_delete_template_run` (SECURITY DEFINER,
  pinned search_path, check `auth.uid()` + `is_coach_of`). `coach_template_run_inputs` gives the evaluation inputs (no GPS).
  No coach INSERT/UPDATE/DELETE RLS policy exists; riders cannot forge or clear the stamp.
- **Templates**: coach's own + system only (never the rider's, nor others' public ones).
- **Privacy**: runs keep a snapshot of template name/slug/category only (kept in sync on rename). `analysis_templates` RLS is
  unchanged, so the rider never reads the coach's manifest/DSL; rider-facing APIs (activity runs, history, stats) read the
  snapshot, not a join. A rider and a coach run of the same template on one activity coexist (unique on activity, template, coach_key).
- **Delete / re-run**: coach only his own runs while active; the rider can delete any run on his account (re-run only own).
- **Stats**: coach runs sit on the rider's account, so they appear in the rider's stats/history/compare (filter *By coach*,
  badge "run by coach <name>") and never in the coach's own stats or his template's usage count (`user_id = coach` only).
- **PB Vault**: never; the button is hidden for coach runs and the vault has no link to executions.
- **No notification.** After the relationship ends runs stay, labelled with the coach's name, or "former coach" if the account is gone.
  Deleting a template keeps coach runs (`template_id` becomes NULL, name snapshot stays).

### Template Runs card on the activity page (collapsing)
The card and each run inside it are collapsible (UI only, no DB). The card's collapsed state is kept in `localStorage`
(`vs.templateRuns.collapsed`, per browser); runs default to: one run open, several runs → only the most recent open, the
rest show a one-line summary (result · verdict). Same behaviour in own and coach/athlete context. Logic: `src/lib/templateRunsCollapse.js`.

### Templates section in athlete context (`/coach/<id>/templates`)
Shows the template runs the **coach** made on **this athlete's** activities, grouped by template (own + system, with a
"yours" / "system" / "template removed" label), with usage stats and a run list titled "your runs on <athlete>".
- Read through `GET /api/templates/stats?rider=<id>` and `/api/templates/stats/runs?rider=<id>` (and `/api/templates/<slug>/history?rider=<id>&coach_only=1`),
  which add `by_coach = true AND run_by_coach_id = <caller>` to the existing RLS-protected read (`template_executions_select_coach`,
  `is_coach_of`). No new migration/policy: the athlete's own runs and other coaches' runs are never returned; a stranger or an
  ended/pending/blocked coach gets nothing (RLS), and access is lost immediately on revocation.
- Without `?rider=` (the coach's own Templates page) only `user_id = coach` rows count, so coach runs on athletes never appear in the coach's own stats.
- Run rows link to `/coach/<id>/activities/<activityId>` (context href); the coach deletes / re-runs there (existing rules).
  PB Vault sending stays hidden for coach runs. The athlete's own templates are not listed (definitions stay private).
- Choice: an all-athletes-per-template view is not provided.

### Run a template on many activities (#293)
The template is chosen with the shared searchable picker (`TemplateSearchPicker`: search by name/description/category, favorites, recents, preview, arrow keys + Enter) on both pages; in athlete context it lists only the coach's own and system templates (`pickerTemplates`), on the athlete's own page every template visible to them.
`POST /api/templates/run-batch { templateId, activityIds (<=10), rider? }` (UI: `TemplateBatchRunner`, "Run on activities…" on the Templates
page and, for a coach, a button on `/coach/<id>/templates`). No migration: it reuses the existing paths.
- The user searches activities **by name**, adds up to **50** to an "activities to analyse" list; the client sends them in chunks of 5, the server
  has a 40 s budget per request (unprocessed ids come back `deferred` and are resent) so request limits are respected.
- Own account: activities and existing runs are queried with an explicit `user_id` filter; runs are upserted on `(activity_id, template_id, coach_key)`.
- Coach (`rider` = athlete): inputs only via `coach_template_run_inputs` (no GPS, `is_coach_of`), writes only via `coach_save_template_run`
  (own/system templates, stamped `by_coach`/`run_by_coach_id`); activity search reads the masked `shared_activities` view. Activities not belonging to `rider` are skipped.
- An existing run of the same template (for the coach: his own) is **re-run**: result replaced in place, same row/stamp, no duplicate.
  If detection finds no efforts, nothing is written and an existing run is kept (reported as "no matching efforts").
- Result per activity: done (re-run flagged) / no matching efforts / skipped (not found, no time series) / failed (reason).

### Rep analysis in athlete context (#283)
The activity page in athlete context (`TemplateRunsSection` with `riderId`) uses the same per-effort view as the rider: reference selector (previous run, personal best, median of the last 5, custom run), headline verdict, rep table with ghost line, fade curve and metrics, flags, HR recovery and trend. History comes from `/api/templates/<slug>/history?rider=<id>` (unchanged RLS: `is_coach_of`). The coach's chosen reference is stored in `template_reference_prefs` with `scope_id = athlete`, readable only by the coach himself (never by the athlete or other coaches); the write policy requires an active relationship, so pending/ended/blocked coaches and strangers cannot save one. Coach runs are only compared with the history the viewer could already read, and never enter the coach's own stats.
The one-off re-run job (`/admin/template-reruns`) keeps coach runs as coach runs: `by_coach`, `run_by_coach_id`, `coach_key` and the owner are verified unchanged, and it evaluates them without GPS, like `coach_template_run_inputs`.

## Calendar notes (step 4a, `20261205000000_calendar_notes.sql`)

Short day notes on a rider's calendar - e.g. "can train Tue/Thu evenings", "ill", "injury", "vacation", "work" - so the coach can plan the week.
- **Shape**: one note = one rider, one day, a title (1-80 chars) and a text (<= 1000). No type, no date ranges, max 20 notes per rider and day.
- **Who**: the rider and the rider's ACTIVE coach (`is_coach_of`, block-aware) can read, add, edit and delete ANY note on that calendar
  (the coach may change the rider's notes and vice versa). Enforced by RLS on every statement, so revocation is immediate.
  Pending / declined / ended / blocked coaches, other riders' coaches, followers and strangers get nothing. Notes are never in the feed,
  public profile or any follower-visible view.
- **Author labels**: `created_by` / `updated_by` / `set_by_coach` are stamped by a trigger from `auth.uid()`; clients cannot even name these
  columns (column privileges) and the trigger overrides them. A note cannot be moved to another rider. The calendar labels notes with the
  author's name ("You" for the viewer, "former coach" when the coach account is gone / unidentifiable) and "edited by ..." when the other party changed it.
- **Lifecycle**: notes stay on the rider's calendar when the relationship ends or the coach account is deleted (`created_by` -> NULL, `set_by_coach` stays TRUE).
  Deleting the rider deletes them. No notification.
- **UI**: shown first in the day cell of the month calendar (amber chip with the title, full text in the hover title); click opens a dialog to view/edit/delete,
  the "+" in the day header adds one. Same component on `/calendar` and `/coach/<riderId>/calendar`; notes are fetched for the visible grid range together
  with the activities. Works for bot athletes. Planned workouts (step 4b) share the day cell as `events` of kind `planned`.
- Pure logic and the data helpers: `src/lib/calendarNotes.js` (tests in `src/lib/__tests__/calendarNotes.test.js`).


## Morning checks (`20270194000000_morning_checks.sql`)

The rider's daily readiness check (resting HR, HRV, sleep / legs / mood, docs/morning-check.md). Same sharing as
calendar notes but **read-only for the coach**: the rider reads and writes, the ACTIVE coach (`is_coach_of`) only
reads (calendar status chip, `/coach/<id>/morning-check`, `list_morning_checks` with `athlete_id`). Nobody else.

## Calendar races (step 4c, `20261210000000_calendar_races.sql`)

A race / event on ONE day of a rider's calendar ("A race in 6 weeks": taper, peak). Single-day only in v1.
- **Shape**: name (1-80), date, optional start time, discipline `ride|track|other`, priority `A|B|C` (A = main goal), optional location (<= 120),
  distance / format note (<= 200), notes (<= 1000); max 10 races per rider and day.
- **Who**: same as notes - the rider and the rider's ACTIVE, non-blocked coach (`is_coach_of`, checked per statement) read, add, edit and delete ANY race on
  that calendar; everyone else (pending / ended / blocked coach, other riders, followers, strangers) gets nothing. Not in the feed or public profile.
- **Stamps**: `created_by` / `updated_by` / `set_by_coach` from `auth.uid()` in a trigger (clients cannot name them); `ON DELETE SET NULL` on both, so a deleted
  coach shows as "former coach". `rider_id` is immutable. Races survive the end of coaching. No notification.
- **Activity link** (`activity_id`, `ON DELETE SET NULL`): "this ride was the race". The trigger requires the activity to belong to the race's rider (a coach cannot
  link anything else; a foreign or unknown id fails with "Activity not found"), and an activity can be the race of at most one race (unique index). The
  **same-day** rule is a UI rule (no server timezone, like planned workouts): the dialog only offers activities of the chosen day and drops the link when the date moves.
- **UI**: 🏁 button in the day header next to "+" (plan workout) and 📝 (note) opens `CalendarRaceDialog`; races are priority-coloured chips (A red, B orange, C grey)
  at the top of the day cell and listed in the week summary column; click a chip to edit / delete. A linked activity's chip is shown as the race (flag, race name,
  priority colour). Same component on `/calendar` and `/coach/<riderId>/calendar`; own-account queries filter `rider_id` explicitly.
- Out of scope: Intervals push, results tracking, multi-day events, "days to next A race" hint.
- Pure logic and data helpers: `src/lib/calendarRaces.js` (tests in `src/lib/__tests__/calendarRaces.test.js`).


## Planned workouts (step 4b, `20261206000000_planned_workouts.sql`)

Single workouts planned on a rider's calendar (no recurrence, no multi-week plans yet).
- **Who**: the rider and the rider's ACTIVE coach (`is_coach_of`, block-aware, per statement -> revocation is immediate) can read, plan, edit, move, skip, link/unlink and delete
  ANY planned workout on that calendar (each other's too). Pending / declined / ended / blocked coaches, other riders' coaches, followers and strangers get nothing.
  Never in the feed, public profile or any follower-visible view. No notification, not in realtime.
- **Definition**: date + discipline (`ride|track|gym|run|other`) + title + optional notes + an optional **snapshot** of the workout's DSL text. The planning dialog has an editable DSL box (parsed live with the template editor's
  parser, link to `/dsl-guide`); choosing a template (the "Add template run" picker: search, favorites, recents, preview; own + system templates only) merely pre-fills it.
  The client sends DSL + parsed manifest + optional template name (display only) to `planned_workout_create` / `planned_workout_set_structure`, which check size and shape
  (DSL <= 4000 chars, no control characters, manifest object <= 20 kB, <= 50 steps, name <= 120). It is a copy, not a live reference. The RPCs never read `analysis_templates`,
  so no template row of a coach or rider is exposed - only the snapshot and the template *name*; the rider sees the full structure of workouts planned for them.
  The manifest is display-only (summary), never executed.
- **Stamps**: `created_by` / `updated_by` / `set_by_coach` come from `auth.uid()` in a trigger; clients cannot name those columns. Label: "planned by coach <name>",
  "planned by former coach" when the account is gone. Workouts survive the end of coaching and coach account deletion (FKs `SET NULL`).
- **Status**: `planned | skipped` stored; completed = linked to an activity; **missed** = past + unlinked + not skipped, derived in the UI.
- **Linking**: the app only *suggests* a match (`suggestMatches`: same day + discipline, one-to-one); a rider or coach confirms or links/unlinks manually
  (`planned_workout_link` / `_unlink`). The activity must belong to the same rider; linking is **same day only** (enforced in the UI via `linkableActivities`, gym sessions only to gym workouts and runs only to `run` workouts (and vice versa), matching discipline first; the server has no timezone and only checks ownership/uniqueness); an activity completes at most one workout and a workout has at most one activity (unique index).
  Deleting the activity only clears the link. Linking clears "skipped".
  **Unlink** (dialog, rider and active coach; `planned_workout_unlink` clears `activity_id`, stamps `updated_by` from `auth.uid()`) returns the workout to its derived state:
  `planned` (today/future) or `missed` (past, not skipped); `skipped` is untouched. Intervals.icu push rows are not modified by link/unlink; an unlinked workout is simply pushable again.
  **Status has one source**: `plannedStatus()` (linked = `completed` always; then skipped; past day = `missed`; else `planned`). The calendar chip, the dialog, the push controls and the week summary all use it,
  and the calendar recomputes it when the day rolls over. **Replaced activities keep their link** (#284): when an import replaces a lower-priority copy of a ride
  (e.g. Strava -> Intervals.icu), `planned_workouts_relink_activity(old, new)` (`20261226000000_planned_workout_relink_on_replace.sql`) moves the link before the old row is deleted
  (`ON DELETE SET NULL` used to turn the workout into "missed").
- **Auto-linking** (`20261231000000_planned_workout_auto_link.sql`): a NEW activity (manual upload, bulk import, Strava / Intervals.icu import and background sync) is linked
  automatically to the rider's own same-day planned workout (written by rider or coach; the link is not a coach edit: `updated_by` / `updated_at` stay, no notification).
  The same-day rule uses the activity's own LOCAL day (browser time for uploads, `start_date_local` from the providers; no UTC): the caller passes it to
  `planned_workout_auto_link(workout, activity, local_date)` (rider or service role only; a coach cannot call it), which only checks it is within one day of the UTC date and
  that the activity is recent (<= 15 days old: no history rewrite, **no backfill of existing activities**). `pickAutoLinkCandidate` (pure, tested) chooses: one open candidate (unlinked, not skipped,
  not suppressed; a run only completes a `run` workout, ride/track/other never a run or gym one) -> link; several -> same discipline required, then closest planned duration (<= 25 % off and clearly better than the runner-up; exact tie -> earliest created), otherwise
  nothing is linked and the suggestion stays. Never overrides a link or steals an already linked activity (row lock + unique index); idempotent. `link_source` = `auto | manual` (NULL = old manual link)
  is shown as "Linked automatically" with **Change** / **Unlink** in the dialog and on the activity page (`ActivityPlannedLink`). Any unlink sets `auto_link_suppressed` on the workout (trigger, so every path),
  so neither a new activity of that day nor a re-sync / re-import ever auto-links it again; a manual link sets `link_source = 'manual'`. Replacing an activity (relink on replace) keeps source and stamps.
- **Limits**: title 80, notes 2000, DSL 4000 chars, manifest 20 kB, 20 workouts per rider and day.
- Pure logic and data helpers: `src/lib/plannedWorkouts.js` (tests in `src/lib/__tests__/plannedWorkouts.test.js`).

### Planned workouts UI

`ActivityCalendar` (used by `/calendar` and `/coach/<riderId>/calendar`) fetches the visible grid range of planned
workouts next to activities and notes. Chips are styled per status (planned dashed blue, completed green, skipped
struck through, missed red) and can be dragged to another day; `PlannedWorkoutDialog` (`+` button on a day = plan workout, 📝 = add note; chip click) first asks
"Blank workout" or "From template", then offers create, edit of the DSL box, move and duplicate via date fields (non-drag fallback),
skip/unskip, link/unlink an activity (a same-day, same-discipline suggestion is preselected, the user confirms) and
delete. When linked, the template run of the same template name on that activity is shown. Week totals count
completed activities only; planned workouts are counted separately. The week summary also shows **planned time**
("planned 8:00 h") with a progress bar against the done time: summed from each workout's parsed DSL structure (`workoutSummary().durationS`), skipped workouts excluded, linked and missed ones counted;
a trailing `+` / "some durations unknown" marks a partial total (workouts without a structure or with distance-based steps). Same on the own calendar, in athlete (coach) context, and in the compact mobile layout. Not included: running the planned structure's
template on the linked activity (would need the template definition; the snapshot is not a template).

**Over plan and month summary.** Both week bars (time and TL) use `overPlan()` (`src/lib/calendarLoad.js`): the bar scale is max(done, planned),
a tick marks the plan and the excess is an extra amber, striped segment with a "+N% over" label (not colour-only; tooltip and `aria-valuetext` carry it too).
No or zero plan = never "over". A **partial plan** (some workouts without TL estimate / duration) is only a lower bound, so the excess is labelled
"+N over" with no percentage. The calendar header shows a month summary (`monthTotals()`): time, distance, activities, TL (measured + estimated),
ride/run/gym counts and planned-vs-done time/TL chips + compact bars with the same over indicator. Only days of the displayed month count (grid days of
neighbouring months are ignored); same rules as day totals (completed only, linked plans never double counted, planned target = non-skipped planned workouts of the month;
projected TL in the tooltip adds today's/future remaining plan). On mobile the header collapses to time / activities with a More toggle. Rider and coach views share it (no extra queries).

### Workout preview

The planned workout dialog shows a preview chart (`WorkoutPreviewChart`, SVG, theme-aware) rendered live from the DSL box (last valid version kept while the
text has errors) and read-only for existing workouts. Elapsed time x power; blocks coloured by intensity, lighter part = band range, warm-up / cool-down as ramps,
dashed FTP line. %FTP / zone / W bands are scaled with the rider's FTP on the planned day (`ftp_history` of the *rider*, also for a coach); without FTP the axis is %FTP
with a hint. Distance-keyed steps cannot be placed in time: skipped and flagged "partial preview". Not included: W' balance curve (needs CP / W' data that is not readily available)
and day-chip thumbnails. Logic: `src/lib/workoutPreview.js` (tests in `src/lib/__tests__/workoutPreview.test.js`).

## Onboarding / What's new state is always the signed-in user's own
`user_onboarding_state` has no coach policy, and the onboarding provider is disabled in athlete context (`/coach/<id>/...`); see docs/news.md.

## Activity comments (#222)
The active coach may **read and write comments** on the rider's activities, including private ones (the thread is then visible to
owner + coach only), and gets `activity_comment` notifications. Comments are not athlete data: the coach can delete only own comments
(the rider can delete any on their activity), and an ex-coach loses access immediately. The "never writable by a coach" list above is
unchanged. See docs/comments.md.

## Ride type and gears (#279, `20261225000000_ride_type_and_gears.sql`)
The active coach can see and **edit** the athlete's activity `ride_type`, `gears` and `gear_segments` (and `profiles.default_ride_type` with the other training defaults). Coaches still have no UPDATE policy on `activities`: the only write path is the `set_activity_gear` SECURITY DEFINER RPC, which whitelists those three fields, requires an active coaching relationship (a missing or foreign activity id returns the same "Activity not found"), audits via `record_coach_edit` and notifies the rider. The trigger stamps `gear_set_by` / `gear_set_at` / `gear_set_by_coach` from `auth.uid()`; a later rider edit clears `set_by_coach`. UI: "set by coach" badge on the activity page and a coach panel in athlete context. Pending, ended and blocked coaches and strangers are rejected (see `scripts/db-harness/ride-gear-adversarial.mjs`).

## Fitness / Fatigue / Form (#290)
Phase 1 (own dashboard card and `/fitness`) queries `activities`, `lactate_threshold_history` and `calendar_races` with an explicit owner filter. Phase 2 (coach view, `20261229000000_coach_fitness_activities.sql`):
- **Athlete page** `/coach/<id>/fitness` (tab "Fitness"): the same `FitnessView` as `/fitness` (range selector, race markers from the athlete's `calendar_races`, hatched HR-estimate bars, building-baseline and ramp notes).
- **Coach dashboard**: each athlete card shows Fitness, Fatigue, Form, ramp/week and flags (very negative form < -30, ramp too fast > 8/wk or high >= 5/wk, building baseline, mostly HR estimates, no load). The dashboard has a sort selector (last activity, name, fitness, fatigue, form, ramp, needs attention).
- **Data path**: only the SECURITY DEFINER RPC `coach_fitness_activities(p_riders uuid[], p_days int)`. It returns load inputs per ride (date, `training_load`, times, `avg_hr`, `lthr`) for the caller's ACTIVE athletes (`is_coach_of`: not pending/ended/blocked, evaluated per call; a coach's own rides and strangers are never returned; no title, GPS, streams or files). One call serves every athlete (no N+1); `src/lib/coachFitness.js` pages it with `.range()` past the 1000-row cap. The coach never joins the raw `activities` table; `anon` cannot execute it.
- **Athlete's thresholds**: stored `training_load` already uses the athlete's FTP on the ride date; HR estimates use the athlete's LT2 HR (ride snapshot, else the athlete's `lactate_threshold_history` valid on the UTC ride date, so a threshold change can shift an estimate by a day versus the athlete's own local-day view). The coach's own settings are never used.
- Checks: `scripts/db-harness/coach-fitness-adversarial.mjs` (stranger, pending, ended, blocked coach, rider, anon, revocation, p_riders widening, idempotent re-apply).
- Own-account pages still filter by owner explicitly; the coach pages pass the athlete id.

## Race tag (#294, `20261230000000_activity_race_tag.sql`)
The active coach can set or clear an athlete's activity **race tag** (`activities.is_race`) in athlete context. UI: a "Race" toggle in the activity header (any ride type; read-only badge for other viewers) and a checkbox in the rider's Edit activity dialog. Like gears, the only write path is the `set_activity_race` SECURITY DEFINER RPC (active relationship required; a missing or foreign activity returns "Activity not found"), which audits via `record_coach_edit` and notifies the rider; the trigger stamps `race_set_by` / `race_set_at` / `race_set_by_coach`. A coach-set tag is manual, so it survives unlinking a calendar race. Gear Architect is an own-account page and never shows an athlete's records. Checks: `scripts/db-harness/race-tag-adversarial.mjs`.

## Gym session edits (#335)
The active coach can edit the exercises and sets of an athlete's gym session in athlete context, only through the `save_gym_session` SECURITY DEFINER RPC (no coach write policy on `gym_exercises` / `gym_sets`). It audits in `coach_edits` (`table_name = 'gym_sets'`), notifies the rider and stamps `gym_session_edits.edited_by_coach` (shown as "Edited by your coach"; a later rider edit clears it). Strangers and pending / ended coaches get "Activity not found". Own-account name suggestions / "repeat last session" filter by owner explicitly (`scopeToOwner`). Checks: `scripts/db-harness/gym-editing-adversarial.mjs`.

## Gym load for coaches (#336)
Coaches read an athlete's gym load only through coach-safe paths: `shared_activities.training_load` / `gym_load_model` (activity page, calendar chip `TL ~n`), `gym_load_details` (the "How this was estimated" breakdown, RLS via `can_view_gym_detail`) and `coach_fitness_activities()` (fitness tab, dashboard flags). The latter returns gym rows only when the rider's `include_gym_in_fitness` setting is on and the session was scored; the coach fitness page shows the rider's choice. An active coach saving a session in athlete context triggers a recompute through `POST /api/activities/[id]/gym-load` (visibility checked with the caller's token, write with the service role). See docs/gym-load.md.

## Fitness projection from planned workouts (#348)
`/fitness` and `/coach/<riderId>/fitness` can continue the Fitness / Fatigue / Form chart forward (2, 4, 6 or 8 weeks, selectable; default 4, "Off" hides it) as a **dashed forecast**. Pure helper: `src/lib/fitnessProjection.js` (`projectFitness`), built on `computeSeries` / `formStatus` in `fitnessForm.js` and the planned load (`workoutSummary().load`, "~TL") from `plannedWorkouts.js`.
- Starts from today's real values; only days **after today** use plans (the past uses real activities only). `today` is the same local day key as the fitness series.
- **Zero load**: unplanned days, skipped workouts, and planned workouts without a load estimate (gym, no power target, HR / rpm / speed / W/kg / best-only bands, or no FTP known). The latter are counted and shown as "Partial forecast: N planned workouts have no load estimate". Missed days are in the past, so only real rides count there.
- **Planned load estimate** (`summarizeStructure` / `workoutSummary` in `plannedWorkouts.js`): TSS-like, 100 = one hour at FTP, `hours x f^2 x 100` per step with `f` = step intensity as a fraction of FTP (band mid-point; open bands `<x` / `>x` use their bound). Warm-up / cool-down (no target) are ignored. Covered bands: `%FTP`; `%LT1` / `%LT2` (`f = pct x LT power / FTP`); power zones Z1-Z6; absolute watts (`W / FTP`). Skipped (no estimate): `%LT1HR`, `%LT2HR`, `%HRmax`, bpm, rpm, km/h, W/kg, best, distance-keyed steps.
  - **Rider values, never the coach's**: FTP, lactate thresholds and zone percentages come from the rider's own `ftp_history`, `lactate_threshold_history` and `power_zone_history`, valid on the workout's day (`useRiderLoadContext(riderId)` -> `loadContextAt`). The calendar, planned dialog, Fitness page forecast and race-day forms all pass the shown rider's context. Without FTP, only `%FTP` bands give a load.
  - **Fallbacks (marked with `*` in the dialog and a tooltip on the calendar chip)**: no LT1 power -> LT1 = 75% of FTP; no LT2 power -> LT2 = 100% of FTP (same as the Intervals.icu push). Zones use the rider's zone percentages, else the default model (`DEFAULT_ZONE_PCTS`). Z1 mid-point is half of its upper bound; open Z6 mid-point is 115% of the Z5 upper bound.
- Tooltip shows each planned workout and its load; calendar races within the horizon get a marker with projected form and the usual status label. The calendar race chip shows a short "Projected form" line for races up to 8 weeks away (`useRaceForms`).
- **Data access**: planned workouts are read with an explicit `rider_id` filter (a coach reads the athlete's through RLS); real load comes from the same paths as before (own page: owner-filtered `activities`; coach: the `coach_fitness_activities` RPC only). No migration.
- Not included: the optional what-if ("add a hypothetical load") is a follow-up.

Coaches read the catalogue through RLS (`is_coach_of(owner_id)`), so a rider's private exercises are visible to their coach; coach edits can pick catalogue exercises but only the owner can suggest new ones.

## Training load in the calendar (`src/lib/calendarLoad.js`)
The calendar shows TL for completed and planned items. No migration.
- **Completed** activities use `activityLoad()` from `fitnessForm.js` (same as Fitness): stored `training_load`, else the HR estimate; gym uses the stored model estimate. Estimates are marked `~` (`TL ~85`), stored loads are plain (`TL 85`). Chips show a solid green pill. The HR estimate needs `avg_hr` / `elapsed_time_s` (added to the calendar columns, also present in `shared_activities`) and the rider's lactate-threshold history (`useRiderLoadContext`); the owner's query also reads `lt2_hr_at_activity` (not in the coach view, where the history is used).
- **Planned** workouts keep `~TL` (`plannedToEvent().load`; runs / no estimate = none) and are drawn as a dashed sky outline with "planned".
- **Day total** (`dayLoad`, same rules as `fitnessProjection`: the past only counts real activities): completed days count ONLY completed activities (a linked planned workout is never added; missed/skipped plans add 0); future days show the remaining planned `~TL`; today shows `completed + ~remaining planned`.
- **Week** (`weekLoad`): bar of completed TL vs planned `~TL` (every non-skipped planned workout of the week, done ones as the target), like the time bar; planned shows `+` and "(some estimates missing)" when a workout has no estimate.
- **Measured vs estimated**: day and week totals count every completed load, split like the Fitness page: `measured` (stored `training_load`) + `estimated` (HR estimate and gym model). The day footer reads `TL 120 (85 + ~35 est.)`; the week bar has a solid segment for measured and a hatched, lighter one for estimated. Chips of estimates are a lighter pill with `~`.
- **Not scored**: completed runs/rides without a TL (no average HR, under 5 min, or no LT2 HR in Physiology) show a neutral `no TL` chip hint with the reason as tooltip, and the week summary notes "n activities not scored" (`unscoredReason`). No pace-based rTSS yet.
- **Gym**: the calendar still shows gym TL, but when the rider's "Include gym sessions in fitness" setting is off the badge is dimmed/struck through and gym is not counted in day/week totals (consistent with Fitness). A coach whose view cannot read that setting sees gym as included.
- **Data access**: rider values only (activities owner-filtered or via `shared_activities` for coaches; FTP/LT histories of the shown rider).

## Coach module (feature flag `coach_module`, default off)
Business tooling for coaches, built in phases (spec decisions are recorded per PR). **Everything is dark until the flag is on.**
- **Flag**: `coach_module_settings.global_enabled` (default false) plus `coach_module_allowlist`. A user has the module if the global switch is on OR they are on the allow-list. Managed by admins only on `/admin/coach-module` (RPCs `admin_coach_module_status`, `admin_set_coach_module_global`, `admin_coach_module_allow`, all `Admin only`). The flag tables have no client privileges. The database enforces the flag inside every module RPC (`coach_module_require()` raises "Coach module is not enabled"); the UI only mirrors it via `my_coach_module_enabled()` (`useCoachModule`, `src/lib/coachModule.js`).
- **Lab**: physiology lab for coached athletes (protocol runner, lactate step test, scheduler, profiles, reports). Specs and status in `docs/lab.md`; routes `/coach/<id>/lab` and `/lab`.
- **Notification types** for the whole module are added in one migration (`onboarding_submitted`, `coach_note_shared`, `coach_message`, `licence_reviewed`, `licence_expiring`, `payment_failed`, `subscription_started`, `subscription_ended`) to avoid repeated constraint rewrites.
- **Coach notes** (`20270151000000_coach_module_flag_and_notes.sql`, `src/lib/coachNotes.js`, `/coach/<riderId>/notes`): private notes per athlete (date, title, body up to 4000 chars, tags injury/goal/feedback/admin/other, pin, optional link to an activity / planned workout). `coach_notes` is not readable or writable by clients; everything goes through RPCs `coach_note_save`, `coach_note_delete`, `coach_notes_list`, `my_shared_notes`, `hide_shared_note`. Only the coach reads unshared notes; the rider sees notes the coach explicitly shared ("Notes from my coach" in Settings, they can hide a note from their view) and gets a `coach_note_shared` notification (one unread per coach/rider pair).
  - Limits (defaults): 200 notes per athlete, 60 writes per hour per coach.
  - Retention: when coaching ends the coach keeps read access and an export (plain text) for 30 days; the pg_cron job `coach-notes-purge` (daily 03:40 UTC, `coach_notes_purge()`) then deletes unshared (or rider-hidden) notes. Shared notes stay as the rider's copy; after coaching ended the coach can no longer edit or delete them.
  - Decision: reads are RPC-only (stricter than a table SELECT policy), so no client can enumerate notes.
- **Coach card** (`20270152000000_coach_cards.sql`, `src/lib/coachCard.js`, `/settings/coach-card`, public `/c/<slug>`, directory `/coaches`): tables `coach_cards`, `coach_packages`, `coach_card_edit_log`, `coach_card_reports` (no client privileges; RPC-only). RPCs: `get_coach_card` and `list_coaches` (anon-callable), `my_coach_card`, `save_coach_card`, `coach_card_slug_available`, `set_coach_card_visibility`, `report_coach_card`, and admin `admin_coach_card_reports` / `admin_resolve_coach_card_report` (`/admin/coach-cards`).
  - A card is private until the coach publishes it; the directory is a separate opt-in (`is_listed`, only possible while public; unpublishing also unlists). Public reads return nothing when the coach does not have the module (flag off), and signed-in viewers who are blocked either way get "not found". Public output never contains ids other than package ids, emails or private profile data; avatars only from the `avatars` bucket.
  - Slugs: 3-30 chars `a-z0-9-`, case-insensitive unique, reserved words rejected. Edits are limited to 60 per hour; reports to 5 per day (one per reporter and coach). Up to 6 packages, text only for now (price shown, no online payment; `stripe_*` columns are reserved for the Stripe phase). A card with an athlete limit shows a waitlist notice when full.
  - Pages are `noindex` and listed in `PRIVATE_PATHS`/not in the sitemap until the flag is switched on globally and we decide to make them indexable. The Open Graph image is text-only.
  - Decisions: directory listing is not yet restricted to verified coaches (to be revisited with licence verification); logo and cover banner are supported (public `coach-media` bucket, 5 MB, JPEG/PNG/WebP, own-prefix policies; URLs validated in `save_coach_card`, shown on `/c/<slug>`, `/coaches` and the OG image); the directory is linked from the card editor (status + "List me in the directory") and from the sidebar/footer when the module is on; SSR pages are anonymous, so block checks on applying are enforced in the onboarding step, not on the page.
- **Onboarding** (`20270153000000_coach_onboarding.sql`; tables `coach_card_questions`, `onboarding_submissions`, `onboarding_setup_log`, RPC-only): a rider applies to a coach via `submit_onboarding` (versioned questionnaire: about, goals, history, availability, equipment; optional health/PAR-Q; up to 5 custom coach questions; explicit consent version + SHA-256 text hash). It creates the normal rider-initiated coaching request and notifies the coach (`onboarding_submitted`, no content in the notification).
  - One submission per (coach, rider), updated on re-apply. No answer version history (privacy minimising). Answers are strictly validated (whitelisted keys, ranges, 20 KB cap); date of birth is required; health is never collected for under-18s and may be declined.
  - Coach access: `coach_applications` (health reduced to a boolean flag) and `coach_application_get`, only while the request is pending/active and consent is not withdrawn. Riders can edit, withdraw (cancels a pending request) or delete their answers at any time, even with the flag off.
  - Auto-setup: on accept, `coaching_accept_as` calls `apply_onboarding_setup` (failures never block acceptance). It only creates data when the rider has none yet: FTP, weight, LT1/LT2, up to 5 future races, up to 10 future "Unavailable" calendar notes. Existing data is never overwritten and rows are not stamped as coach-set. Outcomes are logged in `onboarding_setup_log` and shown to the rider via `my_onboarding`.
  - UI (`src/lib/coachOnboarding.js`, `OnboardingForm`, `ApplicationView`): public card shows "Apply to this coach" -> `/c/<slug>/apply` (login redirect, consent text with SHA-256 hash, one-page questionnaire (equipment is checkboxes only: `answers.equipment.items`, whitelisted in `onboarding_validate`, older free-text equipment answers still render; weight, latest FTP and thresholds are prefilled from the rider's profile and marked "from your profile", all editable, nothing is shared before the consent step; date of birth, sex, height and max HR are not stored on profiles so stay manual), optional package choice (stored in `onboarding_submissions.package_id`; the card has no pay buttons, payment starts after acceptance via the `payment_requested` notification and `my_payment_due()`), draft kept only in `sessionStorage` until submit). Coaches see pending applications on `/coach` and open `/coach/applications/<id>` to accept (`accept_application`) or decline. An application is the single request path: it creates only the `onboarding_submitted` notification (no `coach_request`), and `accept_coaching` refuses a pending relationship that has a submitted application ("Review the application to accept this athlete"); the standard UI shows "Review application" instead of Accept (`my_application_links()`); older duplicate `coach_request` notifications are marked read; they edit up to 5 applicant questions in `/settings/coach-card`. Riders manage their answers under Settings -> "My onboarding answers" (edit, withdraw consent, delete, see what auto-setup created); that panel stays visible with the flag off.
  - Decisions: the PAR-Q is the standard 7 questions; a YES shows the coach a hint to ask for medical clearance, not a block. No "What's new" entry yet: everything is dark behind the flag, so the entry will be added when the module is switched on globally (a news item must not advertise a feature users cannot see).
- **Chat** (`20270154000000_coach_chat.sql`, `src/lib/coachChat.js`, `/chat`, `/chat/<id>`, admin `/admin/chat-reports`; tables `chat_threads`, `chat_messages`, `chat_reads`, `chat_log`, `chat_reports`): one thread per coaching relationship (thread id = relationship id, created on the first message). Writes and reads go through RPCs (`send_chat_message`, `chat_messages_list`, `chat_threads_summary`, `edit_chat_message`, `delete_chat_message`, `mark_chat_read`, `report_chat_message`, `chat_export`, admin `admin_chat_reports` / `admin_resolve_chat_report`).
  - Starting a conversation (`20270161000000_chat_start_first_message.sql`): access is derived from the relationship, so `/chat/<relationship id>` opens (empty composer) before any message exists; the first send creates the thread. `/chat` lists every active relationship ("Start the conversation"); coaches get a Message button on each athlete card, `/coach/<id>/...` banner and the coaching settings panel, athletes in the "My coach" row. Ended relationships without history stay hidden. The left sidebar/drawer shows a "Messages" entry (`chat` icon, total unread badge) whenever `chat_threads_summary` returns a thread; in athlete context it is replaced by the athlete's own Messages entry (`/coach/<id>/chat`, same thread UI, athlete menu kept).
  - Pending (`20270166000000_chat_summary_pending.sql`): `chat_threads_summary` also returns `pending` relationships (read-only, `can_send: false`, `initiated_by_me`); `/chat` labels them (request sent / invitation waiting) and links to Settings to accept. One account can be coach of A and rider of B: both rows are returned (harness case `dual role`).
  - Opening pending (`20270167000000_chat_open_pending.sql`): `chat_messages_list` returns a read-only `status: 'pending'` thread (with `initiated_by_me`) for participants of a pending relationship, so `/chat/<id>` shows "Waiting for acceptance" (Accept button for the invitee) instead of "Conversation not found"; sending stays locked. Active relationships with no thread row open with an empty composer.
  - References (`20270168000000_chat_reference_candidates.sql`): the composer's + button (`chat_reference_candidates` RPC: the rider's 20 latest activities and planned workouts, available to both sides of an active thread) attaches a mention card via `send_chat_message(p_activity, p_workout)` (`chat_messages.activity_id` / `planned_workout_id`, rider-owned items only). It is a reference only: it never writes `planned_workouts.activity_id`, status or any activity column (harness-tested). The composer shows a hint explaining this.
  - Reasons (`20270169000000_chat_open_reason.sql`): `chat_messages_list` returns NULL only for strangers/unknown ids; participants get a read-only state with `status` (`pending`, `declined`, `blocked`, `ended_coach`, `ended_no_history`) shown by `/chat/<id>` via `threadStateMessage`; RPC load errors are surfaced instead of "not found". Harness invariant: every row of `chat_threads_summary` opens via `chat_messages_list` for the same user.
  - Convergence (`20270170000000_chat_converge.sql`): re-creates the final chat RPCs (access, summary, list, send, mark read, reference candidates) and their grants, because several chat migrations were renumbered after duplicate-version collisions and a database can end up on an older flag-gated definition. **Never rename or renumber a migration that may already be applied** (the Supabase integration records versions; a renamed file is a new, possibly out-of-order migration). Fix forward with a new higher-numbered idempotent migration instead.
  - Access: both sides read/send while the relationship is active; after it ends the rider keeps read-only access and the coach loses access immediately; blocks deny everything. Chat is NOT tied to the `coach_module` flag/allow-list (`20270162000000_chat_not_flag_gated.sql`): the flag only gates the business layer (coach card, onboarding, licences, billing, directory) and the Lab. `chat_messages` has a participant-only SELECT policy purely so Supabase realtime works; the UI treats realtime as a ping and re-reads via the RPC.
  - Limits: 4000 characters, 60 messages/hour/user, edit within 10 minutes, soft delete (body and links removed), reports 10/day with a body snapshot (admins only see reported messages). A message may link one of the rider's own activities or planned workouts (anything else is refused).
  - Notifications: `coach_message`, collapsed to one unread per sender/recipient, never containing message text; push/email reuse the existing notification delivery. Opening a thread marks it read.
  - Decisions: attachments (private storage bucket) are deferred; no typing indicators or read receipts shown; the coach's per-message data is not part of the coach-notes purge, and threads are deleted with the relationship (cascade) if an account is deleted.
- **Licence verification** (`20270155000000_coach_licences.sql`, `src/lib/coachLicence.js`, `/settings/coach-card`, admin `/admin/coach-licences`; tables `licence_bodies`, `coach_licences`, `licence_audit`, RPC-only; private bucket `licence-evidence`): a coach declares body + level (+ optional number and valid-until) and may upload evidence (PDF/JPEG/PNG/WebP, 5 MB, only under `<coach_id>/`, readable by the owner and admins). Status: `unverified` (self-declared, grey chip) -> `pending` (evidence submitted) -> `verified` (green chip) / `rejected` / `revoked` / `expired` (no chip; the card keeps working).
  - Admin notification (`20270173000000_licence_admin_notify.sql`): when a coach submits a licence with evidence (status `pending`), every admin gets a `licence_submitted` notification (in-app, plus email/push via the existing mechanism) linking to `/admin/coach-licences`; deduped to one unread per admin.
  - Directory (`20270174000000_directory_verified_licence.sql`): `/coaches` cards show the licence chip (body + level) only for licences that are `verified` and not past `valid_until`; `list_coaches` exposes just `{verified, body, level}` (never number, evidence or unverified status) and takes `p_verified_only` for the "Verified licence only" filter (`?verified=1`).
  - Only `admin_review_licence` (verify / reject / revoke; note required except for verify) and the daily job can set those statuses. A trigger sends any change of body, level, number, valid-until or evidence back to `pending` (or `unverified` without evidence), so verification can never carry over to different details. The licence number and evidence are never public; the card shows only verified/self-declared, body and level.
  - Notifications `licence_reviewed` (after each review) and `licence_expiring` (30 days before expiry and on expiry; pg_cron job `coach-licence-expiry`, SQL only). Rejected licences lose their evidence reference after 90 days. Admins see aggregate counts via `admin_licence_counts`.
  - Default body/level list (open decision O1, editable by admins in the `licence_bodies` table, no deploy needed): UCI (Level 1-3), British Cycling (Level 1-4), USA Cycling (Level 3-1), Cycling Australia (Foundation/Intermediate/Advanced), Cycling Canada (Community/Club/Provincial/National), other national federation (Basic/Intermediate/Advanced), other qualification.
  - Decisions: the directory is NOT restricted to verified coaches (licences are optional; revisit later); no directory badge yet (card only); deleting an account removes the licence rows, but the stored evidence file must be removed by the owner or a storage clean-up (SQL cannot delete storage blobs safely); the licence can be deleted with the flag off (privacy right).
- **Payments** (`20270156000000_coach_billing.sql`, `src/lib/server/stripe.js`, `/api/billing/*`, `/api/webhooks/stripe`): Stripe Connect Express + direct charges on the coach account (coach is merchant of record), test mode only, secrets from the environment only. See [coach-billing.md](coach-billing.md). Payment never gates coaching access.

### Ending coaching needs confirmation
Every "End coaching" / "Revoke access" action on an active relationship (settings panel, rider profile; coach and athlete side) opens `EndCoachingDialog` (`lib/endCoaching.js` holds the wording). It states what is deleted (coach notes 30 days after ending; shared notes stay as the athlete's copy), what the other side keeps (read-only chat access) and what is lost, offers the coach a notes export (.txt) first, and requires typing the person's name (or `END` when the name is unknown) before the button enables. Cancelling a pending request or invite deletes nothing and stays one click. The RPC `end_coaching` is unchanged.

## Macro planner (feature flag `macro_planner`, default off)
Long-term, high-level planning towards one A race (weekly TL targets, no workouts). Separate flag, same pattern as the coach module. See `docs/macro-planner.md`.
