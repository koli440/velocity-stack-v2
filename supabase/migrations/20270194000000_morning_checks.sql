-- Morning check (readiness): one short morning protocol per rider and day (docs/morning-check.md).
--
--  * morning_checks: resting HR, optional HRV (rMSSD, ln derived by the database), sleep / legs / mood 1-5,
--    a short note and the source (manual entry or a live Bluetooth measurement). One row per rider and day.
--  * Sharing model of calendar notes, but read-only for the coach: the rider reads and writes their own rows;
--    the rider's ACTIVE coach (is_coach_of, checked per statement) can only read them. Nobody else.
--  * MCP connector wrappers (pattern of 20270191000000_mcp_races_notes.sql): the user is resolved from the
--    token hash, list = plans:read (coaches may pass an athlete), create / update = plans:write and own
--    account only. update_athlete_thresholds writes the effective-dated FTP / LT / weight history acting as
--    the token user (own account or an actively coached athlete, as the app allows), so the existing stamp,
--    audit and re-snapshot triggers run exactly as for an edit in the app.
--  * EXECUTE of every mcp_* function for service_role only. Additive and idempotent.

-- 1. Table ---------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.morning_checks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rider_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    check_date DATE NOT NULL,
    measured_at TIMESTAMPTZ,
    resting_hr_bpm SMALLINT NOT NULL,
    rmssd_ms NUMERIC(5,1),
    ln_rmssd NUMERIC(6,4) GENERATED ALWAYS AS (
        CASE WHEN rmssd_ms IS NULL OR rmssd_ms <= 0 THEN NULL ELSE round(ln(rmssd_ms), 4) END
    ) STORED,
    sleep_score SMALLINT NOT NULL,
    legs_score SMALLINT NOT NULL,
    mood_score SMALLINT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT morning_checks_one_per_day UNIQUE (rider_id, check_date),
    CONSTRAINT morning_checks_date_range CHECK (check_date BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
    CONSTRAINT morning_checks_rhr_range CHECK (resting_hr_bpm BETWEEN 25 AND 150),
    CONSTRAINT morning_checks_rmssd_range CHECK (rmssd_ms IS NULL OR rmssd_ms BETWEEN 1 AND 300),
    CONSTRAINT morning_checks_sleep_range CHECK (sleep_score BETWEEN 1 AND 5),
    CONSTRAINT morning_checks_legs_range CHECK (legs_score BETWEEN 1 AND 5),
    CONSTRAINT morning_checks_mood_range CHECK (mood_score BETWEEN 1 AND 5),
    CONSTRAINT morning_checks_note_len CHECK (char_length(note) <= 500),
    CONSTRAINT morning_checks_source CHECK (source IN ('manual', 'ble'))
);

CREATE INDEX IF NOT EXISTS idx_morning_checks_rider_date ON public.morning_checks (rider_id, check_date DESC);

-- 2. Trigger: trims the note, keeps created_at, stamps updated_at, never moves a row to another rider ----
CREATE OR REPLACE FUNCTION public.morning_checks_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    NEW.note := btrim(COALESCE(NEW.note, ''));
    IF TG_OP = 'INSERT' THEN
        NEW.created_at := NOW();
        NEW.updated_at := NOW();
        RETURN NEW;
    END IF;
    IF NEW.rider_id IS DISTINCT FROM OLD.rider_id THEN
        RAISE EXCEPTION 'A morning check cannot be moved to another rider';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_morning_checks_stamp ON public.morning_checks;
CREATE TRIGGER trg_morning_checks_stamp
    BEFORE INSERT OR UPDATE ON public.morning_checks
    FOR EACH ROW EXECUTE FUNCTION public.morning_checks_stamp();

REVOKE ALL ON FUNCTION public.morning_checks_stamp() FROM PUBLIC, anon, authenticated;

-- 3. RLS: the rider reads and writes, the active coach reads --------------------------------
ALTER TABLE public.morning_checks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "morning_checks_select" ON public.morning_checks;
DROP POLICY IF EXISTS "morning_checks_insert" ON public.morning_checks;
DROP POLICY IF EXISTS "morning_checks_update" ON public.morning_checks;
DROP POLICY IF EXISTS "morning_checks_delete" ON public.morning_checks;

