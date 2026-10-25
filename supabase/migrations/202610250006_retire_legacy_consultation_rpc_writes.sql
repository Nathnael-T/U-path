-- The replacement student, consultant, and admin screens no longer call the
-- former admin scheduling or consultant feed RPCs. Retain their definitions
-- for dependency-safe history, but remove authenticated execution at cutover.
revoke execute on function public.admin_schedule_consultation_session(uuid,uuid,timestamptz,timestamptz,text,text,text) from authenticated;
revoke execute on function public.admin_reschedule_consultation_session(uuid,uuid,timestamptz,timestamptz,text,text,text) from authenticated;
revoke execute on function public.admin_update_consultation_session_status(uuid,public.consultation_session_status) from authenticated;
revoke execute on function public.consultant_list_assigned_requests() from authenticated;
