-- Indexes for foreign keys that point at public.activities (Supabase advisor "unindexed_foreign_keys").
-- Every activity delete (about 100 a day: Strava copies replaced by Intervals/Wahoo/Garmin rides, users
-- deleting rides) checks each referencing table; without an index that is a full scan per table.
-- Small tables, so the indexes are tiny. Idempotent.
CREATE INDEX IF NOT EXISTS idx_activity_comment_reads_activity ON public.activity_comment_reads (activity_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_activity ON public.chat_messages (activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coach_notes_activity ON public.coach_notes (activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cp_history_source_activity ON public.cp_history (source_activity_id) WHERE source_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ftp_history_source_activity ON public.ftp_history (source_activity_id) WHERE source_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lt_history_source_activity ON public.lactate_threshold_history (source_activity_id) WHERE source_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lab_test_runs_activity ON public.lab_test_runs (activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_activity ON public.notifications (activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_partner_uploads_activity ON public.partner_uploads (activity_id) WHERE activity_id IS NOT NULL;
