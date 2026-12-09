-- AI assistant for coaches, step 5 (docs/mcp.md "Private coach notes"): the coach's private notes about an athlete
-- (coach_notes, 20270151000000) through the connector, so the coach's Claude knows the athlete's context and goals.
--
-- * mcp_coach_notes_list / mcp_coach_note_save resolve the athlete with mcp_resolve_coach_ai_rider (token, scope,
--   coach_ai flag, ACTIVE relationship, the athlete's AI-access opt-out) and then call the app's own RPCs acting as the
--   coach (coach_notes_list / coach_note_save), so the coach_module flag, limits and validation are exactly the app's.
-- * Claude never shares a note with the athlete: new notes are always private, and notes the coach shared with the
--   athlete are read-only here (editing them would change the athlete's copy). The athlete never reaches these
--   wrappers (service_role only, and the athlete_id must be a coached athlete, never the token user).
-- * coach_notes.via: "via Claude" stamp, set by the stamp_via trigger from app.via (20270201000000), shown in the app.
-- * mcp_capabilities gains `coach_notes` (= coach_module_enabled) so the tools are listed only where notes exist.
-- Additive and idempotent; coach_notes_list is replaced with a superset (adds `via`).

-- 1. "via Claude" on coach notes -------------------------------------------------------------
ALTER TABLE public.coach_notes ADD COLUMN IF NOT EXISTS via TEXT;
DROP TRIGGER IF EXISTS coach_notes_stamp_via ON public.coach_notes;
CREATE TRIGGER coach_notes_stamp_via BEFORE INSERT OR UPDATE ON public.coach_notes
    FOR EACH ROW EXECUTE FUNCTION public.stamp_via();

-- Superset of 20270151000000: adds `via` (the return type changes, so drop and recreate with the same grants).
DROP FUNCTION IF EXISTS public.coach_notes_list(UUID);
CREATE FUNCTION public.coach_notes_list(p_rider UUID)
RETURNS TABLE (
    id UUID, rider_id UUID, note_date DATE, title TEXT, body TEXT, tags TEXT[], pinned BOOLEAN,
    shared_with_rider BOOLEAN, activity_id UUID, planned_workout_id UUID,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ, read_only BOOLEAN, via TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
    PERFORM public.coach_module_require();
    IF NOT public.coach_notes_window(auth.uid(), p_rider) THEN
        RETURN;
    END IF;
    RETURN QUERY
        SELECT n.id, n.rider_id, n.note_date, n.title, n.body, n.tags, n.pinned, n.shared_with_rider,
               n.activity_id, n.planned_workout_id, n.created_at, n.updated_at,
               NOT public.is_coach_of(n.rider_id), n.via
        FROM public.coach_notes n
        WHERE n.coach_id = auth.uid() AND n.rider_id = p_rider
        ORDER BY n.pinned DESC, n.note_date DESC, n.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.coach_notes_list(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coach_notes_list(UUID) TO authenticated;

-- 2. Connector wrappers ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_coach_note_json(p_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT jsonb_build_object(
        'id', n.id, 'rider_id', n.rider_id, 'note_date', n.note_date, 'title', n.title, 'body', n.body,
        'tags', to_jsonb(n.tags), 'pinned', n.pinned, 'shared_with_rider', n.shared_with_rider, 'via', n.via,
        'created_at', n.created_at, 'updated_at', n.updated_at)
    FROM public.coach_notes n WHERE n.id = p_id AND n.coach_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION public.mcp_coach_note_json(UUID) FROM PUBLIC, anon, authenticated;

-- The token user's (coach's) notes about one athlete they actively coach.
CREATE OR REPLACE FUNCTION public.mcp_coach_notes_list(p_token_hash TEXT, p_rider UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_coach_ai_rider(p_token_hash, 'plans:read', p_rider);
BEGIN
    IF p_rider IS NULL OR v_rider = auth.uid() THEN
        RAISE EXCEPTION 'Pick one of your athletes (athlete_id)';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                   'id', l.id, 'rider_id', l.rider_id, 'note_date', l.note_date, 'title', l.title, 'body', l.body,
                   'tags', to_jsonb(l.tags), 'pinned', l.pinned, 'shared_with_rider', l.shared_with_rider, 'via', l.via,
                   'created_at', l.created_at, 'updated_at', l.updated_at))
          FROM public.coach_notes_list(v_rider) l), '[]'::JSONB);
END;
$$;

-- Create (p_id NULL, p_rider required) or update (p_id) a PRIVATE coach note. p_fields: {note_date?, title?, body?,
-- tags?, pinned?}; on update, fields left out keep their value. Sharing, activity and workout links never change here.
CREATE OR REPLACE FUNCTION public.mcp_coach_note_save(p_token_hash TEXT, p_rider UUID, p_id UUID, p_fields JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
    v_rider UUID;
    v_old public.coach_notes;
    f JSONB := COALESCE(p_fields, '{}'::JSONB);
    v_id UUID;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    IF jsonb_typeof(f) <> 'object' OR EXISTS (
        SELECT 1 FROM jsonb_object_keys(f) k WHERE k NOT IN ('note_date', 'title', 'body', 'tags', 'pinned')) THEN
        RAISE EXCEPTION 'Invalid coach note values';
    END IF;
    IF p_id IS NULL THEN
        v_rider := public.mcp_resolve_coach_ai_rider(p_token_hash, 'plans:write', p_rider);
        IF p_rider IS NULL OR v_rider = v_user THEN
            RAISE EXCEPTION 'Pick one of your athletes (athlete_id)';
        END IF;
        v_id := public.coach_note_save(jsonb_build_object(
            'rider_id', v_rider,
            'note_date', f->>'note_date',
            'title', COALESCE(f->>'title', ''),
            'body', COALESCE(f->>'body', ''),
            'tags', COALESCE(f->'tags', '[]'::JSONB),
            'pinned', COALESCE((f->>'pinned')::BOOLEAN, FALSE),
            'shared_with_rider', FALSE));
    ELSE
        SELECT * INTO v_old FROM public.coach_notes WHERE id = p_id AND coach_id = v_user;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Coach note not found';
        END IF;
        PERFORM public.mcp_resolve_coach_ai_rider(p_token_hash, 'plans:write', v_old.rider_id);
        IF v_old.shared_with_rider THEN
            RAISE EXCEPTION 'Notes shared with the athlete can only be edited in the app';
        END IF;
        v_id := public.coach_note_save(jsonb_build_object(
            'id', v_old.id,
            'note_date', COALESCE(f->>'note_date', v_old.note_date::TEXT),
            'title', COALESCE(f->>'title', v_old.title),
            'body', COALESCE(f->>'body', v_old.body),
            'tags', COALESCE(f->'tags', to_jsonb(v_old.tags)),
            'pinned', COALESCE((f->>'pinned')::BOOLEAN, v_old.pinned),
            'shared_with_rider', FALSE,
            'activity_id', v_old.activity_id,
            'planned_workout_id', v_old.planned_workout_id));
    END IF;
    RETURN public.mcp_coach_note_json(v_id);
END;
$$;

-- 3. Capabilities: superset of 20270199000000, adds `coach_notes` ---------------------------------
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
        'coach_notes', public.coach_module_enabled(v_user),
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

REVOKE ALL ON FUNCTION public.mcp_coach_notes_list(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_coach_note_save(TEXT, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_capabilities(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_coach_notes_list(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_coach_note_save(TEXT, UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_capabilities(TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
