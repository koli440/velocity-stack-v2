-- Rider card banners (Find riders hero cards and the rider detail page).
-- banner = '<style>-<variant>' (styles track, trace, oval, stripes; variants 0-5, see
-- src/lib/riderBanner.js); NULL = picked automatically from the rider's id (stable per rider).
-- A rider can choose one in Settings > Profile, or upload their own image:
-- banner_url = public URL of an object in the public `rider-banners` bucket, strictly under the
-- rider's own <user_id>/ prefix (same pattern as `avatars` / `coach-media`). banner_url wins.
-- All objects are additive and idempotent.

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS banner TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS banner_url TEXT;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_banner_valid;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_banner_valid
    CHECK (banner IS NULL OR banner ~ '^(track|trace|oval|stripes)-[0-5]$');
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_banner_url_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_banner_url_check CHECK (
    banner_url IS NULL
    OR banner_url ~ ('^https://[^/?#@]+/storage/v1/object/public/rider-banners/' || id::text || '/banner-[0-9]+\.(jpg|png|webp)$'));

-- Bucket ---------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rider-banners', 'rider-banners', TRUE, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
    SET public = TRUE,
        file_size_limit = 5242880,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "rider_banners_select_own" ON storage.objects;
CREATE POLICY "rider_banners_select_own" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'rider-banners' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "rider_banners_insert_own" ON storage.objects;
CREATE POLICY "rider_banners_insert_own" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'rider-banners' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "rider_banners_update_own" ON storage.objects;
CREATE POLICY "rider_banners_update_own" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'rider-banners' AND auth.uid()::text = (storage.foldername(name))[1])
    WITH CHECK (bucket_id = 'rider-banners' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "rider_banners_delete_own" ON storage.objects;
CREATE POLICY "rider_banners_delete_own" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'rider-banners' AND auth.uid()::text = (storage.foldername(name))[1]);

-- newest_riders: + banner columns (return type changes, so drop and recreate) ---------------
DROP FUNCTION IF EXISTS public.newest_riders(INTEGER);
CREATE FUNCTION public.newest_riders(p_limit INTEGER DEFAULT 6)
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
    follow_status TEXT,
    banner TEXT,
    banner_url TEXT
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
        public.follow_status(v_me, p.id),
        p.banner,
        p.banner_url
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

-- get_rider_profile: + banner columns ---------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_rider_profile(UUID);
CREATE FUNCTION public.get_rider_profile(p_id UUID)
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
    following_count INTEGER,
    follow_status TEXT,
    banner TEXT,
    banner_url TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_me UUID := auth.uid();
BEGIN
    IF v_me IS NULL OR public.is_blocked_between(v_me, p_id) THEN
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
        (SELECT count(*)::int FROM public.follows f WHERE f.follower_id = p.id),
        CASE WHEN p.id = v_me THEN 'self' ELSE public.follow_status(v_me, p.id) END,
        p.banner,
        p.banner_url
    FROM public.profiles p
    LEFT JOIN public.rider_stats rs ON rs.user_id = p.id
    LEFT JOIN public.tracks t ON t.id = p.home_track_id
    WHERE p.id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_rider_profile(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_rider_profile(UUID) TO authenticated;
