-- RLS performance (Supabase advisor "auth_rls_initplan", 127 policies). No change to who can see or write what.
--
-- A policy that calls auth.uid() / auth.jwt() / auth.role() directly evaluates it once PER ROW. Wrapped as
-- (SELECT auth.uid()) Postgres evaluates it once per query (an InitPlan) and reuses the value. Same result,
-- much cheaper on list queries (feed, calendar, activities, notifications).
--
-- Rewrites every public policy in place from its current definition, so it also covers policies whose
-- migrations are long applied. Idempotent: already-wrapped calls (deparsed as "SELECT auth.uid() AS uid")
-- are left alone, so a second run changes nothing.
DO $$
DECLARE
    p RECORD;
    v_pattern CONSTANT TEXT := '(?<!SELECT )auth\.(uid|jwt|role)\(\)';
    v_sql TEXT;
BEGIN
    FOR p IN
        SELECT schemaname, tablename, policyname, qual, with_check
          FROM pg_policies
         WHERE schemaname = 'public'
           AND (coalesce(qual, '') ~ v_pattern OR coalesce(with_check, '') ~ v_pattern)
    LOOP
        v_sql := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
        IF p.qual IS NOT NULL THEN
            v_sql := v_sql || ' USING (' || regexp_replace(p.qual, v_pattern, '(SELECT auth.\1())', 'g') || ')';
        END IF;
        IF p.with_check IS NOT NULL THEN
            v_sql := v_sql || ' WITH CHECK (' || regexp_replace(p.with_check, v_pattern, '(SELECT auth.\1())', 'g') || ')';
        END IF;
        EXECUTE v_sql;
    END LOOP;
END;
$$;
