// src/lib/server/mcpData.js
// Supabase implementation of the MCP tools' data adapter (src/lib/mcp/tools.js, docs/mcp.md).
//
// Runs with the SERVICE client. Planning goes only through the mcp_* SECURITY DEFINER wrappers
// (20270190000000_mcp_connector.sql), which resolve the acting user from the token hash themselves and re-check
// scope, coach relationship and every rule of the existing RPCs. Own-account reads filter every query by the
// token's user id explicitly (the same way /api/v1 does).

import { dayKey } from '../calendar.js'
import { ftpAt, fetchFtpHistory } from '../ftpHistory.js'
import { weightAt, fetchWeightHistory } from '../weightHistory.js'
import { fetchLtHistory, ltFromHistoryEntry, resolveLtAt } from '../lactateThresholds.js'
import { computeZones, fetchZoneHistory, resolveZonesAt, zonePctsFromEntry, zoneRanges, zoneBreakdown, zonesFromActivity, ZONE_SNAPSHOT_COLUMN } from '../powerZones.js'
import { LT_SNAPSHOT_COLUMNS } from '../lactateThresholds.js'
import { fetchFitnessActivities, dailyLoads, fitnessSummary, localDayKey } from '../fitnessForm.js'
import { visibleTemplatesFilter } from '../ownerScope.js'
import { runTemplateBatch, ownStore } from './templateBatchRun.js'
import { coachRunnableTemplates } from '../coachRuns.js'
import {
  ACTIVITY_SUMMARY_COLUMNS, activitySummaryView, computeSplits, peaksView, templateRunView, fitnessView, nextDay, safeLike,
} from '../mcp/views.js'
import { ToolError } from '../mcp/tools.js'
import { fetchGymDetail } from '../gymDetail.js'
import { gymDetailView, gymSummaryLines, plannedGymView } from '../mcp/gym.js'
import { computeAndStoreGymLoad } from './gymLoadStore.js'
import { computeCp, recordCp } from './criticalPowerData.js'
import { cpSummary } from '../criticalPower.js'

const GYM_SET_COLUMNS = 'activity_id, exercise_id, position, set_type, duration_s, reps, weight_kg, kind, rest_s, rpe, rir, tempo, side, load_mode'
const GYM_PAGE = 1000
const RUN_COLUMNS = 'id, activity_id, template_id, template_name, summary, efforts, by_coach, created_at, analysis_templates(name)'

class DataError extends Error {}

const displayName = (p) => (p ? (p.nickname || [p.first_name, p.last_name].filter(Boolean).join(' ') || null) : null)

function check({ data, error }) {
  if (error) throw new DataError(error.message || 'Database error')
  return data
}

/**
 * @param {{ service: object, tokenHash: string, userId: string }} args - userId comes from the verified token
 */
