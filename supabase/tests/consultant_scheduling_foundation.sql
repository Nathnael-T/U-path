-- Database contract regression checks. Run after migrations with `supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

select ok(public.consultation_schedule_is_valid('[]'::jsonb), 'empty schedule is valid');
select ok(not public.consultation_schedule_is_valid(null), 'null schedule is rejected');
select ok(not public.consultation_schedule_is_valid('[{"iso_weekday":1,"starts_local":"09:00","ends_local":"11:00","time_zone":"Africa/Addis_Ababa"},{"iso_weekday":1,"starts_local":"10:00","ends_local":"12:00","time_zone":"Africa/Addis_Ababa"}]'::jsonb), 'overlapping schedule periods are rejected');
select ok(not public.consultation_schedule_is_valid('[{"iso_weekday":1,"starts_local":"09:00","ends_local":"11:00","time_zone":"Not/A_Real_Zone"}]'::jsonb), 'unknown time zone is rejected');
select ok(not public.consultation_slot_is_valid(gen_random_uuid(), now()+interval '2 days', now()+interval '2 days 30 minutes', array['essays']), 'unprofiled consultant cannot offer a slot');
select ok(exists(select 1 from pg_trigger where tgname='consultation_sessions_enforce_spacing' and not tgisinternal), 'session writes enforce overlap and buffer rules');

select ok((select relrowsecurity from pg_class where oid='public.consultant_profiles'::regclass), 'consultant profiles use RLS');
select ok((select relrowsecurity from pg_class where oid='public.consultant_schedule_change_requests'::regclass), 'schedule changes use RLS');
select ok((select relrowsecurity from pg_class where oid='public.in_app_notifications'::regclass), 'notifications use RLS');
select ok(has_table_privilege('authenticated','public.in_app_notifications','SELECT'), 'authenticated users may query notification rows subject to RLS');
select ok(not has_table_privilege('authenticated','public.in_app_notifications','INSERT'), 'authenticated users cannot forge notifications');
select ok(has_column_privilege('authenticated','public.in_app_notifications','read_at','UPDATE'), 'authenticated users may update the read timestamp');
select ok(not has_function_privilege('anon','public.admin_decide_consultant_schedule_change(uuid,boolean,text)','EXECUTE'), 'anonymous users cannot decide schedule changes');
select ok(has_function_privilege('authenticated','public.admin_decide_consultant_schedule_change(uuid,boolean,text)','EXECUTE'), 'schedule decisions are callable through authenticated role and guarded in the RPC');
select is((select minimum_notice from public.consultation_booking_settings where singleton), interval '12 hours', 'minimum notice defaults to twelve hours');
select ok(exists(select 1 from pg_policies where schemaname='public' and tablename='in_app_notifications'
  and policyname='Users can read their own notifications' and qual ilike '%recipient_user_id%auth.uid%'), 'notification reads are scoped to the recipient');

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select throws_ok($$select public.admin_decide_consultant_schedule_change('00000000-0000-4000-8000-000000000002',true,null)$$,
  'P0001','Administrator access is required.','non-admin schedule decisions are rejected');
select throws_ok($$select public.consultant_decide_booking('00000000-0000-4000-8000-000000000003','accept',null,null,null)$$,
  'P0001','Active consultant access is required.','unassigned non-consultants cannot decide bookings');
reset role;

select ok(not has_column_privilege('authenticated','public.consultation_requests','workflow_status','INSERT'), 'students cannot forge workflow status on direct request inserts');
select ok(not has_column_privilege('authenticated','public.consultation_requests','user_id','INSERT'), 'students cannot choose another request owner');
select ok(has_column_privilege('authenticated','public.consultation_requests','account_name','INSERT'), 'student application form fields remain insertable');
select ok(not (select attnotnull from pg_attribute where attrelid='public.consultation_sessions'::regclass and attname='assigned_at'), 'unknown historical assignment timestamps remain nullable');
select ok(has_function_privilege('authenticated','public.find_eligible_consultants_for_slot(text[],timestamp with time zone,timestamp with time zone)','EXECUTE'), 'students can query only eligible consultants for an exact slot');
select ok(has_function_privilege('authenticated','public.submit_consultation_booking_with_duration(text,text,text,text,text,text,text,text,text,uuid,text[],timestamp with time zone,integer,text)','EXECUTE'), 'students can use the duration-validating booking RPC');
select ok(not has_function_privilege('authenticated','public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamp with time zone,timestamp with time zone,text)','EXECUTE'), 'students cannot bypass supported durations through the legacy booking RPC');
select ok(position('public.submit_consultation_booking(' in pg_get_functiondef('public.submit_consultation_booking_with_duration(text,text,text,text,text,text,text,text,text,uuid,text[],timestamp with time zone,integer,text)'::regprocedure))>0
  and position('pg_advisory_xact_lock' in pg_get_functiondef('public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamp with time zone,timestamp with time zone,text)'::regprocedure))>0,
  'duration-aware booking delegates to the existing serialized booking operation');
select ok(position('student_name text, student_email text' in pg_get_function_result('public.consultant_list_assigned_requests()'::regprocedure))>0, 'assigned request RPC preserves its established result column names');
select ok(has_function_privilege('authenticated','public.consultant_resolve_schedule_conflict(uuid,timestamp with time zone,timestamp with time zone,text)','EXECUTE'), 'consultants have a controlled schedule conflict resolution RPC');
select ok(not has_function_privilege('anon','public.find_eligible_consultants_for_slot(text[],timestamp with time zone,timestamp with time zone)','EXECUTE'), 'anonymous users cannot query consultant availability');
select ok(position('p_approve is null' in pg_get_functiondef('public.admin_decide_consultant_schedule_change(uuid,boolean,text)'::regprocedure))>0, 'schedule decision RPC rejects null decisions');
select ok(position('app_role' in pg_get_functiondef('public.consultant_decide_booking(uuid,text,timestamp with time zone,timestamp with time zone,text)'::regprocedure))>0, 'booking decisions check current consultant role');
select ok(position('p.active' in pg_get_functiondef('public.consultation_slot_is_valid(uuid,timestamp with time zone,timestamp with time zone,text[],uuid)'::regprocedure))>0, 'slot validator requires active consultant profile');
select ok(position('minimum_notice' in pg_get_functiondef('public.consultation_slot_is_valid(uuid,timestamp with time zone,timestamp with time zone,text[],uuid)'::regprocedure))>0, 'slot validator enforces minimum notice');
select ok(position('booking_window_days' in pg_get_functiondef('public.consultation_slot_is_valid(uuid,timestamp with time zone,timestamp with time zone,text[],uuid)'::regprocedure))>0, 'slot validator enforces booking window');
select ok(position('break_minutes' in pg_get_functiondef('public.consultation_slot_is_valid(uuid,timestamp with time zone,timestamp with time zone,text[],uuid)'::regprocedure))>0, 'slot validator enforces required break');
select ok(position('consultant_subjects' in pg_get_functiondef('public.consultation_slot_is_valid(uuid,timestamp with time zone,timestamp with time zone,text[],uuid)'::regprocedure))>0, 'slot validator checks assigned subject qualification');
select ok(position('s.starts_at>now()' in pg_get_functiondef('public.admin_decide_consultant_schedule_change(uuid,boolean,text)'::regprocedure))>0, 'schedule conflicts include future appointments only');
select ok(exists(select 1 from pg_trigger where tgname='consultation_sessions_notify_admin_change' and not tgisinternal), 'retained admin session operations notify participants transactionally');
select ok(exists(select 1 from pg_trigger where tgname='consultation_session_sync_request' and not tgisinternal), 'session status changes recalculate request workflow');
select ok(exists(select 1 from pg_trigger where tgname='consultation_conflict_sync_request' and not tgisinternal), 'conflict resolution recalculates request workflow');
select ok(position('needs_replacement' in pg_get_functiondef('public.refresh_consultation_request_state(uuid)'::regprocedure))>0, 'unresolved future conflicts take precedence in request state');
select ok(
  position('not exists (select 1 from public.consultation_sessions s' in pg_get_functiondef('public.enforce_consultation_status_transition()'::regprocedure))>0
  and position('status = ''completed''' in pg_get_functiondef('public.enforce_consultation_status_transition()'::regprocedure))>0
  and position('or exists (select 1 from public.consultation_sessions s' in pg_get_functiondef('public.enforce_consultation_status_transition()'::regprocedure))>0
  and position('status in (''scheduled'', ''awaiting_consultant'', ''awaiting_student'')' in pg_get_functiondef('public.enforce_consultation_status_transition()'::regprocedure))>0,
  'request completion requires completed session evidence and no active sessions');
select ok(position('consultation_session_events' in pg_get_functiondef('public.resolve_schedule_conflict_source(uuid,uuid)'::regprocedure))>0, 'resolving a conflict records session history');
select ok(position('in_app_notifications' in pg_get_functiondef('public.respond_to_consultation_cancellation(uuid,boolean)'::regprocedure))>0, 'cancellation decisions notify the requester transactionally');
select ok(position('Active consultant access is required.' in pg_get_functiondef('public.consultant_list_assigned_requests()'::regprocedure))>0, 'assigned request feed requires an active consultant profile');
select ok(position('pg_advisory_xact_lock' in pg_get_functiondef('public.consultant_decide_booking(uuid,text,timestamp with time zone,timestamp with time zone,text)'::regprocedure))>0, 'consultant booking decisions serialize against competing bookings');
select ok(position('pg_advisory_xact_lock' in pg_get_functiondef('public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamp with time zone,timestamp with time zone,text)'::regprocedure))>0, 'student booking serializes candidate slots by consultant before revalidation');
select ok(position('no longer awaiting your response' in pg_get_functiondef('public.student_respond_to_reschedule(uuid,boolean)'::regprocedure))>0, 'stale reschedule proposals cannot be accepted');
select ok(
  regexp_replace((select qual from pg_policies where schemaname='public' and tablename='in_app_notifications' and policyname='Users can read their own notifications'), '[[:space:]]+', '', 'g') ilike '%recipient_user_id=(selectauth.uid()%'
  and exists(select 1 from pg_policies where schemaname='public' and tablename='in_app_notifications' and policyname='Users can read their own notifications' and qual is not null),
  'notification reads are enforced by recipient ownership');
select ok(position('status = ''accepted''' in pg_get_functiondef('public.provision_consultant_profile_from_invitation()'::regprocedure))>0, 'consultant provisioning remains tied to accepted invitations');
select ok(position('application.status = ''approved''' in pg_get_functiondef('public.provision_consultant_profile_from_invitation()'::regprocedure))>0, 'consultant provisioning requires an approved application');
select ok(position('schedule-conflict-proposal:' in pg_get_functiondef('public.consultant_resolve_schedule_conflict(uuid,timestamp with time zone,timestamp with time zone,text)'::regprocedure))>0, 'conflict resolution sends an idempotent student proposal notification');

select * from finish();
rollback;
