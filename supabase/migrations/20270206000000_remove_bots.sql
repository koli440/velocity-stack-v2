-- Remove the synthetic bot riders (20261017 bot_accounts, 20261018 bot_generator, 20261201 coaching_with_bots).
-- They were a testing aid and are no longer used. This permanently deletes:
--   * the pg_cron job `bots-daily` and the ride generator (bots_* functions, bot_seg type, bot_personas table)
--   * the follow-back trigger on follows and the SQL-only bots_coach_edit helper
--   * the 6 bot auth users; everything that belongs to them goes with them through ON DELETE CASCADE
--     (profiles, activities + activity_curves, personal_bests, ftp/weight history, rider_stats, follows,
--     notifications, coaching links, calendar notes, planned workouts, template executions, ...)
-- profiles.is_bot / bot_persona stay (always false from now on): many functions and views still read
-- is_bot, and dropping it would mean recreating all of them for no user-visible gain.
-- Idempotent: every step is a no-op on a second run.

-- 1. Stop the daily generator first, so it cannot recreate rides mid-migration.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron')
       AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'bots-daily') THEN
        PERFORM cron.unschedule('bots-daily');
    END IF;
END $$;

-- 2. Generator and helpers.
DROP TRIGGER IF EXISTS trg_bots_follow_back ON public.follows;
DROP FUNCTION IF EXISTS public.bots_follow_back();
DROP FUNCTION IF EXISTS public.bots_run_day();
DROP FUNCTION IF EXISTS public.bots_run_range(DATE, DATE);
DROP FUNCTION IF EXISTS public.bots_reset(INTEGER);
DROP FUNCTION IF EXISTS public.bots_coach_edit(UUID, UUID, INTEGER, NUMERIC, INTEGER, INTEGER, DATE, JSONB);
DROP FUNCTION IF EXISTS public.bots_generate_ride(public.bot_personas, DATE);
DROP FUNCTION IF EXISTS public.bots_curve(DOUBLE PRECISION[]);
DROP FUNCTION IF EXISTS public.bots_route_preview(DOUBLE PRECISION);
DROP FUNCTION IF EXISTS public.bots_track_xy(DOUBLE PRECISION, DOUBLE PRECISION);
DROP FUNCTION IF EXISTS public.bots_speed(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION);
DROP FUNCTION IF EXISTS public.bots_normal(DOUBLE PRECISION, DOUBLE PRECISION);
DROP FUNCTION IF EXISTS public.bots_seed(TEXT);
DROP TYPE IF EXISTS public.bot_seg;

-- 3. The bot accounts and all their data. Both conditions must hold, so a real account can never match.
-- Rides go first, while the profiles still exist: trg_rider_stats upserts rider_stats on every activity delete,
-- which fails with a rider_stats -> profiles FK error if the cascade removed the profile before the rides
-- (first deploy of this migration failed that way and rolled back; nothing was applied).
DELETE FROM public.activities a
WHERE a.user_id IN (
    SELECT u.id FROM auth.users u
    WHERE u.email LIKE 'bot-%@bots.velocity-stack.invalid'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id AND p.is_bot)
);

DELETE FROM auth.users u
WHERE u.email LIKE 'bot-%@bots.velocity-stack.invalid'
  AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id AND p.is_bot);

-- Any bot profile left without an auth user (none expected).
DELETE FROM public.profiles p
WHERE p.is_bot AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p.id);

DROP TABLE IF EXISTS public.bot_personas;
