-- Nordic skiing, ice skating and every other sport join the shared sport model (src/lib/sportType.js).
--  * activities.activity_type also accepts 'ski' (Nordic: nordic_ski / skate_ski / backcountry_ski / roller_ski
--    flavours in ride_type), 'skate' (ice_skate) and 'other' (any remaining sport; ride_type 'other').
--  * activities.source_sport: the source's own sport name of an Other activity ("Walk", "Yoga"...), its label;
--    also exposed as the last column of shared_activities.
--  * coach_fitness_activities returns the new types too (same body as 20270185000000, type filter widened): they
--    count toward Fitness / Fatigue / Form from heart rate, like runs.
--  * One-time re-open of the history backfill: finished backfills never listed these sports. Activities already
--    imported are skipped by external id, so only the missing ones are fetched within the usual quotas and the
--    Strava request budget.
-- Additive and idempotent (the re-open only touches finished backfills).

INSERT INTO public.ride_types (key, label, has_gear, sort_order) VALUES
    ('nordic_ski', 'Nordic ski', FALSE, 150),
    ('skate_ski', 'Skate ski', FALSE, 160),
    ('backcountry_ski', 'Backcountry ski', FALSE, 170),
    ('roller_ski', 'Roller ski', FALSE, 180),
    ('ice_skate', 'Ice skate', FALSE, 190),
    ('other', 'Other', FALSE, 200)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.activities DROP CONSTRAINT IF EXISTS activities_activity_type_check;
ALTER TABLE public.activities ADD CONSTRAINT activities_activity_type_check
    CHECK (activity_type IN ('ride', 'run', 'swim', 'ski', 'skate', 'gym', 'other'));

ALTER TABLE public.activities ADD COLUMN IF NOT EXISTS source_sport TEXT;
ALTER TABLE public.activities DROP CONSTRAINT IF EXISTS activities_source_sport_length;
ALTER TABLE public.activities ADD CONSTRAINT activities_source_sport_length
    CHECK (source_sport IS NULL OR char_length(source_sport) <= 64);

-- shared_activities (same body as 20270144000000) gains source_sport as its last column, so feeds and coaches see
-- an Other activity's name.
CREATE OR REPLACE VIEW public.shared_activities AS
    SELECT
        a.id, a.user_id, a.track_id, a.title, a.description, a.activity_date, a.created_at, a.chainring, a.cog,
        a.crank_length_mm, a.distance_m, a.max_cadence_rpm, a.max_speed_kmh, a.max_power_w, a.peak_torque_nm,
        a.start_time, a.elapsed_time_s, a.moving_time_s, a.avg_speed_kmh, a.avg_power_w, a.normalized_power_w,
        a.avg_cadence_rpm, a.avg_torque_nm, a.avg_hr, a.max_hr, a.elevation_gain_m, a.elevation_loss_m,
        a.intensity_factor, a.training_load, a.speed_source, a.bike_model, a.handlebar_setup, a.helmet,
        a.perceived_exertion, a.curves_data, a.processing_status, a.visibility, a.badges,
        (SELECT jsonb_build_object('name', t.name, 'length_m', t.length_m, 'surface', t.surface)
           FROM public.tracks t WHERE t.id = a.track_id) AS tracks,
        CASE
            WHEN COALESCE(a.route_preview_zone, 'none') =
                 public.zone_signature(p.privacy_zone_lat, p.privacy_zone_lng, p.privacy_zone_radius_m)
             AND public.can_view_route_map(a.user_id)
            THEN a.route_preview
            ELSE NULL
        END AS route_preview,
        CASE
            WHEN a.time_series IS NULL THEN NULL
            ELSE (a.time_series - 'latitude' - 'longitude')
                 || COALESCE(public.shared_route_gps(a.user_id, a.time_series), '{}'::jsonb)
        END AS time_series,
        a.power_preview, a.ride_type, a.gears, a.gear_segments, a.gear_set_by, a.gear_set_at, a.gear_set_by_coach,
        a.is_race, a.race_tag_auto, a.race_set_by, a.race_set_at, a.race_set_by_coach, a.activity_type, a.calories,
        a.gym_load_model,
        CASE WHEN a.external_source LIKE 'partner:%' THEN a.external_source ELSE a.source END AS import_source,
        a.source_sport
    FROM public.activities a
    JOIN public.profiles p ON p.id = a.user_id
    WHERE a.user_id = auth.uid()
       OR public.is_coach_of(a.user_id)
       OR (
            NOT public.is_blocked_between(auth.uid(), a.user_id)
            AND (
                a.visibility = 'public'
                OR (
                    a.visibility = 'followers'
                    AND EXISTS (
                        SELECT 1 FROM public.follows f
                        WHERE f.follower_id = auth.uid() AND f.followee_id = a.user_id
                    )
                )
            )
       );

