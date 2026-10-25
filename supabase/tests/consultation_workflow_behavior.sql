-- Transaction-scoped behavior fixtures for the consultant-led workflow.
-- Supabase pgTAP executes as the database owner; all fixture writes roll back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(57);

create temporary table workflow_test_ids(student_id uuid, other_student_id uuid, consultant_id uuid, admin_id uuid, request_id uuid, session_id uuid, second_session_id uuid, decline_session_id uuid, proposal_id uuid, cancellation_id uuid);
grant select,insert,update on workflow_test_ids to authenticated;
insert into workflow_test_ids(student_id,other_student_id,consultant_id,admin_id)
values('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000004');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
 ('10000000-0000-0000-0000-000000000001','authenticated','authenticated','workflow-student@example.invalid','',now(),'{}','{"display_name":"Test Student"}',now(),now()),
 ('10000000-0000-0000-0000-000000000002','authenticated','authenticated','workflow-other@example.invalid','',now(),'{}','{"display_name":"Other Student"}',now(),now()),
 ('10000000-0000-0000-0000-000000000003','authenticated','authenticated','workflow-consultant@example.invalid','',now(),'{}','{"display_name":"Test Consultant"}',now(),now()),
 ('10000000-0000-0000-0000-000000000004','authenticated','authenticated','workflow-admin@example.invalid','',now(),'{}','{"display_name":"Test Admin"}',now(),now());
update public.user_roles set role='consultant'::public.app_role where user_id='10000000-0000-0000-0000-000000000003';
update public.user_roles set role='admin'::public.app_role where user_id='10000000-0000-0000-0000-000000000004';
insert into public.consultant_applications(id,applicant_user_id,full_name,email,normalized_email,phone_number,grade,personal_essay,status,submitted_at,reviewed_at,reviewed_by)
values('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','Test Consultant','workflow-consultant@example.invalid','workflow-consultant@example.invalid','+10000000000','College graduate','A fixture essay for consultant profile provisioning tests.','approved',now()-interval '1 hour',now(),'10000000-0000-0000-0000-000000000004');
insert into public.consultant_profiles(user_id,application_id,full_name,email,phone_number,active)
values('10000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','Test Consultant','workflow-consultant@example.invalid','+10000000000',true);
insert into public.consultant_subjects(consultant_id,subject_id,assigned_by)
values('10000000-0000-0000-0000-000000000003','essays','10000000-0000-0000-0000-000000000004');
insert into public.consultant_working_hours(consultant_id,iso_weekday,starts_local,ends_local,time_zone)
select '10000000-0000-0000-0000-000000000003',day,'00:00','23:59','UTC' from generate_series(1,7) day;

select ok((select bool_and(public.consultation_booking_duration_is_supported(value)) from unnest(array[15,30,45,60,90,120]) value)
  and not public.consultation_booking_duration_is_supported(14)
  and not public.consultation_booking_duration_is_supported(121)
  and not public.consultation_booking_duration_is_supported(75), 'duration allowlist accepts each supported boundary and rejects unsupported lengths');

create temporary table workflow_test_slot(starts_at timestamptz,ends_at timestamptz);
grant select on workflow_test_slot to authenticated;
insert into workflow_test_slot values(((current_date+2)::timestamp+time '10:00') at time zone 'UTC',((current_date+2)::timestamp+time '11:00') at time zone 'UTC');
select ok(public.consultation_slot_is_valid('10000000-0000-0000-0000-000000000003',(select starts_at from workflow_test_slot),(select ends_at from workflow_test_slot),array['essays']), 'time-zone regression uses an otherwise valid approved slot');

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select throws_ok($$insert into public.consultation_requests(account_name,account_email,topic,grade_level,intended_term,target_countries,background,questions,preferred_contact_method,workflow_status) values('Student','workflow-student@example.invalid','Essays','Grade 11','2027','US','A sufficiently detailed background for fixture tests.','A valid fixture question?','Email','completed')$$,'42501',null,'students cannot forge workflow state in direct inserts');
select throws_ok($$select public.submit_consultation_booking_with_duration('Student','Essay feedback','Grade 11','2027','United States','I am preparing applications and need a review of my writing.','How should I structure my essay?','Email',null,'10000000-0000-0000-0000-000000000003',array['essays'],now()+interval '2 days',14,'UTC')$$,'P0001','Choose a supported consultation duration.','booking RPC rejects durations outside the supported choices');
select ok((select count(*)>0 from public.list_consultation_availability(array['essays'],((current_date+2)::timestamp+time '00:00') at time zone 'UTC',((current_date+3)::timestamp+time '00:00') at time zone 'UTC',60)),'student availability lookup returns eligible slot choices');
select is((select count(*)::integer from public.consultant_working_hours),0,'student cannot read private consultant working hours');
select throws_ok($$select public.submit_consultation_booking_with_duration('Test Student','Essay feedback','Grade 11','2027','United States','I am preparing applications and need a review of my writing.','How should I structure my essay?','Email',null,'10000000-0000-0000-0000-000000000003',array['essays'],starts_at,60,'America/Los_Angeles') from workflow_test_slot$$,
  'P0001','Appointment time zone must match the approved consultant schedule.','booking rejects a valid slot labeled with a different IANA time zone');