CREATE POLICY "morning_checks_select" ON public.morning_checks FOR SELECT TO authenticated
    USING (rider_id = auth.uid() OR public.is_coach_of(rider_id));
CREATE POLICY "morning_checks_insert" ON public.morning_checks FOR INSERT TO authenticated
    WITH CHECK (rider_id = auth.uid());
CREATE POLICY "morning_checks_update" ON public.morning_checks FOR UPDATE TO authenticated
    USING (rider_id = auth.uid()) WITH CHECK (rider_id = auth.uid());
CREATE POLICY "morning_checks_delete" ON public.morning_checks FOR DELETE TO authenticated
    USING (rider_id = auth.uid());

-- 4. Privileges: only the writable columns (ln_rmssd and the timestamps belong to the database) ----
REVOKE ALL ON public.morning_checks FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.morning_checks TO authenticated;
GRANT INSERT (rider_id, check_date, measured_at, resting_hr_bpm, rmssd_ms, sleep_score, legs_score, mood_score, note, source)
    ON public.morning_checks TO authenticated;
GRANT UPDATE (check_date, measured_at, resting_hr_bpm, rmssd_ms, sleep_score, legs_score, mood_score, note, source)
    ON public.morning_checks TO authenticated;

-- 5. MCP wrappers: morning checks -----------------------------------------------------------
-- The range may be up to 450 days: list_morning_checks reads 70 days before `from` for the baseline.
CREATE OR REPLACE FUNCTION public.mcp_morning_checks_list(p_token_hash TEXT, p_rider UUID, p_from DATE, p_to DATE)
RETURNS SETOF public.morning_checks
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_rider(p_token_hash, 'plans:read', p_rider);
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 450 THEN
        RAISE EXCEPTION 'Pick a range of at most 366 days';
    END IF;
    RETURN QUERY
        SELECT m.* FROM public.morning_checks m
         WHERE m.rider_id = v_rider AND m.check_date BETWEEN p_from AND p_to
         ORDER BY m.check_date, m.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.mcp_morning_check_create(p_token_hash TEXT, p_date DATE, p_fields JSONB)
RETURNS public.morning_checks
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    -- Own account only: a coach can read an athlete's checks but never write them.
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
    f JSONB := COALESCE(p_fields, '{}'::JSONB);
    m public.morning_checks%ROWTYPE;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    IF jsonb_typeof(f) <> 'object' OR EXISTS (
        SELECT 1 FROM jsonb_object_keys(f) k
         WHERE k NOT IN ('measured_at', 'resting_hr_bpm', 'rmssd_ms', 'sleep_score', 'legs_score', 'mood_score', 'note', 'source')) THEN
        RAISE EXCEPTION 'Invalid fields';
    END IF;
    IF EXISTS (SELECT 1 FROM public.morning_checks WHERE rider_id = v_user AND check_date = p_date) THEN
        RAISE EXCEPTION 'A morning check already exists for this day';
    END IF;
    BEGIN
        INSERT INTO public.morning_checks (rider_id, check_date, measured_at, resting_hr_bpm, rmssd_ms, sleep_score, legs_score, mood_score, note, source)
        VALUES (v_user, p_date, (f->>'measured_at')::TIMESTAMPTZ, (f->>'resting_hr_bpm')::SMALLINT, (f->>'rmssd_ms')::NUMERIC,
                (f->>'sleep_score')::SMALLINT, (f->>'legs_score')::SMALLINT, (f->>'mood_score')::SMALLINT,
                COALESCE(f->>'note', ''), COALESCE(f->>'source', 'manual'))
        RETURNING * INTO m;
    EXCEPTION
        WHEN unique_violation THEN
            RAISE EXCEPTION 'A morning check already exists for this day';
        WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range
             OR invalid_datetime_format OR datetime_field_overflow THEN
            RAISE EXCEPTION 'Invalid morning check values';
    END;
    RETURN m;
END;
$$;

