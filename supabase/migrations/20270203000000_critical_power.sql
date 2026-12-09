-- VelocityStack: Critical Power (CP) and W′ estimate (docs/critical-power.md).
--
-- 1. System template "CP test 3 + 12 min" (workout library / analysis templates).
--    Generated: node scripts/generate-system-templates-sql.mjs sys_test_cp_
-- 2. cp_history: CP / W′ over time next to FTP / LT1 / LT2.
--    * Automatic entries (source fit / test / ftp_fallback) are written by the server (service role) when the
--      estimate changes; clients cannot insert, change or delete them.
--    * Manual entries (source manual) are written by the rider or their active coach (same rules, "set by coach"
--      stamp and coach_edits audit as ftp_history). The newest manual entry wins over the automatic estimate
--      until it is deleted.
-- Idempotent.

INSERT INTO public.analysis_templates (slug, name, description, category, manifest, dsl_source, user_id, visibility)
SELECT v.slug, v.name, v.description, v.category, v.manifest, v.dsl_source, NULL, 'public'
FROM (VALUES
(
    $q$sys_test_cp_3_12$q$,
    $q$CP test 3 + 12 min$q$,
    $q$Critical Power test: 20 min warm-up, 3 min all-out, 30 min easy, 12 min all-out, cool-down. Gives CP and W′ (high confidence for 6 weeks).$q$,
    $q$road$q$,
    $q${"pattern":"custom_intervals","repeat_count":1,"steps":[{"role":"work","keyBy":"duration","targetDurationSec":180,"targetDistanceM":null,"durationTolerancePct":0,"bandType":"best","bestMetric":"power","powerMin":null,"powerMax":null},{"role":"recovery","keyBy":"duration","targetDurationSec":1800,"targetDistanceM":null,"durationTolerancePct":50,"bandType":"pct_ftp","bestMetric":null,"powerMin":null,"powerMax":60},{"role":"work","keyBy":"duration","targetDurationSec":720,"targetDistanceM":null,"durationTolerancePct":0,"bandType":"best","bestMetric":"power","powerMin":null,"powerMax":null}],"warmup_sec":1200,"cooldown_sec":600,"summary_metrics":[{"id":"avg_power"},{"id":"avg_hr"},{"id":"pacing"}]}$q$::jsonb,
    $q$1x
warmup 20min
cooldown 10min
work 3min ±0% @ best
recovery 30min ±50% @ <60%FTP
work 12min ±0% @ best
metrics avg_power, avg_hr, pacing$q$
)
) AS v(slug, name, description, category, manifest, dsl_source)
ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    category = EXCLUDED.category,
    manifest = EXCLUDED.manifest,
    dsl_source = EXCLUDED.dsl_source,
    user_id = NULL,
    visibility = 'public';

CREATE TABLE IF NOT EXISTS public.cp_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    effective_from DATE NOT NULL,
    source TEXT NOT NULL,
    cp_w INTEGER NOT NULL,
    w_prime_j INTEGER,
    confidence TEXT,
    r2 NUMERIC(6, 4),
    warnings TEXT[] NOT NULL DEFAULT '{}',
    points JSONB,
    source_activity_id UUID REFERENCES public.activities(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    changed_at TIMESTAMPTZ,
    set_by_coach BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT cp_history_source CHECK (source IN ('fit', 'test', 'manual', 'ftp_fallback')),
    CONSTRAINT cp_history_confidence CHECK (confidence IS NULL OR confidence IN ('high', 'medium', 'low', 'insufficient')),
    CONSTRAINT cp_history_cp_range CHECK (cp_w BETWEEN 1 AND 2500),
    CONSTRAINT cp_history_w_prime_range CHECK (w_prime_j IS NULL OR w_prime_j BETWEEN -200000 AND 200000),
    CONSTRAINT cp_history_manual_values CHECK (
        source <> 'manual' OR (cp_w BETWEEN 50 AND 2500 AND (w_prime_j IS NULL OR w_prime_j BETWEEN 1000 AND 100000))),
    CONSTRAINT cp_history_points_size CHECK (points IS NULL OR pg_column_size(points) <= 8000)
);

-- One manual and one automatic entry per rider and day.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cp_history_manual_day
    ON public.cp_history (user_id, effective_from) WHERE source = 'manual';
CREATE UNIQUE INDEX IF NOT EXISTS uq_cp_history_auto_day
    ON public.cp_history (user_id, effective_from) WHERE source <> 'manual';
CREATE INDEX IF NOT EXISTS idx_cp_history_user_date
    ON public.cp_history (user_id, effective_from DESC);

ALTER TABLE public.cp_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cp_history_select_own" ON public.cp_history;
CREATE POLICY "cp_history_select_own" ON public.cp_history
    FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "cp_history_select_coach" ON public.cp_history;
CREATE POLICY "cp_history_select_coach" ON public.cp_history
    FOR SELECT TO authenticated USING (public.is_coach_of(user_id));

-- Writes: manual entries only, by the rider or their active coach.
DROP POLICY IF EXISTS "cp_history_insert_manual" ON public.cp_history;
CREATE POLICY "cp_history_insert_manual" ON public.cp_history
    FOR INSERT TO authenticated
    WITH CHECK (source = 'manual' AND (user_id = auth.uid() OR public.is_coach_of(user_id)));
DROP POLICY IF EXISTS "cp_history_update_manual" ON public.cp_history;
CREATE POLICY "cp_history_update_manual" ON public.cp_history
    FOR UPDATE TO authenticated
    USING (source = 'manual' AND (user_id = auth.uid() OR public.is_coach_of(user_id)))
    WITH CHECK (source = 'manual' AND (user_id = auth.uid() OR public.is_coach_of(user_id)));
DROP POLICY IF EXISTS "cp_history_delete_manual" ON public.cp_history;
CREATE POLICY "cp_history_delete_manual" ON public.cp_history
    FOR DELETE TO authenticated
    USING (source = 'manual' AND (user_id = auth.uid() OR public.is_coach_of(user_id)));

REVOKE ALL ON public.cp_history FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cp_history TO authenticated;

-- Clients only ever write the value columns of a manual entry; the fit details stay server-owned.
CREATE OR REPLACE FUNCTION public.cp_history_manual_guard()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NOT NULL THEN
        NEW.confidence := NULL;
        NEW.r2 := NULL;
        NEW.warnings := '{}';
        NEW.points := NULL;
        NEW.source_activity_id := NULL;
        IF TG_OP = 'INSERT' THEN
            NEW.created_at := NOW();
        ELSE
            NEW.created_at := OLD.created_at;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cp_history_manual_guard ON public.cp_history;
CREATE TRIGGER trg_cp_history_manual_guard BEFORE INSERT OR UPDATE ON public.cp_history
    FOR EACH ROW EXECUTE FUNCTION public.cp_history_manual_guard();

-- Same "set by coach" stamp and coach_edits audit as the other physiology history tables.
DROP TRIGGER IF EXISTS trg_cp_history_stamp ON public.cp_history;
CREATE TRIGGER trg_cp_history_stamp BEFORE INSERT OR UPDATE ON public.cp_history
    FOR EACH ROW EXECUTE FUNCTION public.stamp_history_row();
DROP TRIGGER IF EXISTS trg_cp_history_audit ON public.cp_history;
CREATE TRIGGER trg_cp_history_audit AFTER INSERT OR UPDATE OR DELETE ON public.cp_history
    FOR EACH ROW EXECUTE FUNCTION public.audit_history_row();
