-- Cheap lookups for the Strava repair step of every sync run (performance only, same results as before).
--
-- The repair used to ask PostgREST for `time_series->heartrate IS NULL` on every Strava ride of the rider, every
-- 15 minutes. That reads (detoasts) every stored ride's full second-by-second data: ~2 s per rider per run and
-- about three quarters of all database time, while finding nothing. A partial index holds only the rides that
-- still lack heart rate (normally none), so the lookup is an index probe. The key is a literal in the function
-- body so the planner can match the index predicate (a PostgREST filter passes it as a parameter and cannot).
--
-- The curve-gap lookup (newest 200 Strava rides without activity_curves rows) moves into one query too, instead
-- of downloading 200 curves snapshots plus an IN (...) lookup on every run.

CREATE INDEX IF NOT EXISTS idx_activities_strava_hr_gap
    ON public.activities (user_id, created_at DESC)
    WHERE external_source = 'strava' AND activity_type = 'ride' AND (time_series -> 'heartrate') IS NULL;

CREATE OR REPLACE FUNCTION public.strava_repair_heartrate_gaps(p_user_id UUID, p_limit INT DEFAULT 3)
RETURNS TABLE (id UUID, external_id TEXT, chainring INT, cog INT)
LANGUAGE sql STABLE SET search_path = public AS $$
    SELECT a.id, a.external_id::text, a.chainring::int, a.cog::int
      FROM public.activities a
     WHERE a.user_id = p_user_id
       AND a.external_source = 'strava'
       AND a.activity_type = 'ride'
       AND (a.time_series -> 'heartrate') IS NULL
     ORDER BY a.created_at DESC
     LIMIT GREATEST(p_limit, 0);
$$;

CREATE OR REPLACE FUNCTION public.strava_repair_curve_gaps(p_user_id UUID, p_scan INT DEFAULT 200)
RETURNS TABLE (id UUID, curves_data JSONB)
LANGUAGE sql STABLE SET search_path = public AS $$
    WITH recent AS (
        SELECT a.id, a.created_at
          FROM public.activities a
         WHERE a.user_id = p_user_id
           AND a.external_source = 'strava'
           AND a.activity_type = 'ride'
         ORDER BY a.created_at DESC
         LIMIT GREATEST(p_scan, 0)
    )
    SELECT r.id, a.curves_data
      FROM recent r
      JOIN public.activities a ON a.id = r.id
     WHERE NOT EXISTS (SELECT 1 FROM public.activity_curves c WHERE c.activity_id = r.id)
       AND jsonb_typeof(a.curves_data) = 'object'
       AND a.curves_data <> '{}'::jsonb
     ORDER BY r.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.strava_repair_heartrate_gaps(UUID, INT), public.strava_repair_curve_gaps(UUID, INT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.strava_repair_heartrate_gaps(UUID, INT), public.strava_repair_curve_gaps(UUID, INT)
    TO service_role;

-- pg_cron keeps a row per job run forever (~113k rows / 19 MB so far, mostly the every-minute push check).
-- Keep 7 days of history for debugging; purge daily.
CREATE OR REPLACE FUNCTION public.cron_history_purge()
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, cron AS $$
    DELETE FROM cron.job_run_details WHERE end_time < NOW() - INTERVAL '7 days';
$$;
REVOKE ALL ON FUNCTION public.cron_history_purge() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cron-history-purge') THEN
        PERFORM cron.unschedule('cron-history-purge');
    END IF;
    PERFORM cron.schedule('cron-history-purge', '50 3 * * *', 'SELECT public.cron_history_purge()');
END;
$$;
