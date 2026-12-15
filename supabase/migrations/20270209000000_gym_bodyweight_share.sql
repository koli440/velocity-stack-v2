-- VelocityStack: bodyweight sets count in gym volume (bug report 2026-12-14).
--  * gym_exercises.bodyweight_pct: optional share of body weight (%) that the exercise's bodyweight / assisted sets move
--    (push-up ~65). NULL = the app's default (src/lib/gymDetail.js BODYWEIGHT_DEFAULTS, else 100 %).
--    Volume, estimated 1RM and gym load use: bodyweight = body weight x share + weight_kg; assisted = body weight x share
--    - weight_kg. Volume is computed in the app, nothing stored here changes.
--  * save_gym_session() stores the field (same contract otherwise; copied from 20270125000000_exercise_catalogue.sql).
-- Idempotent.

ALTER TABLE public.gym_exercises ADD COLUMN IF NOT EXISTS bodyweight_pct NUMERIC(4, 1);
ALTER TABLE public.gym_exercises DROP CONSTRAINT IF EXISTS gym_exercises_bodyweight_pct_check;
ALTER TABLE public.gym_exercises ADD CONSTRAINT gym_exercises_bodyweight_pct_check
    CHECK (bodyweight_pct IS NULL OR bodyweight_pct BETWEEN 5 AND 150);