export function createMcpData({ service, tokenHash, userId }) {
  const rpc = async (name, args) => check(await service.rpc(name, { p_token_hash: tokenHash, ...args }))

  return {
    /** { user_id, macro_planner, has_macro_plan, coach_ai, coach_notes, athletes: [{ id, name, ai_access }] } */
    capabilities: () => rpc('mcp_capabilities', {}),

    async getAthlete({ riderId = null } = {}) {
      const owner = await riderFor(riderId, 'profile:read')
      const today = dayKey(new Date())
      const [profile, ftp, weight, lt, zones, races] = await Promise.all([
        service.from('profiles').select('ftp_w, nickname, first_name, last_name').eq('id', owner).maybeSingle(),
        fetchFtpHistory(service, owner),
        fetchWeightHistory(service, owner),
        fetchLtHistory(service, owner),
        fetchZoneHistory(service, owner),
        service.from('calendar_races').select('race_date, name, discipline, priority, location').eq('rider_id', owner).gte('race_date', today).order('race_date', { ascending: true }).limit(10),
      ])
      let cp = null
      try {
        cp = await computeCp(service, owner)
        await recordCp(service, owner, cp)
      } catch (err) {
        console.warn('mcp cp estimate failed:', err?.message)
      }
      const ftpW = ftpAt(ftp.history, today) ?? (Number(profile.data?.ftp_w) > 0 ? Number(profile.data.ftp_w) : null)
      const weightKg = weightAt(weight.history, today)
      const thresholds = ltFromHistoryEntry(resolveLtAt(lt.history, today))
      const z = computeZones({ lt: thresholds, ftp: ftpW, pcts: zonePctsFromEntry(resolveZonesAt(zones.history, today)) })
      return {
        ...(owner !== userId ? { athlete_id: owner, name: displayName(profile.data) } : {}),
        ftp_w: ftpW,
        weight_kg: weightKg,
        w_per_kg: ftpW && weightKg ? Math.round((ftpW / weightKg) * 100) / 100 : null,
        lactate_thresholds: thresholds ? { lt1_power_w: thresholds.lt1Power, lt1_hr_bpm: thresholds.lt1Hr, lt2_power_w: thresholds.lt2Power, lt2_hr_bpm: thresholds.lt2Hr } : null,
        power_zones: z ? { estimated: z.estimated, zones: zoneRanges(z).map((r) => ({ zone: r.zone, name: r.name, min_w: r.minW, max_w: r.maxW })) } : null,
        ...cpSummary(cp),
        upcoming_races: (races.data || []).map((r) => ({ date: r.race_date, name: r.name, discipline: r.discipline, priority: r.priority, location: r.location || null })),
      }
    },

    /** The CP / W′ estimate with its points and fit; nothing is stored. */
    async estimateCp({ riderId = null, days }) {
      const owner = await riderFor(riderId, 'activities:read')
      return computeCp(service, owner, { days })
    },

    listPlanned: ({ riderId, from, to }) => rpc('mcp_planned_list', { p_rider: riderId, p_from: from, p_to: to }).then((r) => r || []),
    createPlanned: ({ riderId, date, discipline, title, description, dsl, manifest }) =>
      rpc('mcp_planned_create', { p_rider: riderId, p_date: date, p_discipline: discipline, p_title: title, p_description: description, p_dsl: dsl, p_manifest: manifest, p_template_name: null }),
    // Writes by id: the athlete's AI-access switch first (mcp_assert_ai_access), then the wrapper (owner or coach).
    updatePlanned: (id, fields) => guarded('planned', id, () => rpc('mcp_planned_update', { p_id: id, p_fields: fields })),
    setStructure: (id, { dsl, manifest }) => guarded('planned', id, () => rpc('mcp_planned_set_structure', { p_id: id, p_dsl: dsl, p_manifest: manifest, p_template_name: null })),
    deletePlanned: (id) => guarded('planned', id, () => rpc('mcp_planned_delete', { p_id: id })),
    setPlannedGym: (id, exercises) => guarded('planned', id, () => rpc('mcp_planned_set_gym', { p_id: id, p_exercises: exercises })),

    /**
     * Completed gym session: save_gym_session acting as the token user (owner or active coach, audited), then the
     * gym load is recomputed like after an editor save (best effort: the sets are saved either way).
     */
    async saveGymSession(activityId, exercises) {
      const saved = await guarded('activity', activityId, () => rpc('mcp_gym_session_save', { p_activity: activityId, p_exercises: exercises }))
      try {
        await computeAndStoreGymLoad(service, activityId)
      } catch (err) {
        console.warn('mcp gym load recompute failed:', err?.message)
      }
      return saved
    },

    /** The detail right after a successful save (the wrapper already checked owner or coach). */
    async gymSessionAfterSave(activityId) {
      return gymDetailView(await fetchGymDetail(service, activityId), { edited: await gymEditStamp(activityId) })
    },
    getMacroPlan: ({ riderId }) => rpc('mcp_macro_plan_get', { p_rider: riderId }),

    /**
     * The rider's { ftpHistory, ltHistory, zoneHistory } for the planned-load estimate, loaded exactly like the
     * calendar's useRiderLoadContext (a history that fails to load is empty). Only called with the rider_id of
     * rows the mcp_planned_* wrappers returned, i.e. the token user or an athlete they actively coach.
     */
    async loadContext(riderId) {
      const hist = (p) => p.then((r) => r?.history || []).catch(() => [])
      const [ftpHistory, ltHistory, zoneHistory] = await Promise.all([
        hist(fetchFtpHistory(service, riderId)), hist(fetchLtHistory(service, riderId)), hist(fetchZoneHistory(service, riderId)),
      ])
      return { ftpHistory, ltHistory, zoneHistory }
    },

    listRaces: ({ riderId, from, to }) => rpc('mcp_races_list', { p_rider: riderId, p_from: from, p_to: to }).then((r) => r || []),
    createRace: ({ riderId, date, fields }) => rpc('mcp_race_create', { p_rider: riderId, p_date: date, p_fields: fields }),
    updateRace: (id, fields) => guarded('race', id, () => rpc('mcp_race_update', { p_id: id, p_fields: fields })),
    deleteRace: (id) => guarded('race', id, () => rpc('mcp_race_delete', { p_id: id })),

    listNotes: ({ riderId, from, to }) => rpc('mcp_notes_list', { p_rider: riderId, p_from: from, p_to: to }).then((r) => r || []),
    createNote: ({ riderId, date, fields }) => rpc('mcp_note_create', { p_rider: riderId, p_date: date, p_fields: fields }),
    updateNote: (id, fields) => guarded('note', id, () => rpc('mcp_note_update', { p_id: id, p_fields: fields })),
    deleteNote: (id) => guarded('note', id, () => rpc('mcp_note_delete', { p_id: id })),

    // Morning checks (20270194000000_morning_checks.sql): list for the token user or an actively coached
    // athlete; create / update only on the token user's own account.
    listMorningChecks: ({ riderId, from, to }) => rpc('mcp_morning_checks_list', { p_rider: riderId, p_from: from, p_to: to }).then((r) => r || []),
    createMorningCheck: ({ date, fields }) => rpc('mcp_morning_check_create', { p_date: date, p_fields: fields }),
    updateMorningCheck: (id, fields) => rpc('mcp_morning_check_update', { p_id: id, p_fields: fields }),

    // Coach messages through Claude (20270201000000_coach_ai_messages.sql): a draft first, sent only by its id.
    draftMessage: ({ riderId, body }) => rpc('mcp_message_draft', { p_rider: riderId, p_body: body }),
    sendMessage: (draftId) => rpc('mcp_message_send', { p_draft: draftId }),

    // Private coach notes (20270202000000_coach_ai_private_notes.sql): only the token user's own notes about an
    // athlete they actively coach (coach_ai flag + opt-out re-checked); never shared with the athlete from here.
    listCoachNotes: ({ riderId }) => rpc('mcp_coach_notes_list', { p_rider: riderId }).then((r) => r || []),
    saveCoachNote: ({ riderId, id, fields }) => rpc('mcp_coach_note_save', { p_rider: riderId, p_id: id, p_fields: fields }),

    // Effective-dated FTP / LT / weight entries valid on `date`, and the write (acting as the token user).
    thresholdsAt: ({ riderId, date }) => rpc('mcp_thresholds_at', { p_rider: riderId, p_date: date }),
    updateThresholds: ({ riderId, date, ftpW, lt, weightKg }) =>
      rpc('mcp_thresholds_update', { p_rider: riderId, p_date: date, p_ftp_w: ftpW, p_lt: lt, p_weight_kg: weightKg }),

    async listActivities({ riderId = null, from, to, limit }) {
      const owner = await riderFor(riderId, 'activities:read')
      const rows = check(
        await service.from('activities').select(ACTIVITY_SUMMARY_COLUMNS).eq('user_id', owner)
          .gte('activity_date', `${from}T00:00:00Z`).lt('activity_date', `${nextDay(to)}T00:00:00Z`)
          .order('activity_date', { ascending: false }).limit(limit)
      ) || []
      const [linked, gym, lt] = await Promise.all([
        linkedPlanned(owner, rows.map((r) => r.id)),
        gymLines(owner, rows.filter((r) => r.activity_type === 'gym').map((r) => r.id)),
        ltHistoryFor(owner, rows),
      ])
      return rows.map((r) => {
        const view = activitySummaryView(r, linked.get(r.id), lt)
        return r.activity_type === 'gym' ? { ...view, gym_exercises: gym.get(r.id) || null } : view
      })
    },

    async getActivity(id, { riderId = null, splitMinutes }) {
      const owner = await riderFor(riderId, 'activities:read')
      const cols = `${ACTIVITY_SUMMARY_COLUMNS}, time_series, ${ZONE_SNAPSHOT_COLUMN}, ${LT_SNAPSHOT_COLUMNS.filter((c) => c !== 'lt2_hr_at_activity').join(', ')}`
      const a = check(await service.from('activities').select(cols).eq('id', id).eq('user_id', owner).maybeSingle())
      if (!a) return null
      const isGym = a.activity_type === 'gym'
      const [curves, runs, linked, gymDetail, gymEdited, lt] = await Promise.all([
        service.from('activity_curves').select('curve_type, data').eq('activity_id', id),
        service.from('template_executions').select(RUN_COLUMNS).eq('activity_id', id).eq('user_id', owner).order('created_at', { ascending: false }).limit(10),
        linkedPlanned(owner, [id], true),
        isGym ? fetchGymDetail(service, id) : null,
        isGym ? gymEditStamp(id) : null,
        ltHistoryFor(owner, [a]),
      ])
      const curveMap = Object.fromEntries((curves.data || []).map((c) => [c.curve_type, c.data]))
      const zones = zonesFromActivity(a)
      const watts = Array.isArray(a.time_series?.watts) ? a.time_series.watts : null
      const plan = linked.get(id) || null
      return {
        ...activitySummaryView(a, plan, lt),
        planned_workout: plan ? {
          id: plan.id, title: plan.title, date: plan.workout_date, discipline: plan.discipline, structure: plan.structure_dsl || null, description: plan.description || '',
          ...(plan.discipline === 'gym' ? { exercises: plannedGymView(plan.gym_exercises) } : {}),
        } : null,
        ...(isGym ? { gym: gymDetailView(gymDetail, { edited: gymEdited }) } : {}),
        peaks: peaksView(curveMap),
        time_in_zones: watts && zones ? zoneBreakdown(watts, zones).map((r) => ({ zone: r.zone, name: r.name, min_w: r.minW, max_w: r.maxW, seconds: r.seconds, pct: r.pct })) : [],
        ...computeSplits(a.time_series, splitMinutes),
        template_results: (runs.data || []).map(templateRunView),
      }
    },

    /**
     * Own account: every template the user can see. Coach in athlete context (riderId): only the coach's own and
     * system templates, as in the app (coachRunnableTemplates).
     */
    async listTemplates({ riderId = null, query }) {
      const owner = await riderFor(riderId, 'activities:read')
      let q = service.from('analysis_templates').select('id, name, category, description, dsl_source, user_id').or(visibleTemplatesFilter(userId)).not('dsl_source', 'is', null)
      const like = safeLike(query)
      if (like) q = q.ilike('name', `%${like}%`)
      let rows = check(await q.order('name', { ascending: true }).limit(100)) || []
      if (owner !== userId) rows = coachRunnableTemplates(rows, userId)
      return rows.map((t) => ({ id: t.id, name: t.name, category: t.category || null, description: t.description || null, own: t.user_id === userId, system: !t.user_id, dsl: t.dsl_source }))
    },

    async runTemplate({ riderId = null, activityId, templateId }) {
      const owner = await riderFor(riderId, 'activities:read')
      const coach = owner !== userId
      const found = check(await service.from('analysis_templates').select('*').or(visibleTemplatesFilter(userId)).eq('id', templateId).limit(1)) || []
      const template = coach ? coachRunnableTemplates(found, userId)[0] : found[0]
      if (!template) throw new ToolError(coach ? 'Template not available: on an athlete\'s activity you can run your own or system templates (see list_templates)' : 'Template not available (see list_templates)')
      const store = coach ? mcpCoachStore(owner, template.id) : ownStore(service, userId, template.id)
      const [item] = await runTemplateBatch([activityId], template, store)
      if (!item || item.status === 'failed') throw new ToolError(`The template run failed: ${item?.reason || 'unknown error'}`)
      if (item.status === 'skipped') throw new ToolError(item.reason === 'No time series data' ? 'The activity has no stream data to analyse' : 'Activity not found')
      let run = null
      if (item.status === 'ok' || item.replaced) {
        let q = service.from('template_executions').select(RUN_COLUMNS).eq('activity_id', activityId).eq('template_id', template.id).eq('user_id', owner).eq('by_coach', coach)
        if (coach) q = q.eq('run_by_coach_id', userId)
        const rows = check(await q.limit(1))
        run = rows?.[0] ? templateRunView(rows[0]) : null
      }
      return { status: item.status, message: item.reason || null, template: template.name, result: run }
    },

    async getFitness({ riderId = null, days }) {
      const owner = await riderFor(riderId, 'activities:read')
      const { data: prof } = await service.from('profiles').select('include_gym_in_fitness').eq('id', owner).maybeSingle()
      const includeGym = prof?.include_gym_in_fitness !== false
      const [acts, lt] = await Promise.all([fetchFitnessActivities(service, { userId: owner, days, includeGym }), fetchLtHistory(service, owner)])
      if (acts.error) throw new DataError(acts.error.message)
      const { days: daily } = dailyLoads(acts.data, lt.error ? [] : lt.history)
      const today = localDayKey(new Date())
      return { today, include_gym: includeGym, ...fitnessView(fitnessSummary(daily, today, acts.firstDay), days) }
    },
  }

  /**
   * The rider a read acts on: the token user, or (athlete_id) an athlete the token user actively coaches, with the
   * coach_ai flag on and the athlete's AI access not turned off (mcp_resolve_coach_ai_rider checks all of it).
   */
  async function riderFor(riderId, scope) {
    if (!riderId || riderId === userId) return userId
    const resolved = await rpc('mcp_resolve_coach_ai_rider', { p_scope: scope, p_rider: riderId })
    if (!resolved) throw new DataError('Rider not found')
    return resolved
  }

  /** Runs a by-id write after the athlete's AI-access check (silent for own rows and unknown ids). */
  async function guarded(kind, id, write) {
    await rpc('mcp_assert_ai_access', { p_scope: 'plans:write', p_kind: kind, p_id: id })
    return write()
  }

  /** Coach template store over the connector wrappers (consent, flag and opt-out re-checked in SQL). */
  function mcpCoachStore(riderId, templateId) {
    return {
      async load(id) {
        const inputs = await rpc('mcp_coach_template_run_inputs', { p_activity: id }).catch(() => null)
        if (!inputs || inputs.user_id !== riderId) return null
        const { data: existing } = await service.from('template_executions').select('id').eq('activity_id', id).eq('template_id', templateId)
          .eq('user_id', riderId).eq('by_coach', true).eq('run_by_coach_id', userId).limit(1)
        return { activity: { ...inputs, id }, replaces: (existing || []).length > 0 }
      },
      async save(activity, { efforts, summary }) {
        await rpc('mcp_coach_save_template_run', { p_activity: activity.id, p_template: templateId, p_efforts: efforts, p_summary: summary })
      },
    }
  }

  /** LT history, read only when an activity needs a heart-rate load estimate without its own LT2 snapshot. */
  async function ltHistoryFor(owner, rows) {
    const needed = rows.some((r) => r.activity_type !== 'gym' && r.training_load == null && r.lt2_hr_at_activity == null)
    if (!needed) return []
    const { history, error } = await fetchLtHistory(service, owner)
    return error ? [] : history
  }

  async function linkedPlanned(owner, activityIds, full = false) {
    if (!activityIds.length) return new Map()
    const cols = full ? 'id, activity_id, title, workout_date, discipline, structure_dsl, description, gym_exercises' : 'id, activity_id, title, workout_date'
    const { data } = await service.from('planned_workouts').select(cols).eq('rider_id', owner).in('activity_id', activityIds)
    return new Map((data || []).map((w) => [w.activity_id, w]))
  }

  async function gymEditStamp(activityId) {
    const { data } = await service.from('gym_session_edits').select('edited_at, edited_by_coach').eq('activity_id', activityId).maybeSingle()
    return data || null
  }

  /** activity id -> [{ name, sets }] for the owner's gym sessions (two paged queries, no N+1). */
  async function gymLines(owner, activityIds) {
    const out = new Map()
    if (!activityIds.length) return out
    const page = async (table, cols) => {
      const rows = []
      for (let from = 0; ; from += GYM_PAGE) {
        const { data, error } = await service.from(table).select(cols).eq('user_id', owner).in('activity_id', activityIds)
          .order('activity_id').order('position').range(from, from + GYM_PAGE - 1)
        if (error) throw new DataError(error.message)
        rows.push(...(data || []))
        if (!data || data.length < GYM_PAGE) return rows
      }
    }
    const [exercises, sets] = await Promise.all([
      page('gym_exercises', 'id, activity_id, position, name, category, subtype, notes'),
      page('gym_sets', GYM_SET_COLUMNS),
    ])
    const byExercise = new Map(exercises.map((e) => [e.id, { ...e, sets: [] }]))
    for (const s of sets) byExercise.get(s.exercise_id)?.sets.push(s)
    const byActivity = new Map()
    for (const e of byExercise.values()) {
      if (!byActivity.has(e.activity_id)) byActivity.set(e.activity_id, [])
      byActivity.get(e.activity_id).push(e)
    }
    for (const [id, list] of byActivity) out.set(id, gymSummaryLines({ exercises: list }))
    return out
  }
}
