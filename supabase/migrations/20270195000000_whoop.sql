-- WHOOP -> morning checks (docs/integrations.md "WHOOP", docs/morning-check.md). Additive and idempotent.
--
-- * connections.provider accepts 'whoop' (OAuth tokens in the existing secret columns, service role only).
-- * morning_checks gets nullable device sleep columns (sleep_duration_min, sleep_efficiency_pct, bedtime,
--   wake_time) and source 'whoop'. A WHOOP row arrives before the rider rates the day, so resting HR and the three
--   scores become nullable, but only for source 'whoop': manual / strap rows still need all four (same rule as
--   before). The device columns are written by the server sync only (no client grant).
-- * WHOOP's own recovery score / colour is deliberately not stored anywhere: only raw values.
-- * pg_cron 'whoop-sync' (hourly): safety net next to the webhooks, POST {app_base_url}/api/sync/whoop/run with the
--   shared cron token. Silent no-op without app_base_url / token / active WHOOP connections.
-- WHOOP env vars (WHOOP_CLIENT_ID, WHOOP_CLIENT_SECRET) live in the hosting settings, never here.

-- 1. Provider -------------------------------------------------------------------------------
ALTER TABLE public.connections DROP CONSTRAINT IF EXISTS connections_provider_check;
ALTER TABLE public.connections ADD CONSTRAINT connections_provider_check
    CHECK (provider IN ('intervals', 'strava', 'wahoo', 'garmin', 'whoop'));

-- 2. Morning checks: device sleep columns, source 'whoop' -----------------------------------
ALTER TABLE public.morning_checks ADD COLUMN IF NOT EXISTS sleep_duration_min SMALLINT;
ALTER TABLE public.morning_checks ADD COLUMN IF NOT EXISTS sleep_efficiency_pct NUMERIC(4,1);
ALTER TABLE public.morning_checks ADD COLUMN IF NOT EXISTS bedtime TIMESTAMPTZ;
ALTER TABLE public.morning_checks ADD COLUMN IF NOT EXISTS wake_time TIMESTAMPTZ;

ALTER TABLE public.morning_checks DROP CONSTRAINT IF EXISTS morning_checks_sleep_duration_range;
ALTER TABLE public.morning_checks ADD CONSTRAINT morning_checks_sleep_duration_range
    CHECK (sleep_duration_min IS NULL OR sleep_duration_min BETWEEN 0 AND 1440);
ALTER TABLE public.morning_checks DROP CONSTRAINT IF EXISTS morning_checks_sleep_efficiency_range;
ALTER TABLE public.morning_checks ADD CONSTRAINT morning_checks_sleep_efficiency_range
    CHECK (sleep_efficiency_pct IS NULL OR sleep_efficiency_pct BETWEEN 0 AND 100);
ALTER TABLE public.morning_checks DROP CONSTRAINT IF EXISTS morning_checks_sleep_order;
ALTER TABLE public.morning_checks ADD CONSTRAINT morning_checks_sleep_order
    CHECK (bedtime IS NULL OR wake_time IS NULL OR bedtime <= wake_time);

ALTER TABLE public.morning_checks DROP CONSTRAINT IF EXISTS morning_checks_source;
ALTER TABLE public.morning_checks ADD CONSTRAINT morning_checks_source
    CHECK (source IN ('manual', 'ble', 'whoop'));

ALTER TABLE public.morning_checks ALTER COLUMN resting_hr_bpm DROP NOT NULL;
ALTER TABLE public.morning_checks ALTER COLUMN sleep_score DROP NOT NULL;
ALTER TABLE public.morning_checks ALTER COLUMN legs_score DROP NOT NULL;
ALTER TABLE public.morning_checks ALTER COLUMN mood_score DROP NOT NULL;

-- Manual / strap entries keep the original rule; a WHOOP row needs at least one value.
ALTER TABLE public.morning_checks DROP CONSTRAINT IF EXISTS morning_checks_required_values;
ALTER TABLE public.morning_checks ADD CONSTRAINT morning_checks_required_values
    CHECK (
        (source <> 'whoop' AND resting_hr_bpm IS NOT NULL AND sleep_score IS NOT NULL AND legs_score IS NOT NULL AND mood_score IS NOT NULL)
        OR (source = 'whoop' AND (resting_hr_bpm IS NOT NULL OR rmssd_ms IS NOT NULL OR sleep_duration_min IS NOT NULL
                                  OR sleep_efficiency_pct IS NOT NULL OR wake_time IS NOT NULL OR sleep_score IS NOT NULL))
    );

-- 3. Safety-net cron ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_trigger_whoop()
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
    v_url TEXT;
    v_token TEXT;
BEGIN
    SELECT value INTO v_url FROM public.sync_settings WHERE key = 'app_base_url';
    SELECT value INTO v_token FROM public.sync_settings WHERE key = 'cron_token';
    IF NULLIF(btrim(v_url), '') IS NULL OR v_token IS NULL THEN
        RETURN;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.connections
        WHERE provider = 'whoop' AND status = 'active' AND refresh_token IS NOT NULL
    ) THEN
        RETURN;
    END IF;

    PERFORM net.http_post(
        url := rtrim(v_url, '/') || '/api/sync/whoop/run',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-token', v_token),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
    );
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'sync_trigger_whoop failed: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_trigger_whoop() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'whoop-sync') THEN
        PERFORM cron.unschedule('whoop-sync');
    END IF;
    PERFORM cron.schedule('whoop-sync', '23 * * * *', 'SELECT public.sync_trigger_whoop()');
END;
$$;

NOTIFY pgrst, 'reload schema';