CREATE OR REPLACE FUNCTION public.save_gym_session(p_activity UUID, p_exercises JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    a public.activities%ROWTYPE;
    ex JSONB;
    s JSONB;
    v_ex_id UUID;
    v_ex_pos INTEGER := 0;
    v_set_pos INTEGER := 0;
    v_old_ex INTEGER;
    v_old_sets INTEGER;
    v_by_coach BOOLEAN;
    v_cat UUID;
    v_h NUMERIC;
    v_bw NUMERIC;
BEGIN
    IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
    IF p_exercises IS NULL OR jsonb_typeof(p_exercises) <> 'array' THEN
        RAISE EXCEPTION 'Exercises must be a list';
    END IF;
    IF jsonb_array_length(p_exercises) > 100 THEN RAISE EXCEPTION 'Too many exercises (max 100)'; END IF;

    SELECT * INTO a FROM public.activities WHERE id = p_activity FOR UPDATE;
    IF NOT FOUND OR NOT (a.user_id = auth.uid() OR public.is_coach_of(a.user_id)) THEN
        RAISE EXCEPTION 'Activity not found';
    END IF;
    IF a.activity_type <> 'gym' THEN RAISE EXCEPTION 'Only gym sessions have exercises and sets'; END IF;
    v_by_coach := a.user_id <> auth.uid();

    SELECT count(*) INTO v_old_ex FROM public.gym_exercises WHERE activity_id = p_activity;
    SELECT count(*) INTO v_old_sets FROM public.gym_sets WHERE activity_id = p_activity AND set_type = 'active';

    DELETE FROM public.gym_exercises WHERE activity_id = p_activity;

    FOR ex IN SELECT value FROM jsonb_array_elements(p_exercises) LOOP
        IF jsonb_typeof(ex) <> 'object' OR jsonb_typeof(COALESCE(ex->'sets', '[]'::jsonb)) <> 'array' THEN
            RAISE EXCEPTION 'Invalid exercise';
        END IF;
        v_cat := NULL;
        IF COALESCE(ex->>'catalogue_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            v_cat := (ex->>'catalogue_id')::uuid;
        END IF;
        v_bw := NULL;
        IF ex ? 'bodyweight_pct' AND jsonb_typeof(ex->'bodyweight_pct') <> 'null' THEN
            IF jsonb_typeof(ex->'bodyweight_pct') <> 'number' THEN
                RAISE EXCEPTION 'Body weight share must be a number (%%)';
            END IF;
            v_bw := round((ex->>'bodyweight_pct')::numeric, 1);
            IF v_bw < 5 OR v_bw > 150 THEN RAISE EXCEPTION 'Body weight share must be between 5 and 150 %%'; END IF;
        END IF;
        INSERT INTO public.gym_exercises (activity_id, user_id, position, name, category, subtype, notes, catalogue_id, bodyweight_pct)
        VALUES (p_activity, a.user_id, v_ex_pos, btrim(ex->>'name'), NULLIF(ex->>'category', ''),
                NULLIF(ex->>'subtype', ''), NULLIF(btrim(COALESCE(ex->>'notes', '')), ''), v_cat, v_bw)
        RETURNING id INTO v_ex_id;
        v_ex_pos := v_ex_pos + 1;

        FOR s IN SELECT value FROM jsonb_array_elements(COALESCE(ex->'sets', '[]'::jsonb)) LOOP
            IF jsonb_typeof(s) <> 'object' OR jsonb_typeof(COALESCE(s->'metrics', '{}'::jsonb)) <> 'object' THEN
                RAISE EXCEPTION 'Invalid set';
            END IF;
            IF v_set_pos >= 1000 THEN RAISE EXCEPTION 'Too many sets (max 1000)'; END IF;
            IF s->'metrics' ? 'height_cm' AND jsonb_typeof(s->'metrics'->'height_cm') <> 'null' THEN
                IF jsonb_typeof(s->'metrics'->'height_cm') <> 'number' THEN
                    RAISE EXCEPTION 'Jump height must be a number (cm)';
                END IF;
                v_h := (s->'metrics'->>'height_cm')::numeric;
                IF v_h < 0 OR v_h > 400 THEN RAISE EXCEPTION 'Jump height must be between 0 and 400 cm'; END IF;
            END IF;
            INSERT INTO public.gym_sets (activity_id, exercise_id, user_id, position, set_type, start_time,
                                         duration_s, reps, weight_kg, kind, rest_s, rpe, rir, tempo, side,
                                         load_mode, notes, metrics)
            VALUES (p_activity, v_ex_id, a.user_id, v_set_pos, 'active',
                    NULLIF(s->>'start_time', '')::timestamptz,
                    NULLIF(s->>'duration_s', '')::numeric,
                    NULLIF(s->>'reps', '')::integer,
                    NULLIF(s->>'weight_kg', '')::numeric,
                    COALESCE(NULLIF(s->>'kind', ''), 'working'),
                    NULLIF(s->>'rest_s', '')::numeric,
                    NULLIF(s->>'rpe', '')::numeric,
                    NULLIF(s->>'rir', '')::numeric,
                    NULLIF(btrim(COALESCE(s->>'tempo', '')), ''),
                    NULLIF(s->>'side', ''),
                    COALESCE(NULLIF(s->>'load_mode', ''), 'weighted'),
                    NULLIF(btrim(COALESCE(s->>'notes', '')), ''),
                    COALESCE(s->'metrics', '{}'::jsonb));
            v_set_pos := v_set_pos + 1;
        END LOOP;
    END LOOP;

    INSERT INTO public.gym_session_edits (activity_id, user_id, edited_at, edited_by, edited_by_coach)
    VALUES (p_activity, a.user_id, NOW(), auth.uid(), v_by_coach)
    ON CONFLICT (activity_id) DO UPDATE
        SET edited_at = EXCLUDED.edited_at, edited_by = EXCLUDED.edited_by,
            edited_by_coach = EXCLUDED.edited_by_coach;

    UPDATE public.activities SET gym_detail_checked_at = COALESCE(gym_detail_checked_at, NOW())
     WHERE id = p_activity;

    IF v_by_coach THEN
        PERFORM public.record_coach_edit(a.user_id, 'gym_sets', p_activity, 'update',
            jsonb_build_object('exercises', v_old_ex, 'sets', v_old_sets),
            jsonb_build_object('exercises', v_ex_pos, 'sets', v_set_pos));
    END IF;

    RETURN jsonb_build_object('exercises', v_ex_pos, 'sets', v_set_pos, 'edited_by_coach', v_by_coach);
END;
$$;
REVOKE ALL ON FUNCTION public.save_gym_session(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_gym_session(UUID, JSONB) TO authenticated;

-- Sessions that already have bodyweight / assisted sets are re-scored (gym load model 3 counts their load) the next
-- time the rider opens the app (self-service backfill). Affects 3 sessions as of 2026-12-14.
UPDATE public.activities a SET gym_load_stale = TRUE
 WHERE a.activity_type = 'gym' AND a.gym_load_at IS NOT NULL AND a.gym_load_stale IS NOT TRUE
   AND EXISTS (SELECT 1 FROM public.gym_sets s
                WHERE s.activity_id = a.id AND s.set_type = 'active' AND s.load_mode IN ('bodyweight', 'assisted'));