reset role;
select is((select count(*)::integer from public.consultation_sessions where assigned_consultant_id='10000000-0000-0000-0000-000000000003'),0,'mismatched time-zone booking creates no appointment');
select is((select count(*)::integer from public.in_app_notifications where recipient_user_id='10000000-0000-0000-0000-000000000003' and event_type='booking_submitted'),0,'mismatched time-zone booking creates no notification');
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
update workflow_test_ids set session_id=(select public.submit_consultation_booking_with_duration('Test Student','Essay feedback','Grade 11','2027','United States','I am preparing applications and need a review of my writing.','How should I structure my essay?','Email',null,'10000000-0000-0000-0000-000000000003',array['essays'],starts_at,60,'UTC') from workflow_test_slot);
select is((select count(*)::integer from public.consultation_sessions s where s.id=(select session_id from workflow_test_ids)) ,1,'student booking RPC creates a session visible to its owner');
select is((select workflow_status from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select session_id from workflow_test_ids))),'awaiting_consultant','new booking starts in consultant review state');
reset role;
select ok(not public.consultation_slot_is_valid('10000000-0000-0000-0000-000000000003',((current_date+2)::timestamp+time '11:00') at time zone 'UTC',((current_date+2)::timestamp+time '11:30') at time zone 'UTC',array['essays']), '15-minute buffer rejects a slot starting at the prior session end');
select ok(public.consultation_slot_is_valid('10000000-0000-0000-0000-000000000003',((current_date+2)::timestamp+time '11:15') at time zone 'UTC',((current_date+2)::timestamp+time '11:30') at time zone 'UTC',array['essays']), 'slot is allowed when it starts exactly after the 15-minute buffer');
select ok(not public.consultation_slot_is_valid('10000000-0000-0000-0000-000000000003',((current_date+2)::timestamp+time '23:45') at time zone 'UTC',((current_date+3)::timestamp+time '00:15') at time zone 'UTC',array['essays']), 'a slot crossing the approved working-hours boundary is rejected');

reset role;
update public.user_roles set role='student'::public.app_role where user_id='10000000-0000-0000-0000-000000000003';
select ok(exists(select 1 from public.consultant_profiles profile_row join public.user_roles role_row on role_row.user_id=profile_row.user_id where profile_row.user_id='10000000-0000-0000-0000-000000000003' and profile_row.active and role_row.role='student'::public.app_role),'authorization fixture keeps the profile active after consultant role removal');
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select throws_ok($$select public.submit_consultant_schedule_change('[{"iso_weekday":1,"starts_local":"09:00","ends_local":"17:00","time_zone":"UTC"}]'::jsonb)$$,
  'P0001','Active consultant access is required.','active profile without consultant role cannot submit a schedule change');
