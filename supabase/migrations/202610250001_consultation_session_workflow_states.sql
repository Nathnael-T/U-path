-- Add states used by the consultant-led booking workflow. Kept in a separate
-- migration so PostgreSQL commits new enum labels before later objects use them.
alter type public.consultation_session_status add value if not exists 'awaiting_consultant';
alter type public.consultation_session_status add value if not exists 'awaiting_student';
alter type public.consultation_session_status add value if not exists 'declined';