CREATE OR REPLACE FUNCTION public.mcp_morning_check_update(p_token_hash TEXT, p_id UUID, p_fields JSONB)
RETURNS public.morning_checks
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
    f JSONB := COALESCE(p_fields, '{}'::JSONB);
    m public.morning_checks%ROWTYPE;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    IF jsonb_typeof(f) <> 'object' OR EXISTS (
        SELECT 1 FROM jsonb_object_keys(f) k
         WHERE k NOT IN ('check_date', 'measured_at', 'resting_hr_bpm', 'rmssd_ms', 'sleep_score', 'legs_score', 'mood_score', 'note', 'source')) THEN
        RAISE EXCEPTION 'Invalid fields';
    END IF;
    SELECT * INTO m FROM public.morning_checks WHERE id = p_id;
    IF NOT FOUND OR m.rider_id <> v_user THEN
        RAISE EXCEPTION 'Morning check not found';
    END IF;
    BEGIN
        UPDATE public.morning_checks SET
            check_date     = CASE WHEN f ? 'check_date' THEN (f->>'check_date')::DATE ELSE check_date END,
            measured_at    = CASE WHEN f ? 'measured_at' THEN (f->>'measured_at')::TIMESTAMPTZ ELSE measured_at END,
            resting_hr_bpm = CASE WHEN f ? 'resting_hr_bpm' THEN (f->>'resting_hr_bpm')::SMALLINT ELSE resting_hr_bpm END,
            rmssd_ms       = CASE WHEN f ? 'rmssd_ms' THEN (f->>'rmssd_ms')::NUMERIC ELSE rmssd_ms END,
            sleep_score    = CASE WHEN f ? 'sleep_score' THEN (f->>'sleep_score')::SMALLINT ELSE sleep_score END,
            legs_score     = CASE WHEN f ? 'legs_score' THEN (f->>'legs_score')::SMALLINT ELSE legs_score END,
            mood_score     = CASE WHEN f ? 'mood_score' THEN (f->>'mood_score')::SMALLINT ELSE mood_score END,
            note           = CASE WHEN f ? 'note' THEN COALESCE(f->>'note', '') ELSE note END,
            source         = CASE WHEN f ? 'source' THEN COALESCE(f->>'source', 'manual') ELSE source END
         WHERE id = p_id RETURNING * INTO m;
    EXCEPTION
        WHEN unique_violation THEN
            RAISE EXCEPTION 'A morning check already exists for this day';
        WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range
             OR invalid_datetime_format OR datetime_field_overflow THEN
            RAISE EXCEPTION 'Invalid morning check values';
    END;
    RETURN m;
END;
$$;

