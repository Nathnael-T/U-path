begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
values('30000000-0000-0000-0000-000000000001','authenticated','authenticated','phase2-admin@example.invalid','',now(),'{}','{}',now(),now());
update public.user_roles set role='admin'::public.app_role where user_id='30000000-0000-0000-0000-000000000001';

set local role service_role;
select lives_ok($$select public.submit_consultant_application_with_preferences(
  'Phase Two Applicant','phase2-applicant@example.invalid','+1 (555) 123-4567','College graduate',
  'I want to help students plan and prepare for college.','27'::smallint,array['essays','common-app'],
  '[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"},{"iso_weekday":3,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"}]'::jsonb
)$$,'valid application preferences are accepted');
select throws_ok($$select public.submit_consultant_application_with_preferences(
  'Too Young','young@example.invalid','+1 (555) 123-4567','Student','A valid essay for validation.',
  '17'::smallint,array['essays'],'[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"}]'::jsonb
)$$,'P0001','Please check the application fields.','backend rejects applicants outside the supported age range');
select throws_ok($$select public.submit_consultant_application_with_preferences(
  'Unknown Subject','unknown-subject@example.invalid','+1 (555) 123-4567','Student','A valid essay for validation.',
  '27'::smallint,array['not-a-subject'],'[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"}]'::jsonb
)$$,'P0001','Choose active consultation subjects.','backend rejects specializations outside the active catalog');
select throws_ok($$select public.submit_consultant_application_with_preferences(
  'Invalid Schedule','invalid-schedule@example.invalid','+1 (555) 123-4567','Student','A valid essay for validation.',
  '27'::smallint,array['essays'],'[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"Not/A_Zone"}]'::jsonb
)$$,'P0001','Enter valid preferred working days, hours, and time zone.','backend rejects invalid schedule time zones');
reset role;

select is((select age::integer from public.consultant_applications where normalized_email='phase2-applicant@example.invalid'),27,'applicant age is persisted');
select is((select count(*)::integer from public.consultant_application_subjects s join public.consultant_applications a on a.id=s.application_id where a.normalized_email='phase2-applicant@example.invalid'),2,'all selected consultation specializations are persisted');
select is((select preferred_schedule from public.consultant_applications where normalized_email='phase2-applicant@example.invalid'),
  '[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"},{"iso_weekday":3,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"}]'::jsonb,
  'preferred working days, hours, and time zone are persisted unchanged');
select ok(has_function_privilege('anon','public.list_active_consultation_subjects()','EXECUTE')
  and not has_table_privilege('anon','public.consultation_subjects','SELECT'),
  'public applicants can read only the curated subject catalog through its RPC');

set local role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
select is((select age::integer from public.admin_list_consultant_application_preferences()
  where application_id=(select id from public.admin_list_consultant_applications() where email='phase2-applicant@example.invalid')),27,
  'administrator can retrieve the submitted age');
select is((select jsonb_array_length(specializations)::integer from public.admin_list_consultant_application_preferences()
  where application_id=(select id from public.admin_list_consultant_applications() where email='phase2-applicant@example.invalid')),2,
  'administrator can retrieve every submitted specialization');
select is((select preferred_schedule from public.admin_list_consultant_application_preferences()
  where application_id=(select id from public.admin_list_consultant_applications() where email='phase2-applicant@example.invalid')),
  '[{"iso_weekday":1,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"},{"iso_weekday":3,"starts_local":"09:00","ends_local":"12:00","time_zone":"UTC"}]'::jsonb,
  'administrator can retrieve the preference schedule without applying it');
select lives_ok($$select public.admin_review_consultant_application(
  (select id from public.admin_list_consultant_applications() where email='phase2-applicant@example.invalid'),'approved',null,null
)$$,'existing administrator approval RPC still reviews an application');
select is((select status::text from public.admin_list_consultant_applications() where email='phase2-applicant@example.invalid'),'approved',
  'approved status remains available to the existing invitation workflow');
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000002',true);
select is((select count(*)::integer from public.admin_list_consultant_application_preferences()),0,
  'non-administrators cannot retrieve application preferences');
reset role;

rollback;
