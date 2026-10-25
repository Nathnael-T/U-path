  -- MANUAL, DESTRUCTIVE CUTOVER RUNBOOK. This is intentionally outside migrations
  -- and is never run automatically. Review target, counts, backup, and approval.
  -- Start a transaction, set the explicit approval flag, then execute this file
  -- interactively. Do not use against production without separately authorized
  -- change control. No TRUNCATE or broad table wipe is used.

  begin;
  do $$
  begin
    if current_setting('app.consultation_cleanup_approved', true) is distinct from 'yes' then
      raise exception 'Set LOCAL app.consultation_cleanup_approved = yes only after target and deletion scope are approved.';
    end if;
  end;
  $$;

  create temporary table consultation_cleanup_requests on commit drop as
    select id from public.consultation_requests;
  create temporary table consultation_cleanup_sessions on commit drop as
    select id from public.consultation_sessions
    where consultation_request_id in (select id from consultation_cleanup_requests);

  -- Capture before-counts for the change record.
  select 'requests' as object_name,count(*) as row_count from consultation_cleanup_requests
  union all select 'sessions',count(*) from consultation_cleanup_sessions
  union all select 'session_events',count(*) from public.consultation_session_events where session_id in (select id from consultation_cleanup_sessions)
  union all select 'cancellations',count(*) from public.consultation_cancellation_requests where session_id in (select id from consultation_cleanup_sessions)
  union all select 'schedule_conflicts',count(*) from public.consultation_schedule_conflicts where session_id in (select id from consultation_cleanup_sessions)
  union all select 'request_subjects',count(*) from public.consultation_request_subjects where request_id in (select id from consultation_cleanup_requests)
  union all select 'notifications',count(*) from public.in_app_notifications where request_id in (select id from consultation_cleanup_requests)
    or session_id in (select id from consultation_cleanup_sessions)
    or event_type in ('booking_submitted','consultant_decision','reschedule_proposed','student_response','booking_confirmed','appointment_completed','cancellation','schedule_conflict');

  -- These appointment-linked FKs use RESTRICT. Remove those children before
  -- session rows. Schedule-change requests/history are deliberately retained.
  delete from public.consultation_schedule_conflicts
  where session_id in (select id from consultation_cleanup_sessions);
  delete from public.consultation_cancellation_requests
  where session_id in (select id from consultation_cleanup_sessions);
  delete from public.consultation_session_events
  where session_id in (select id from consultation_cleanup_sessions);
  delete from public.consultation_request_subjects
  where request_id in (select id from consultation_cleanup_requests);
  delete from public.in_app_notifications
  where request_id in (select id from consultation_cleanup_requests)
    or session_id in (select id from consultation_cleanup_sessions)
    or event_type in ('booking_submitted','consultant_decision','reschedule_proposed','student_response','booking_confirmed','appointment_completed','cancellation','schedule_conflict');
  delete from public.consultation_sessions
  where consultation_request_id in (select id from consultation_cleanup_requests);
  delete from public.consultation_requests
  where id in (select id from consultation_cleanup_requests);

  -- Postcondition checks: every scoped object must be empty. Any failure should
  -- be followed by ROLLBACK; inspect counts before an operator explicitly COMMITs.
  select 'remaining_requests' as check_name,count(*) as row_count from public.consultation_requests
  union all select 'remaining_sessions',count(*) from public.consultation_sessions
  union all select 'remaining_session_events',count(*) from public.consultation_session_events
  union all select 'remaining_cancellations',count(*) from public.consultation_cancellation_requests
  union all select 'remaining_appointment_conflicts',count(*) from public.consultation_schedule_conflicts
  union all select 'remaining_request_subjects',count(*) from public.consultation_request_subjects
  union all select 'remaining_consultation_notifications',count(*) from public.in_app_notifications
    where event_type in ('booking_submitted','consultant_decision','reschedule_proposed','student_response','booking_confirmed','appointment_completed','cancellation','schedule_conflict');

  -- Confirm preserved data before COMMIT: consultant profiles, qualifications,
  -- approved working hours, schedule requests/history, applications, invitations,
  -- users/roles, and schedule-change/application/invitation notifications.
  -- This script intentionally ends inside the transaction; operator must choose
  -- COMMIT or ROLLBACK after reviewing captured output and backup/recovery status.