REVOKE ALL ON public.shared_activities FROM PUBLIC, anon;
GRANT SELECT ON public.shared_activities TO authenticated;

DROP FUNCTION IF EXISTS public.coach_fitness_activities(UUID[], INTEGER);
CREATE FUNCTION public.coach_fitness_activities(
    p_riders UUID[] DEFAULT NULL,
    p_days INTEGER DEFAULT 365
)
RETURNS TABLE (
    rider_id UUID,
    id UUID,
    activity_date TIMESTAMPTZ,
    training_load NUMERIC,
    moving_time_s NUMERIC,
    elapsed_time_s NUMERIC,
    duration_sec NUMERIC,
    avg_hr NUMERIC,
    lthr NUMERIC,
    first_activity_at TIMESTAMPTZ,
    activity_type TEXT,
    gym_load_model SMALLINT,
    include_gym BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    WITH riders AS (
        SELECT c.rider_id
        FROM public.coaching_relationships c
        WHERE c.coach_id = auth.uid()
          AND c.status = 'active'
          AND public.is_coach_of(c.rider_id)
          AND (p_riders IS NULL OR c.rider_id = ANY (p_riders))
    )
    SELECT a.user_id,
           a.id,
           a.activity_date,
           a.training_load::NUMERIC,
           a.moving_time_s::NUMERIC,
           a.elapsed_time_s::NUMERIC,
           a.duration_sec::NUMERIC,
           a.avg_hr::NUMERIC,
           COALESCE(
               a.lt2_hr_at_activity,
               (SELECT h.lt2_hr FROM public.lactate_threshold_history h
                 WHERE h.user_id = a.user_id
                   AND h.effective_from <= (a.activity_date AT TIME ZONE 'UTC')::DATE
                 ORDER BY h.effective_from DESC LIMIT 1)
           )::NUMERIC,
           (SELECT MIN(f.activity_date) FROM public.activities f
             WHERE f.user_id = a.user_id
               AND (f.activity_type IN ('ride', 'run', 'swim', 'ski', 'skate', 'other')
                    OR (f.activity_type = 'gym' AND f.gym_load_model IS NOT NULL AND COALESCE(p.include_gym_in_fitness, TRUE)))),
           a.activity_type,
           a.gym_load_model,
           COALESCE(p.include_gym_in_fitness, TRUE)
    FROM riders r
    JOIN public.activities a ON a.user_id = r.rider_id
    JOIN public.profiles p ON p.id = a.user_id
    WHERE a.activity_date >= NOW() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 365), 1), 800))
      AND (a.activity_type IN ('ride', 'run', 'swim', 'ski', 'skate', 'other')
           OR (a.activity_type = 'gym' AND a.gym_load_model IS NOT NULL AND COALESCE(p.include_gym_in_fitness, TRUE)))
    ORDER BY a.user_id, a.activity_date, a.id
$$;
REVOKE ALL ON FUNCTION public.coach_fitness_activities(UUID[], INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coach_fitness_activities(UUID[], INTEGER) TO authenticated;


UPDATE public.connections
SET backfill_complete = FALSE,
    backfill_cursor = NULL,
    backfill_imported = 0,
    backfill_total = NULL,
    last_attempt_at = NULL,
    updated_at = NOW()
WHERE provider IN ('strava', 'intervals', 'wahoo')
  AND status <> 'disconnected'
  AND backfill_complete = TRUE;

NOTIFY pgrst, 'reload schema';