reset role;
select is((select count(*)::integer from public.consultant_schedule_change_requests where consultant_id='10000000-0000-0000-0000-000000000003'),0,'removed consultant role creates no schedule-change request');
select is((select count(*)::integer from public.in_app_notifications where event_type='schedule_change_submitted'),0,'removed consultant role creates no admin notification');
update public.user_roles set role='consultant'::public.app_role where user_id='10000000-0000-0000-0000-000000000003';

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
select is((select count(*)::integer from public.consultation_requests),0,'another student cannot read the owner request');
select is((select count(*)::integer from public.in_app_notifications),0,'another student cannot read the owner notifications');
select throws_ok($$select public.admin_set_consultant_subjects('10000000-0000-0000-0000-000000000003',array['essays'])$$,'P0001','Administrator access is required.','student cannot change consultant qualifications');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select is((select count(*)::integer from public.consultation_sessions where id=(select session_id from workflow_test_ids)),1,'assigned active consultant can read their session');
select is((select count(*)::integer from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select session_id from workflow_test_ids))),1,'assigned active consultant can read the assigned request');
select lives_ok($$select public.consultant_decide_booking((select session_id from workflow_test_ids),'accept')$$,'consultant accepts a valid booking');
select throws_ok($$select public.consultant_decide_booking((select session_id from workflow_test_ids),'accept')$$,'P0001','Choose a valid decision for a booking awaiting your response.','repeat decision on an already scheduled session is rejected');
select lives_ok($$select public.consultant_decide_booking((select session_id from workflow_test_ids),'propose',((current_date+2)::timestamp+time '14:00') at time zone 'UTC',((current_date+2)::timestamp+time '15:00') at time zone 'UTC','UTC')$$,'consultant can propose a validated alternative to a confirmed session');
update workflow_test_ids set proposal_id=(select id from public.consultation_sessions where rescheduled_from=session_id and status='awaiting_student');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
select throws_ok($$select public.student_respond_to_reschedule((select proposal_id from workflow_test_ids),true)$$,'P0001','This proposal is no longer awaiting your response.','another student cannot accept the request owner proposal');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select lives_ok($$select public.student_respond_to_reschedule((select proposal_id from workflow_test_ids),true)$$,'student can accept an available consultant-proposed time');
select is((select status::text from public.consultation_sessions where id=(select proposal_id from workflow_test_ids)),'scheduled','accepted consultant proposal becomes scheduled');
select is((select workflow_status from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select proposal_id from workflow_test_ids))),'confirmed','accepting the proposal confirms the consultation request');
select throws_ok($$select public.student_respond_to_reschedule((select proposal_id from workflow_test_ids),true)$$,'P0001','This proposal is no longer awaiting your response.','student cannot repeat a response to an accepted proposal');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select lives_ok($$select public.consultant_decide_booking((select proposal_id from workflow_test_ids),'propose',((current_date+2)::timestamp+time '16:00') at time zone 'UTC',((current_date+2)::timestamp+time '17:00') at time zone 'UTC','UTC')$$,'consultant can propose another time for the newly confirmed session');
update workflow_test_ids set proposal_id=(select id from public.consultation_sessions where rescheduled_from=(select proposal_id from workflow_test_ids) and status='awaiting_student');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000004',true);
select ok(not has_function_privilege('authenticated','public.admin_schedule_consultation_session(uuid,uuid,timestamptz,timestamptz,text,text,text)','EXECUTE'),'legacy admin scheduling RPC is retired after frontend cutover');
reset role;

-- Seed a second active session as the test owner: the retired application RPC
-- must stay unavailable while the fixture still covers multi-session state.
with inserted as (
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,starts_at,ends_at,time_zone,status)
  select s.consultation_request_id,'10000000-0000-0000-0000-000000000003',
    ((current_date+2)::timestamp+time '12:00') at time zone 'UTC',
    ((current_date+2)::timestamp+time '13:00') at time zone 'UTC','UTC','scheduled'
  from public.consultation_sessions s where s.id=(select session_id from workflow_test_ids)
  returning id
)
update workflow_test_ids set second_session_id=(select id from inserted);

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
update workflow_test_ids set decline_session_id=(select public.submit_consultation_booking_with_duration('Test Student','Essay feedback','Grade 11','2027','United States','I am preparing applications and need a review of my writing.','How should I structure my essay?','Email',null,'10000000-0000-0000-0000-000000000003',array['essays'],((current_date+4)::timestamp+time '10:00') at time zone 'UTC',60,'UTC'));
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
select throws_ok($$select public.consultant_decide_booking((select decline_session_id from workflow_test_ids),'decline')$$,'P0001','Active consultant access is required.','unrelated student cannot decline a consultant booking');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select lives_ok($$select public.consultant_decide_booking((select decline_session_id from workflow_test_ids),'decline')$$,'assigned consultant can decline an eligible booking');
select is((select status::text from public.consultation_sessions where id=(select decline_session_id from workflow_test_ids)),'declined','declined booking reaches the declined state');
select is((select workflow_status from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select decline_session_id from workflow_test_ids))),'declined','declined booking updates its request workflow state');
select throws_ok($$select public.consultant_decide_booking((select decline_session_id from workflow_test_ids),'decline')$$,'P0001','Choose a valid decision for a booking awaiting your response.','consultant cannot repeat a decline decision');
reset role;

