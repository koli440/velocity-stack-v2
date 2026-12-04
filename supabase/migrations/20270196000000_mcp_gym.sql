-- Gym details in the MCP connector (docs/mcp.md). Additive and idempotent. Rides are not touched.
--
--  * planned_workouts.gym_exercises: the prescribed exercises of a planned gym workout, a JSON list
--    [{name, notes?, sets: [{kind?, reps?, reps_max?, weight_kg?, duration_s?, rest_s?, rpe?, rir?, tempo?, side?,
--    load_mode?, notes?}]}]. NULL = none. Display data only (the app shows it in the planned workout dialog); the
--    shape is validated by the app / connector, the database bounds size and shape. Clients cannot write it
--    directly (the column grant is unchanged); the write path is mcp_planned_set_gym (below).
--  * planned_workout_duplicate copies it.
--  * mcp_planned_set_gym: sets / clears the exercises of a planned GYM workout (own calendar or active coach,
--    the same planned_workouts_can_plan rule as every other planned-workout write; the stamp trigger records who).
--  * mcp_gym_session_save: replaces the exercises and sets of a completed gym session through the app's own
--    save_gym_session() (rider or active coach, audited, "edited" flag), acting as the token user.

-- 1. Column --------------------------------------------------------------------------------------
ALTER TABLE public.planned_workouts ADD COLUMN IF NOT EXISTS gym_exercises JSONB;
ALTER TABLE public.planned_workouts DROP CONSTRAINT IF EXISTS planned_workouts_gym_exercises_check;
ALTER TABLE public.planned_workouts ADD CONSTRAINT planned_workouts_gym_exercises_check
    CHECK (gym_exercises IS NULL OR (jsonb_typeof(gym_exercises) = 'array'
                                     AND jsonb_array_length(gym_exercises) BETWEEN 1 AND 50
                                     AND pg_column_size(gym_exercises) <= 32000));

-- 2. Duplicate keeps the exercises ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.planned_workout_duplicate(p_id UUID, p_date DATE)
RETURNS public.planned_workouts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    w public.planned_workouts%ROWTYPE;
    v_row public.planned_workouts%ROWTYPE;
BEGIN
    SELECT * INTO w FROM public.planned_workouts WHERE id = p_id;
    IF NOT FOUND OR NOT public.planned_workouts_can_plan(w.rider_id) THEN
        RAISE EXCEPTION 'Planned workout not found';
    END IF;
    INSERT INTO public.planned_workouts
        (rider_id, workout_date, discipline, title, description,
         structure_dsl, structure_manifest, source_template_name, gym_exercises)
    VALUES
        (w.rider_id, p_date, w.discipline, w.title, w.description,
         w.structure_dsl, w.structure_manifest, w.source_template_name, w.gym_exercises)
    RETURNING * INTO v_row;
    RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.planned_workout_duplicate(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.planned_workout_duplicate(UUID, DATE) TO authenticated;

-- 3. Planned gym exercises (connector) ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_planned_set_gym(p_token_hash TEXT, p_id UUID, p_exercises JSONB)
RETURNS public.planned_workouts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
    w public.planned_workouts%ROWTYPE;
    v_ex JSONB := CASE WHEN p_exercises IS NULL OR p_exercises = '[]'::JSONB THEN NULL ELSE p_exercises END;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    SELECT * INTO w FROM public.planned_workouts WHERE id = p_id;
    IF NOT FOUND OR NOT public.planned_workouts_can_plan(w.rider_id) THEN
        RAISE EXCEPTION 'Planned workout not found';
    END IF;
    IF v_ex IS NOT NULL AND w.discipline <> 'gym' THEN
        RAISE EXCEPTION 'Only gym workouts have exercises';
    END IF;
    IF v_ex IS NOT NULL AND (jsonb_typeof(v_ex) <> 'array' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_ex) e
         WHERE jsonb_typeof(e) <> 'object'
            OR jsonb_typeof(e->'name') IS DISTINCT FROM 'string'
            OR jsonb_typeof(COALESCE(e->'sets', '[]'::JSONB)) <> 'array')) THEN
        RAISE EXCEPTION 'Invalid exercises';
    END IF;
    BEGIN
        UPDATE public.planned_workouts SET gym_exercises = v_ex WHERE id = p_id RETURNING * INTO w;
    EXCEPTION WHEN check_violation THEN
        RAISE EXCEPTION 'Invalid exercises';
    END;
    RETURN w;
END;
$$;

-- 4. Completed gym sessions (connector) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_gym_session_save(p_token_hash TEXT, p_activity UUID, p_exercises JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
BEGIN
    PERFORM public.mcp_act_as(v_user);
    -- save_gym_session re-checks owner or active coach, gym type, limits and value ranges, and audits coach edits.
    RETURN public.save_gym_session(p_activity, p_exercises);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_planned_set_gym(TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_gym_session_save(TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_planned_set_gym(TEXT, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_gym_session_save(TEXT, UUID, JSONB) TO service_role;
