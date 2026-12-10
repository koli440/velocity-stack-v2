-- Find riders page: the newest riders on the platform, shown as hero cards (3x2 grid)
-- instead of the full rider list. Same visibility rules as search_riders (signed-in
-- viewer, not self, no blocked pairs); bots are left out (they have their own filter).

CREATE OR REPLACE FUNCTION public.newest_riders(p_limit INTEGER DEFAULT 6)
RETURNS TABLE (
    id UUID,
    display_name TEXT,
    nickname TEXT,
    first_name TEXT,
    last_name TEXT,
    avatar_url TEXT,
    is_bot BOOLEAN,
    require_follow_approval BOOLEAN,
    home_track_name TEXT,
    last_activity_date DATE,
    ride_count INTEGER,
    follower_count INTEGER,
    joined_at TIMESTAMPTZ,
    follow_status TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_me UUID := auth.uid();
BEGIN
    IF v_me IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        public.profile_display_name(p.nickname, p.first_name, p.last_name),
        p.nickname,
        p.first_name,
        p.last_name,
        p.avatar_url,
        p.is_bot,
        p.require_follow_approval,
        t.name,
        rs.last_public_activity_date,
        COALESCE(rs.public_ride_count, 0),
        (SELECT count(*)::int FROM public.follows f WHERE f.followee_id = p.id),
        p.created_at,
        public.follow_status(v_me, p.id)
    FROM public.profiles p
    LEFT JOIN public.rider_stats rs ON rs.user_id = p.id
    LEFT JOIN public.tracks t ON t.id = p.home_track_id
    WHERE p.id <> v_me
      AND NOT COALESCE(p.is_bot, FALSE)
      AND p.created_at IS NOT NULL
      AND NOT public.is_blocked_between(v_me, p.id)
    ORDER BY p.created_at DESC, p.id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 6), 1), 24);
END;
$$;

REVOKE ALL ON FUNCTION public.newest_riders(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.newest_riders(INTEGER) TO authenticated;
