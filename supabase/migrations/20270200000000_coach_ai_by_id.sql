-- AI assistant for coaches, step 2 (docs/mcp.md "Athlete opt-out"): the connector tools that act on a row by id
-- (update / move / skip / delete planned workout, planned gym exercises, update / delete race and note, gym session
-- sets) honour the athlete's profiles.coach_ai_access too. Their wrappers already allow only the owner or the active
-- coach; mcpData calls this guard first. Additive and idempotent.
--
-- mcp_assert_ai_access: raises "This athlete turned off AI access for their coach" when the row belongs to an athlete
-- the token user actively coaches and the athlete turned AI access off. Unknown ids, own rows and rows of riders the
-- user does not coach pass silently, so the wrapper that follows gives its usual "... not found".
CREATE OR REPLACE FUNCTION public.mcp_assert_ai_access(p_token_hash TEXT, p_scope TEXT, p_kind TEXT, p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, p_scope);
    v_rider UUID;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    v_rider := CASE p_kind
        WHEN 'planned' THEN (SELECT rider_id FROM public.planned_workouts WHERE id = p_id)
        WHEN 'race' THEN (SELECT rider_id FROM public.calendar_races WHERE id = p_id)
        WHEN 'note' THEN (SELECT rider_id FROM public.calendar_notes WHERE id = p_id)
        WHEN 'activity' THEN (SELECT user_id FROM public.activities WHERE id = p_id)
    END;
    IF p_kind NOT IN ('planned', 'race', 'note', 'activity') THEN
        RAISE EXCEPTION 'Invalid fields';
    END IF;
    IF v_rider IS NULL OR v_rider = v_user OR NOT public.is_coach_of(v_rider) THEN
        RETURN;
    END IF;
    IF NOT COALESCE((SELECT coach_ai_access FROM public.profiles WHERE id = v_rider), TRUE) THEN
        RAISE EXCEPTION 'This athlete turned off AI access for their coach';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_assert_ai_access(TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_assert_ai_access(TEXT, TEXT, TEXT, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