-- 6. MCP wrappers: athlete thresholds (FTP, LT1/LT2, weight) ---------------------------------
-- Entries valid on p_date (latest effective_from <= p_date) and whether one exists exactly on that day, so
-- the tool can merge and validate with the app's own rules before writing.
CREATE OR REPLACE FUNCTION public.mcp_thresholds_at(p_token_hash TEXT, p_rider UUID, p_date DATE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_rider(p_token_hash, 'plans:write', p_rider);
BEGIN
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'Invalid threshold values';
    END IF;
    RETURN jsonb_build_object(
        'rider_id', v_rider,
        'ftp', (SELECT to_jsonb(h) - 'user_id' FROM (
            SELECT id, user_id, effective_from, ftp_w FROM public.ftp_history
             WHERE user_id = v_rider AND effective_from <= p_date ORDER BY effective_from DESC LIMIT 1) h),
        'lt', (SELECT to_jsonb(h) - 'user_id' FROM (
            SELECT id, user_id, effective_from, lt1_power_w, lt1_hr, lt2_power_w, lt2_hr FROM public.lactate_threshold_history
             WHERE user_id = v_rider AND effective_from <= p_date ORDER BY effective_from DESC LIMIT 1) h),
        'weight', (SELECT to_jsonb(h) - 'user_id' FROM (
            SELECT id, user_id, effective_from, weight_kg FROM public.weight_history
             WHERE user_id = v_rider AND effective_from <= p_date ORDER BY effective_from DESC LIMIT 1) h)
    );
END;
$$;

-- Writes the given values effective from p_date (an entry on that exact day is replaced, like saving in the
-- app). p_lt is the complete LT entry (four values, nulls allowed) already merged and validated by the tool.
CREATE OR REPLACE FUNCTION public.mcp_thresholds_update(p_token_hash TEXT, p_rider UUID, p_date DATE, p_ftp_w INTEGER, p_lt JSONB, p_weight_kg NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_rider(p_token_hash, 'plans:write', p_rider);
BEGIN
    IF p_date IS NULL OR p_date < DATE '1970-01-01' OR p_date > CURRENT_DATE + 1 THEN
        RAISE EXCEPTION 'Invalid threshold values';
    END IF;
    IF p_ftp_w IS NULL AND p_lt IS NULL AND p_weight_kg IS NULL THEN
        RAISE EXCEPTION 'Nothing to update';
    END IF;
    IF p_lt IS NOT NULL AND (jsonb_typeof(p_lt) <> 'object' OR EXISTS (
        SELECT 1 FROM jsonb_object_keys(p_lt) k WHERE k NOT IN ('lt1_power_w', 'lt1_hr', 'lt2_power_w', 'lt2_hr'))) THEN
        RAISE EXCEPTION 'Invalid fields';
    END IF;
    BEGIN
        IF p_ftp_w IS NOT NULL THEN
            INSERT INTO public.ftp_history (user_id, effective_from, ftp_w, source, source_activity_id, source_run_id)
            VALUES (v_rider, p_date, p_ftp_w, NULL, NULL, NULL)
            ON CONFLICT (user_id, effective_from) DO UPDATE
               SET ftp_w = EXCLUDED.ftp_w, source = NULL, source_activity_id = NULL, source_run_id = NULL;
        END IF;
        IF p_lt IS NOT NULL THEN
            IF (p_lt->>'lt1_power_w')::INTEGER >= (p_lt->>'lt2_power_w')::INTEGER
               OR (p_lt->>'lt1_hr')::INTEGER >= (p_lt->>'lt2_hr')::INTEGER THEN
                RAISE EXCEPTION 'Invalid threshold values';
            END IF;
            INSERT INTO public.lactate_threshold_history (user_id, effective_from, lt1_power_w, lt1_hr, lt2_power_w, lt2_hr, source, source_activity_id, source_run_id)
            VALUES (v_rider, p_date, (p_lt->>'lt1_power_w')::INTEGER, (p_lt->>'lt1_hr')::INTEGER,
                    (p_lt->>'lt2_power_w')::INTEGER, (p_lt->>'lt2_hr')::INTEGER, NULL, NULL, NULL)
            ON CONFLICT (user_id, effective_from) DO UPDATE
               SET lt1_power_w = EXCLUDED.lt1_power_w, lt1_hr = EXCLUDED.lt1_hr,
                   lt2_power_w = EXCLUDED.lt2_power_w, lt2_hr = EXCLUDED.lt2_hr,
                   source = NULL, source_activity_id = NULL, source_run_id = NULL;
        END IF;
        IF p_weight_kg IS NOT NULL THEN
            INSERT INTO public.weight_history (user_id, effective_from, weight_kg)
            VALUES (v_rider, p_date, round(p_weight_kg, 1))
            ON CONFLICT (user_id, effective_from) DO UPDATE SET weight_kg = EXCLUDED.weight_kg;
        END IF;
    EXCEPTION
        WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range THEN
            RAISE EXCEPTION 'Invalid threshold values';
    END;
    RETURN public.mcp_thresholds_at(p_token_hash, p_rider, p_date);
END;
$$;

-- 7. Privileges: service role only ----------------------------------------------------------
REVOKE ALL ON FUNCTION public.mcp_morning_checks_list(TEXT, UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_morning_check_create(TEXT, DATE, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_morning_check_update(TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_thresholds_at(TEXT, UUID, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_thresholds_update(TEXT, UUID, DATE, INTEGER, JSONB, NUMERIC) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mcp_morning_checks_list(TEXT, UUID, DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_morning_check_create(TEXT, DATE, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_morning_check_update(TEXT, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_thresholds_at(TEXT, UUID, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_thresholds_update(TEXT, UUID, DATE, INTEGER, JSONB, NUMERIC) TO service_role;

NOTIFY pgrst, 'reload schema';
