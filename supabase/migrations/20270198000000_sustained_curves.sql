-- Sustained curves (the v1 model): for every value bucket (W, rpm, km/h, Nm, bpm) the LONGEST
-- CONTINUOUS time a ride stayed at or above it, next to the durational (best-average) curves.
--  * activities.sustained_curves: { "Power": { "300": 380, ... }, "Cadence": {...} } (seconds per
--    bucket threshold). NULL = not computed yet; the app computes it from time_series
--    (src/lib/sustainedCurves.js) and backfills older rides in small batches.
--  * When time_series is rewritten (e.g. Strava repair) the stored curve is reset to NULL so it is
--    recomputed from the new streams.
--  * get_athlete_sustained_baseline(): longest time per bucket across the rider's rides in a period,
--    with the activity it came from. Same periods and access rules as get_athlete_baseline_curves().
-- Idempotent; no secrets or manual steps.

ALTER TABLE public.activities
  ADD COLUMN IF NOT EXISTS sustained_curves JSONB;

CREATE OR REPLACE FUNCTION public.reset_sustained_curves()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.time_series IS DISTINCT FROM OLD.time_series
     AND NEW.sustained_curves IS NOT DISTINCT FROM OLD.sustained_curves THEN
    NEW.sustained_curves := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS activities_reset_sustained_curves ON public.activities;
CREATE TRIGGER activities_reset_sustained_curves
  BEFORE UPDATE OF time_series ON public.activities
  FOR EACH ROW
  EXECUTE FUNCTION public.reset_sustained_curves();

-- Lets the backfill find the rides it still has to compute without scanning every row.
CREATE INDEX IF NOT EXISTS idx_activities_sustained_pending
  ON public.activities (user_id)
  WHERE sustained_curves IS NULL;

CREATE OR REPLACE FUNCTION public.get_athlete_sustained_baseline(
  p_user_id UUID,
  p_period TEXT,
  p_start_date TIMESTAMPTZ DEFAULT NULL,
  p_end_date TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ := COALESCE(p_end_date, NOW());
  v_curves JSONB;
  v_pending INTEGER;
BEGIN
  IF p_period = 'all_time' THEN
    v_start := '-infinity'::TIMESTAMPTZ;
  ELSIF p_period = '30d' THEN
    v_start := v_end - INTERVAL '30 days';
  ELSIF p_period = '90d' THEN
    v_start := v_end - INTERVAL '90 days';
  ELSIF p_period = 'calendar_year' THEN
    v_start := date_trunc('year', v_end);
  ELSIF p_period = 'rolling_year' THEN
    v_start := v_end - INTERVAL '365 days';
  ELSIF p_period = 'custom' THEN
    IF p_start_date IS NULL OR p_end_date IS NULL THEN
      RAISE EXCEPTION 'custom baseline period requires both p_start_date and p_end_date';
    END IF;
    v_start := p_start_date;
    v_end := p_end_date;
  ELSE
    RAISE EXCEPTION 'Unknown baseline period: %', p_period;
  END IF;

  WITH scoped_activities AS (
    SELECT a.id, a.title, a.activity_date, a.sustained_curves
    FROM public.activities a
    WHERE a.user_id = p_user_id
      AND a.activity_type = 'ride'
      AND (a.user_id = auth.uid() OR public.is_coach_of(a.user_id))
      AND a.activity_date >= v_start
      AND a.activity_date <= v_end
      AND a.sustained_curves IS NOT NULL
      AND jsonb_typeof(a.sustained_curves) = 'object'
  ),
  points AS (
    SELECT
      m.key AS metric,
      b.key AS bucket,
      (b.value)::NUMERIC AS seconds,
      sa.id AS activity_id,
      sa.title AS activity_title,
      sa.activity_date
    FROM scoped_activities sa
    CROSS JOIN LATERAL jsonb_each(sa.sustained_curves) AS m(key, value)
    CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(m.value) = 'object' THEN m.value ELSE '{}'::JSONB END) AS b(key, value)
    WHERE b.value ~ '^[0-9]+(\.[0-9]+)?$'
  ),
  ranked AS (
    -- Longest time per metric/bucket; ties favour the earliest activity.
    SELECT DISTINCT ON (metric, bucket)
      metric, bucket, seconds, activity_id, activity_title, activity_date
    FROM points
    ORDER BY metric, bucket, seconds DESC, activity_date ASC
  ),
  metric_objects AS (
    SELECT
      metric,
      jsonb_object_agg(
        bucket,
        jsonb_build_object(
          'value', seconds,
          'activityId', activity_id,
          'activityTitle', activity_title,
          'activityDate', activity_date
        )
      ) AS buckets
    FROM ranked
    GROUP BY metric
  )
  SELECT COALESCE(jsonb_object_agg(metric, buckets), '{}'::JSONB)
  INTO v_curves
  FROM metric_objects;

  -- Rides in the period whose curve is still being backfilled (the chart says so).
  SELECT count(*) INTO v_pending
  FROM public.activities a
  WHERE a.user_id = p_user_id
    AND a.activity_type = 'ride'
    AND (a.user_id = auth.uid() OR public.is_coach_of(a.user_id))
    AND a.activity_date >= v_start
    AND a.activity_date <= v_end
    AND a.sustained_curves IS NULL;

  RETURN jsonb_build_object(
    'period', p_period,
    'start', v_start,
    'end', v_end,
    'pending', v_pending,
    'curves', v_curves
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_athlete_sustained_baseline(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_athlete_sustained_baseline(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;
