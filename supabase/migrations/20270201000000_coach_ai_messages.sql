-- AI assistant for coaches, step 4 (docs/mcp.md "Messages and the via Claude label"):
-- * Everything the connector writes is marked "via Claude": mcp_act_as also sets the transaction-local setting
--   app.via = 'claude', and triggers copy it into coach_edits.via and chat_messages.via on INSERT (client values are
--   overwritten; an UPDATE keeps the stored value). The app shows "via Claude" next to those rows.
-- * Coach messages through Claude need the coach's confirmation: mcp_message_draft stores a draft (24 h), and only
--   mcp_message_send(draft id) sends it, through the app's send_chat_message acting as the coach. Both need the
--   coach_ai flag, an active relationship and the athlete's AI access (mcp_resolve_coach_ai_rider).
-- All objects are additive and idempotent; mcp_act_as and chat_messages_list are replaced with supersets.

-- 1. "via Claude" marker -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mcp_act_as(p_user UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF p_user IS NULL THEN
        RAISE EXCEPTION 'invalid_token';
    END IF;
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::TEXT, true);
    PERFORM set_config('app.via', 'claude', true);
END;
$$;
REVOKE ALL ON FUNCTION public.mcp_act_as(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_act_as(UUID) TO service_role;

ALTER TABLE public.coach_edits ADD COLUMN IF NOT EXISTS via TEXT;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS via TEXT;

CREATE OR REPLACE FUNCTION public.stamp_via()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.via := NULLIF(current_setting('app.via', true), '');
    ELSE
        NEW.via := OLD.via;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stamp_via() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS coach_edits_stamp_via ON public.coach_edits;
CREATE TRIGGER coach_edits_stamp_via BEFORE INSERT OR UPDATE ON public.coach_edits
    FOR EACH ROW EXECUTE FUNCTION public.stamp_via();
DROP TRIGGER IF EXISTS chat_messages_stamp_via ON public.chat_messages;
CREATE TRIGGER chat_messages_stamp_via BEFORE INSERT OR UPDATE ON public.chat_messages
    FOR EACH ROW EXECUTE FUNCTION public.stamp_via();

-- Superset of 20270161000000: adds `via` per message.
CREATE OR REPLACE FUNCTION public.chat_messages_list(p_thread UUID, p_before TIMESTAMPTZ DEFAULT NULL, p_limit INTEGER DEFAULT 50)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_access TEXT := public.chat_thread_access(p_thread);
    v_rider UUID;
BEGIN
    IF v_access IS NULL THEN RETURN NULL; END IF;
    SELECT rider_id INTO v_rider FROM public.coaching_relationships WHERE id = p_thread;
    RETURN jsonb_build_object('can_send', v_access = 'rw', 'rider_id', v_rider, 'messages', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', m.id, 'sender_id', m.sender_id, 'created_at', m.created_at, 'edited_at', m.edited_at,
            'deleted', m.deleted_at IS NOT NULL,
            'via', m.via,
            'body', CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END,
            'activity', CASE WHEN m.deleted_at IS NULL THEN (SELECT jsonb_build_object('id', a.id, 'title', a.title, 'date', a.activity_date)
                                                              FROM public.activities a WHERE a.id = m.activity_id AND a.user_id = v_rider) END,
            'workout', CASE WHEN m.deleted_at IS NULL THEN (SELECT jsonb_build_object('id', w.id, 'title', w.title, 'date', w.workout_date)
                                                             FROM public.planned_workouts w WHERE w.id = m.planned_workout_id AND w.rider_id = v_rider) END)
            ORDER BY m.created_at DESC)
        FROM (SELECT * FROM public.chat_messages
              WHERE thread_id = p_thread AND (p_before IS NULL OR created_at < p_before)
              ORDER BY created_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)) m), '[]'::JSONB));
END $$;

-- 2. Message drafts ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mcp_message_drafts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    coach_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    rider_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    thread_id UUID NOT NULL,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
    sent_at TIMESTAMPTZ,
    message_id UUID
);
CREATE INDEX IF NOT EXISTS idx_mcp_message_drafts_coach ON public.mcp_message_drafts (coach_id, created_at DESC);
ALTER TABLE public.mcp_message_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_message_drafts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mcp_message_draft(p_token_hash TEXT, p_rider UUID, p_body TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_rider UUID := public.mcp_resolve_coach_ai_rider(p_token_hash, 'plans:write', p_rider);
    v_user UUID := auth.uid();
    v_body TEXT := btrim(COALESCE(p_body, ''));
    v_thread UUID;
    v_id UUID;
    v_expires TIMESTAMPTZ;
BEGIN
    IF p_rider IS NULL OR v_rider = v_user THEN
        RAISE EXCEPTION 'Pick one of your athletes (athlete_id)';
    END IF;
    IF v_body = '' OR char_length(v_body) > 4000 THEN
        RAISE EXCEPTION 'Message must be 1 to 4000 characters';
    END IF;
    SELECT id INTO v_thread FROM public.coaching_relationships
     WHERE coach_id = v_user AND rider_id = v_rider AND status = 'active'
     ORDER BY created_at DESC LIMIT 1;
    IF v_thread IS NULL THEN
        RAISE EXCEPTION 'Rider not found';
    END IF;
    DELETE FROM public.mcp_message_drafts WHERE coach_id = v_user AND (expires_at < NOW() OR sent_at < NOW() - INTERVAL '30 days');
    IF (SELECT count(*) FROM public.mcp_message_drafts WHERE coach_id = v_user AND sent_at IS NULL) >= 50 THEN
        RAISE EXCEPTION 'Too many unsent drafts, try again later';
    END IF;
    INSERT INTO public.mcp_message_drafts (coach_id, rider_id, thread_id, body)
        VALUES (v_user, v_rider, v_thread, v_body) RETURNING id, expires_at INTO v_id, v_expires;
    RETURN jsonb_build_object(
        'draft_id', v_id, 'athlete_id', v_rider,
        'athlete_name', (SELECT public.profile_display_name(nickname, first_name, last_name) FROM public.profiles WHERE id = v_rider),
        'body', v_body, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION public.mcp_message_send(p_token_hash TEXT, p_draft UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_user UUID := public.mcp_token_user(p_token_hash, 'plans:write');
    d public.mcp_message_drafts;
    v_msg UUID;
BEGIN
    PERFORM public.mcp_act_as(v_user);
    SELECT * INTO d FROM public.mcp_message_drafts WHERE id = p_draft AND coach_id = v_user FOR UPDATE;
    IF NOT FOUND OR d.expires_at < NOW() THEN
        RAISE EXCEPTION 'Draft not found or expired';
    END IF;
    IF d.sent_at IS NOT NULL THEN
        RAISE EXCEPTION 'Draft was already sent';
    END IF;
    PERFORM public.mcp_resolve_coach_ai_rider(p_token_hash, 'plans:write', d.rider_id);
    v_msg := public.send_chat_message(d.thread_id, d.body);
    UPDATE public.mcp_message_drafts SET sent_at = NOW(), message_id = v_msg WHERE id = d.id;
    RETURN jsonb_build_object('message_id', v_msg, 'athlete_id', d.rider_id, 'sent_at', NOW());
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_message_draft(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mcp_message_send(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_message_draft(TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_message_send(TEXT, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