update public.consultant_working_hours set ends_local='13:00' where consultant_id='10000000-0000-0000-0000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select throws_ok($$select public.student_respond_to_reschedule((select proposal_id from workflow_test_ids),true)$$,'P0001','The proposed time is no longer available.','student cannot accept a proposal made invalid by a schedule change');
select is((select status::text from public.consultation_sessions where id=(select proposal_id from workflow_test_ids)),'awaiting_student','failed stale acceptance leaves the proposal awaiting a valid response');
select lives_ok($$select public.student_reject_and_rebook((select proposal_id from workflow_test_ids),((current_date+3)::timestamp+time '10:00') at time zone 'UTC',((current_date+3)::timestamp+time '11:00') at time zone 'UTC','UTC')$$,'student can replace a stale proposal with another valid slot');
update workflow_test_ids set proposal_id=(select id from public.consultation_sessions where rescheduled_from=(select proposal_id from workflow_test_ids) order by created_at desc limit 1);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select lives_ok($$select public.consultant_decide_booking((select proposal_id from workflow_test_ids),'accept')$$,'consultant can accept the student selected replacement booking');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select lives_ok($$select public.request_consultation_cancellation((select second_session_id from workflow_test_ids),null)$$,'student participant can request cancellation');
update workflow_test_ids set cancellation_id=(select id from public.consultation_cancellation_requests where session_id=second_session_id and status='pending');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select throws_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),false)$$,'P0001','The other appointment participant must respond.','cancellation requester cannot decide their own request');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
select throws_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),false)$$,'P0001','The other appointment participant must respond.','unrelated student cannot reject a cancellation request');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select lives_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),false)$$,'other appointment participant can reject a cancellation request');
select is((select status::text from public.consultation_cancellation_requests where id=(select cancellation_id from workflow_test_ids)),'rejected','rejected cancellation request records its decision');
select is((select status::text from public.consultation_sessions where id=(select second_session_id from workflow_test_ids)),'scheduled','rejecting cancellation keeps the appointment scheduled');
select is((select workflow_status from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select second_session_id from workflow_test_ids))),'confirmed','rejecting cancellation restores confirmed request state');
select throws_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),false)$$,'P0001','This cancellation request is no longer pending.','participant cannot repeat a rejected cancellation decision');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select lives_ok($$select public.request_consultation_cancellation((select second_session_id from workflow_test_ids),null)$$,'student can submit a new cancellation request after the prior one was rejected');
update workflow_test_ids set cancellation_id=(select id from public.consultation_cancellation_requests where session_id=second_session_id and status='pending');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000003',true);
select lives_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),true)$$,'other appointment participant can approve cancellation');
select is((select status::text from public.consultation_cancellation_requests where id=(select cancellation_id from workflow_test_ids)),'approved','approved cancellation request records its decision');
select is((select status::text from public.consultation_sessions where id=(select second_session_id from workflow_test_ids)),'cancelled','approved cancellation cancels the appointment');
select throws_ok($$select public.respond_to_consultation_cancellation((select cancellation_id from workflow_test_ids),true)$$,'P0001','This cancellation request is no longer pending.','participant cannot repeat an approved cancellation decision');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
select is((select workflow_status from public.consultation_requests where id=(select consultation_request_id from public.consultation_sessions where id=(select session_id from workflow_test_ids))),'confirmed','cancelling one of multiple sessions does not close the request');
select is((select count(*)::integer from public.in_app_notifications where recipient_user_id='10000000-0000-0000-0000-000000000001' and event_type='cancellation'),2,'student receives both cancellation decisions');
reset role;

rollback;
