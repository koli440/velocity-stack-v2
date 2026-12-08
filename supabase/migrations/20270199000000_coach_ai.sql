-- AI assistant for coaches, step 1 (docs/mcp.md "Coaches"): feature flag `coach_ai`, the athlete's opt-out and the
-- connector wrappers that let a coach EVALUATE an athlete through their own Claude (activities, fitness, templates).
--
-- * Flag `coach_ai` (default OFF): same mechanism as macro_planner (settings row + allow-list, enforced in SQL).
--   Gates only the new coach evaluation tools; the planning tools that already accept athlete_id keep working.
-- * profiles.coach_ai_access (default TRUE): the athlete's own switch. When FALSE, every connector call by their coach
--   that names them (athlete_id) is refused, including the existing planning tools (mcp_resolve_rider).
-- * mcp_resolve_coach_ai_rider: mcp_resolve_rider + the flag for coach calls.
-- * mcp_coach_template_run_inputs / mcp_coach_save_template_run: the coach-safe template RPCs, acting as the token user.
-- All objects are additive and idempotent; mcp_resolve_rider and mcp_capabilities are replaced with supersets.

-- 1. Flag ----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.coach_ai_settings (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    global_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.coach_ai_settings (id, global_enabled) VALUES (TRUE, FALSE) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.coach_ai_allowlist (
    user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    added_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.coach_ai_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coach_ai_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.coach_ai_settings, public.coach_ai_allowlist FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.coach_ai_enabled(p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((SELECT global_enabled FROM public.coach_ai_settings WHERE id), FALSE)
        OR (p_user IS NOT NULL AND EXISTS (SELECT 1 FROM public.coach_ai_allowlist WHERE user_id = p_user))
$$;
REVOKE ALL ON FUNCTION public.coach_ai_enabled(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_coach_ai_status()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin only';
    END IF;
    RETURN jsonb_build_object(
        'global_enabled', COALESCE((SELECT global_enabled FROM public.coach_ai_settings WHERE id), FALSE),
        'allowlist', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('user_id', a.user_id, 'display_name', public.profile_display_name(p.nickname, p.first_name, p.last_name), 'added_at', a.added_at)
                             ORDER BY a.added_at)
            FROM public.coach_ai_allowlist a LEFT JOIN public.profiles p ON p.id = a.user_id), '[]'::jsonb)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_coach_ai_global(p_enabled BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin only';
    END IF;
    UPDATE public.coach_ai_settings SET global_enabled = COALESCE(p_enabled, FALSE), updated_at = NOW() WHERE id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_coach_ai_allow(p_user UUID, p_allowed BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin only';
    END IF;
    IF p_allowed THEN
        IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user) THEN
            RAISE EXCEPTION 'No such user';
        END IF;
        INSERT INTO public.coach_ai_allowlist (user_id, added_by) VALUES (p_user, auth.uid())
            ON CONFLICT (user_id) DO NOTHING;
    ELSE
        DELETE FROM public.coach_ai_allowlist WHERE user_id = p_user;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_coach_ai_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_coach_ai_global(BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_coach_ai_allow(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_coach_ai_status() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_coach_ai_global(BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_coach_ai_allow(UUID, BOOLEAN) TO authenticated;

-- 2. Athlete opt-out -------------------------------------------------------------------------
-- The athlete changes it like route_map_sharing (own profile row; there is no coach UPDATE policy on profiles and
-- coach_update_athlete_profile only accepts its four training keys, so a coach cannot flip it).
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS coach_ai_access BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Rider resolution ---------------------------------------------------------------------------
-- Superset of 20270190000000: also refuses a coach whose athlete turned AI access off.
CREATE OR REPLACE FUNCTION public.mcp_resolve_rider(p_token_hash TEXT, p_scope TEXT, p_rider UUID DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, p_scope);
BEGIN
    PERFORM public.mcp_act_as(v_user);
    IF p_rider IS NULL OR p_rider = v_user THEN
        RETURN v_user;
    END IF;
    IF NOT public.is_coach_of(p_rider) THEN
        RAISE EXCEPTION 'Rider not found';
    END IF;
    IF NOT COALESCE((SELECT coach_ai_access FROM public.profiles WHERE id = p_rider), TRUE) THEN
        RAISE EXCEPTION 'This athlete turned off AI access for their coach';
    END IF;
    RETURN p_rider;
END;
$$;

-- The rider for the coach evaluation tools: as mcp_resolve_rider, plus the coach_ai flag for a coach call.
CREATE OR REPLACE FUNCTION public.mcp_resolve_coach_ai_rider(p_token_hash TEXT, p_scope TEXT, p_rider UUID DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_rider(p_token_hash, p_scope, p_rider);
BEGIN
    IF v_rider <> auth.uid() AND NOT public.coach_ai_enabled(auth.uid()) THEN
        RAISE EXCEPTION 'AI coach tools are not enabled for your account';
    END IF;
    RETURN v_rider;
END;
$$;

-- Superset of 20270190000000: adds `coach_ai` and each athlete's `ai_access`.
CREATE OR REPLACE FUNCTION public.mcp_capabilities(p_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, NULL);
BEGIN
    PERFORM public.mcp_act_as(v_user);
    RETURN jsonb_build_object(
        'user_id', v_user,
        'macro_planner', public.macro_planner_enabled(v_user),
        -- an athlete sees the plan their coach published (no athlete-side flag)
        'has_macro_plan', public.my_macro_plan() IS NOT NULL,
        'coach_ai', public.coach_ai_enabled(v_user),
        'athletes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', c.rider_id,
                       'name', public.profile_display_name(p.nickname, p.first_name, p.last_name),
                       'ai_access', p.coach_ai_access)
                   ORDER BY c.rider_id)
              FROM public.coaching_relationships c
              JOIN public.profiles p ON p.id = c.rider_id
             WHERE c.coach_id = v_user AND c.status = 'active'
               AND NOT public.is_blocked_between(c.coach_id, c.rider_id)), '[]'::JSONB));
END;
$$;

-- 4. Coach template runs through the connector ----------------------------------------------------
-- Inputs of an athlete's activity (no GPS), via coach_template_run_inputs acting as the token user.
CREATE OR REPLACE FUNCTION public.mcp_coach_template_run_inputs(p_token_hash TEXT, p_activity UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_owner UUID;
BEGIN
    PERFORM public.mcp_act_as(public.mcp_token_user(p_token_hash, 'activities:read'));
    SELECT user_id INTO v_owner FROM public.activities WHERE id = p_activity;
    IF v_owner IS NULL OR v_owner = auth.uid() THEN
        RAISE EXCEPTION 'Activity not found';
    END IF;
    PERFORM public.mcp_resolve_coach_ai_rider(p_token_hash, 'activities:read', v_owner);
    RETURN public.coach_template_run_inputs(p_activity);
END;
$$;

CREATE OR REPLACE FUNCTION public.mcp_coach_save_template_run(
    p_token_hash TEXT, p_activity UUID, p_template UUID, p_efforts JSONB, p_summary JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_owner UUID;
BEGIN
    PERFORM public.mcp_act_as(public.mcp_token_user(p_token_hash, 'activities:read'));
    SELECT user_id INTO v_owner FROM public.activities WHERE id = p_activity;
    IF v_owner IS NULL OR v_owner = auth.uid() THEN
        RAISE EXCEPTION 'Activity not found';
    END IF;
    PERFORM public.mcp_resolve_coach_ai_rider(p_token_hash, 'activities:read', v_owner);
    RETURN public.coach_save_template_run(p_activity, p_template, p_efforts, p_summary);
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_resolve_rider(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_resolve_coach_ai_rider(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_capabilities(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_coach_template_run_inputs(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_coach_save_template_run(TEXT, UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_resolve_rider(TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_resolve_coach_ai_rider(TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_capabilities(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_coach_template_run_inputs(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_coach_save_template_run(TEXT, UUID, UUID, JSONB, JSONB) TO service_role;
