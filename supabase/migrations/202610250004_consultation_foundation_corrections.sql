-- Corrective migration for the consultation foundation. Earlier migrations are
-- left intact so deployed databases can upgrade without rewriting history.

-- Preserve the existing student form's insert behavior while withholding the
-- newly added workflow and contact-detail fields from direct client inserts.
revoke insert on public.consultation_requests from public, anon, authenticated;
grant insert (account_name, account_email, topic, grade_level, intended_term,
  target_countries, background, questions, preferred_contact_method)
  on public.consultation_requests to authenticated;

-- Existing session.created_at is the persisted assignment time for the legacy
-- admin scheduler. Do not default historical rows to migration execution time.
alter table public.consultation_sessions alter column assigned_at drop not null;
alter table public.consultation_sessions alter column assigned_at set default now();
-- Migration 002 stamped legacy sessions with its own `now()` through the new
-- column default. A value later than the persisted session creation time is
-- therefore unknown, not a valid assignment or response-time sample.
update public.consultation_sessions set assigned_at = null
where assigned_at > created_at;
update public.consultation_sessions s set consultant_responded_at = (
  select min(e.occurred_at) from public.consultation_session_events e
  where e.session_id=s.id and e.actor_user_id=s.assigned_consultant_id
    and e.event_type in ('consultant_decision','reschedule_proposed')
) where s.consultant_responded_at is null and exists (
  select 1 from public.consultation_session_events e where e.session_id=s.id
    and e.actor_user_id=s.assigned_consultant_id and e.event_type in ('consultant_decision','reschedule_proposed')
);

-- Do not allow the legacy admin request-status editor to complete a request
-- without a completed appointment and no active sessions.
create or replace function public.enforce_consultation_status_transition()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status = 'new' and new.status not in ('new', 'under_review', 'completed') then
    raise exception 'Invalid consultation status transition.';
  end if;
  if old.status = 'under_review' and new.status not in ('under_review', 'completed') then
    raise exception 'Invalid consultation status transition.';
  end if;
  if old.status = 'completed' and new.status <> old.status then
    raise exception 'Completed consultation requests cannot be changed.';
  end if;
  if new.status = 'completed' and old.status is distinct from 'completed' and (
    not exists (select 1 from public.consultation_sessions s
      where s.consultation_request_id = old.id and s.status = 'completed')
    or exists (select 1 from public.consultation_sessions s
      where s.consultation_request_id = old.id
        and s.status in ('scheduled', 'awaiting_consultant', 'awaiting_student'))
  ) then
    raise exception 'A request can be completed only after all active appointments are completed.';
  end if;
  if new.status='completed' and old.status is distinct from 'completed' then
    new.workflow_status:='completed';
  end if;
  return new;
end;
$$;

-- A request can have multiple sessions. Derive its workflow state from the
-- complete active session set and unresolved schedule/cancellation work.
create function public.refresh_consultation_request_state(p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare next_workflow text; latest_status public.consultation_session_status; has_active boolean;
begin
  if p_request_id is null then return; end if;
  select
    exists(select 1 from public.consultation_sessions s where s.consultation_request_id=p_request_id
      and s.status in ('scheduled','awaiting_consultant','awaiting_student')),
    (select s.status from public.consultation_sessions s where s.consultation_request_id=p_request_id
      order by s.created_at desc, s.id desc limit 1)
  into has_active, latest_status;

  if exists (
    select 1 from public.consultation_schedule_conflicts c
    join public.consultation_sessions s on s.id=c.session_id
    where s.consultation_request_id=p_request_id and c.status='needs_replacement' and s.starts_at>now()
  ) then
    next_workflow := 'schedule_conflict';
  elsif exists (select 1 from public.consultation_sessions s where s.consultation_request_id=p_request_id and s.status='awaiting_student') then
    next_workflow := 'awaiting_student';
  elsif exists (select 1 from public.consultation_sessions s where s.consultation_request_id=p_request_id and s.status='awaiting_consultant') then
    next_workflow := 'awaiting_consultant';
  elsif exists (
    select 1 from public.consultation_cancellation_requests c
    join public.consultation_sessions s on s.id=c.session_id
    where s.consultation_request_id=p_request_id and c.status='pending'
  ) then
    next_workflow := 'cancellation_requested';
  elsif has_active then
    next_workflow := 'confirmed';
  elsif exists(select 1 from public.consultation_sessions s where s.consultation_request_id=p_request_id and s.status='completed') then
    next_workflow := 'completed';
  elsif latest_status='cancelled' then
    next_workflow := 'cancelled';
  elsif latest_status='declined' then
    next_workflow := 'declined';
  else
    next_workflow := 'legacy';
  end if;

  update public.consultation_requests r
  set workflow_status=next_workflow,
      status=case when next_workflow='completed' then 'completed'::public.consultation_request_status else r.status end
  where r.id=p_request_id;
end;
$$;

create function public.sync_consultation_session_request_state()
returns trigger language plpgsql security definer set search_path = '' as $$
declare request_id uuid; conflict_status text;
begin
  request_id := new.consultation_request_id;
  if tg_op='UPDATE' and new.status is distinct from old.status
    and new.status in ('cancelled','completed','rescheduled') then
    conflict_status := case when new.status='rescheduled' then 'resolved' else 'cancelled' end;
    update public.consultation_schedule_conflicts set status=conflict_status, resolved_at=now()
    where session_id=new.id and status='needs_replacement';
  end if;
  perform public.refresh_consultation_request_state(request_id);
  return new;
end;
$$;
drop trigger if exists consultation_session_sync_request on public.consultation_sessions;
create trigger consultation_session_sync_request after insert or update of status on public.consultation_sessions
for each row execute function public.sync_consultation_session_request_state();

create function public.sync_consultation_conflict_request_state()
returns trigger language plpgsql security definer set search_path = '' as $$
declare request_id uuid;
begin
  select consultation_request_id into request_id from public.consultation_sessions where id=new.session_id;
  perform public.refresh_consultation_request_state(request_id);
  return new;
end;
$$;
create trigger consultation_conflict_sync_request after insert or update of status on public.consultation_schedule_conflicts
for each row execute function public.sync_consultation_conflict_request_state();

create function public.sync_consultation_cancellation_request_state()
returns trigger language plpgsql security definer set search_path = '' as $$
declare request_id uuid;
begin
  select consultation_request_id into request_id from public.consultation_sessions where id=new.session_id;
  perform public.refresh_consultation_request_state(request_id);
  return new;
end;
$$;
create trigger consultation_cancellation_sync_request after insert or update of status on public.consultation_cancellation_requests
for each row execute function public.sync_consultation_cancellation_request_state();

-- Reconcile pre-existing requests from their persisted session/conflict state.
-- This derives current workflow state only; it does not invent audit events or
-- historical timestamps. Requests without sessions remain untouched.
do $$
declare request_row record;
begin
  for request_row in
    select distinct consultation_request_id
    from public.consultation_sessions
  loop
    perform public.refresh_consultation_request_state(request_row.consultation_request_id);
  end loop;
end;
$$;

-- Revoke former consultants' self-service reads after their consultant role is
-- removed. Admin visibility remains unchanged.
drop policy if exists "Consultant profiles are private to owner and admins" on public.consultant_profiles;
create policy "Consultant profiles are private to active consultant and admins" on public.consultant_profiles
for select to authenticated using(public.is_admin() or (user_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Subject assignments are readable to owner and admins" on public.consultant_subjects;
create policy "Subject assignments are readable to active consultant and admins" on public.consultant_subjects
for select to authenticated using(public.is_admin() or (consultant_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Schedules are readable to owner and admins" on public.consultant_working_hours;
create policy "Schedules are readable to active consultant and admins" on public.consultant_working_hours
for select to authenticated using(public.is_admin() or (consultant_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Schedule requests are readable to owner and admins" on public.consultant_schedule_change_requests;
create policy "Schedule requests are readable to active consultant and admins" on public.consultant_schedule_change_requests
for select to authenticated using(public.is_admin() or (consultant_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Schedule history is readable to owner and admins" on public.consultant_schedule_history;
create policy "Schedule history is readable to active consultant and admins" on public.consultant_schedule_history
for select to authenticated using(public.is_admin() or (consultant_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Schedule conflicts are readable to owner and admins" on public.consultation_schedule_conflicts;
create policy "Schedule conflicts are readable to active consultant and admins" on public.consultation_schedule_conflicts
for select to authenticated using(public.is_admin() or (consultant_id=(select auth.uid()) and exists(
  select 1 from public.user_roles r where r.user_id=(select auth.uid()) and r.role='consultant'::public.app_role)));
drop policy if exists "Request subjects are readable to request owner consultant and admins" on public.consultation_request_subjects;
create policy "Request subjects are readable to request owner assigned consultant and admins" on public.consultation_request_subjects
for select to authenticated using(public.is_admin()
  or exists(select 1 from public.consultation_requests r where r.id=request_id and r.user_id=(select auth.uid()))
  or exists(select 1 from public.consultation_sessions s join public.user_roles ur on ur.user_id=s.assigned_consultant_id
    where s.consultation_request_id=request_id and s.assigned_consultant_id=(select auth.uid()) and ur.role='consultant'::public.app_role));

-- Shared slot validator with one optional held session excluded. The old
-- four-argument validator remains for compatibility and final booking still
-- rechecks every invariant independently.
create function public.consultation_slot_is_valid(
  p_consultant uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_subject_ids text[],p_exclude_session_id uuid
)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare settings public.consultation_booking_settings%rowtype; subject_count integer; covered_count integer;
begin
  select * into settings from public.consultation_booking_settings where singleton;
  if settings.singleton is null or p_consultant is null or p_starts_at is null or p_ends_at is null
    or p_ends_at<=p_starts_at or p_starts_at<now()+settings.minimum_notice
    or p_starts_at>now()+make_interval(days=>settings.booking_window_days) then return false; end if;
  if not exists(select 1 from public.consultant_profiles p where p.user_id=p_consultant and p.active)
    or not exists(select 1 from public.user_roles r where r.user_id=p_consultant and r.role='consultant'::public.app_role) then return false; end if;
  select count(distinct subject_id) into subject_count from unnest(coalesce(p_subject_ids,'{}')) as subjects(subject_id);
  select count(distinct cs.subject_id) into covered_count
  from public.consultant_subjects cs join public.consultation_subjects s on s.id=cs.subject_id and s.active
  where cs.consultant_id=p_consultant and cs.subject_id=any(coalesce(p_subject_ids,'{}'));
  if subject_count=0 or covered_count<>subject_count then return false; end if;
  if not exists(select 1 from public.consultant_working_hours h where h.consultant_id=p_consultant
    and extract(isodow from p_starts_at at time zone h.time_zone)=h.iso_weekday
    and p_starts_at at time zone h.time_zone >= (p_starts_at at time zone h.time_zone)::date+h.starts_local
    and p_ends_at at time zone h.time_zone <= (p_starts_at at time zone h.time_zone)::date+h.ends_local
    and p_ends_at at time zone h.time_zone >= p_starts_at at time zone h.time_zone) then return false; end if;
  if exists(select 1 from public.consultation_sessions s where s.assigned_consultant_id=p_consultant
    and s.id is distinct from p_exclude_session_id
    and s.status in ('scheduled','awaiting_consultant','awaiting_student')
    and s.starts_at<p_ends_at+make_interval(mins=>settings.break_minutes)
    and s.ends_at+make_interval(mins=>settings.break_minutes)>p_starts_at) then return false; end if;
  return true;
end;
$$;

create or replace function public.consultation_slot_is_valid(p_consultant uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_subject_ids text[])
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return public.consultation_slot_is_valid(p_consultant,p_starts_at,p_ends_at,p_subject_ids,null::uuid);
end;
$$;

create function public.pending_schedule_conflict_source(p_session_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  with recursive lineage(session_id,rescheduled_from) as (
    select s.id,s.rescheduled_from from public.consultation_sessions s where s.id=p_session_id
    union
    select parent.id,parent.rescheduled_from from public.consultation_sessions parent
      join lineage child on parent.id=child.rescheduled_from
  )
  select c.session_id from public.consultation_schedule_conflicts c
  join lineage l on l.session_id=c.session_id
  where c.status='needs_replacement' order by c.created_at limit 1
$$;

create function public.resolve_schedule_conflict_source(p_source_session_id uuid,p_replacement_session_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare previous_status public.consultation_session_status;
begin
  select status into previous_status from public.consultation_sessions where id=p_source_session_id for update;
  update public.consultation_sessions set status='rescheduled'
  where id=p_source_session_id and status in ('scheduled','awaiting_consultant','awaiting_student')
    and previous_status in ('scheduled','awaiting_consultant','awaiting_student');
  if found then
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
    values(p_source_session_id,auth.uid(),'rescheduled',previous_status,'rescheduled',p_replacement_session_id);
  end if;
  update public.consultation_schedule_conflicts set status='resolved',resolved_at=now()
  where session_id=p_source_session_id and status='needs_replacement';
end;
$$;

create or replace function public.student_reject_and_rebook(
  p_session_id uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_time_zone text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare proposal public.consultation_sessions%rowtype; subjects text[]; new_id uuid;
begin
  if not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then
    raise exception 'Student access is required.';
  end if;
  select s.* into proposal from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.id=p_session_id and r.user_id=auth.uid() for update of s;
  if not found or proposal.status<>'awaiting_student' then raise exception 'This proposal is no longer awaiting your response.'; end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'Choose a valid IANA time zone.'; end if;
  select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=proposal.consultation_request_id;
  perform pg_advisory_xact_lock(hashtextextended(proposal.assigned_consultant_id::text,321));
  update public.consultation_sessions set status='declined' where id=p_session_id;
  if not public.consultation_slot_is_valid(proposal.assigned_consultant_id,p_starts_at,p_ends_at,subjects) then
    raise exception 'The selected time is unavailable.';
  end if;
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
  values(proposal.consultation_request_id,proposal.assigned_consultant_id,p_session_id,p_starts_at,p_ends_at,p_time_zone,'awaiting_consultant') returning id into new_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
  values(p_session_id,auth.uid(),'student_response','awaiting_student','declined',new_id),
    (new_id,auth.uid(),'booking_submitted',null,'awaiting_consultant',p_session_id);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(proposal.assigned_consultant_id,'student-rebook:'||new_id::text,'booking_submitted',proposal.consultation_request_id,new_id,jsonb_build_object('session_id',new_id))
  on conflict(event_key) do nothing;
  return new_id;
end;
$$;

create or replace function public.request_consultation_cancellation(p_session_id uuid,p_reason text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare session_row public.consultation_sessions%rowtype; student_id uuid; recipient uuid; cancellation_id uuid;
begin
  if auth.uid() is null or char_length(coalesce(p_reason,''))>2000 then raise exception 'Check the cancellation request.'; end if;
  select s.* into session_row from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.id=p_session_id and s.status='scheduled' and (r.user_id=auth.uid() or s.assigned_consultant_id=auth.uid()) for update of s;
  if not found then raise exception 'Only an appointment participant can request cancellation.'; end if;
  select user_id into student_id from public.consultation_requests where id=session_row.consultation_request_id;
  if auth.uid()=session_row.assigned_consultant_id then
    if not exists(select 1 from public.user_roles ur join public.consultant_profiles cp on cp.user_id=ur.user_id
      where ur.user_id=auth.uid() and ur.role='consultant'::public.app_role and cp.active) then raise exception 'Active consultant access is required.'; end if;
    recipient:=student_id;
  else
    if not exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role='student'::public.app_role) then raise exception 'Student access is required.'; end if;
    recipient:=session_row.assigned_consultant_id;
  end if;
  insert into public.consultation_cancellation_requests(session_id,requested_by,reason)
  values(p_session_id,auth.uid(),nullif(btrim(p_reason),'')) returning id into cancellation_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
  values(p_session_id,auth.uid(),'cancellation_requested','scheduled','scheduled');
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(recipient,'cancellation-request:'||cancellation_id::text,'cancellation',session_row.consultation_request_id,p_session_id,
    jsonb_build_object('cancellation_request_id',cancellation_id,'session_id',p_session_id)) on conflict(event_key) do nothing;
  return cancellation_id;
end;
$$;

create or replace function public.respond_to_consultation_cancellation(p_cancellation_id uuid,p_approve boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare cancel_row public.consultation_cancellation_requests%rowtype; session_row public.consultation_sessions%rowtype; student_id uuid;
begin
  if auth.uid() is null or p_approve is null then raise exception 'A response is required.'; end if;
  select * into cancel_row from public.consultation_cancellation_requests where id=p_cancellation_id and status='pending' for update;
  if not found then raise exception 'This cancellation request is no longer pending.'; end if;
  select * into session_row from public.consultation_sessions where id=cancel_row.session_id for update;
  if session_row.status<>'scheduled' then raise exception 'The appointment is no longer confirmed.'; end if;
  select user_id into student_id from public.consultation_requests where id=session_row.consultation_request_id;
  if cancel_row.requested_by=auth.uid() or auth.uid() not in (student_id,session_row.assigned_consultant_id) then
    raise exception 'The other appointment participant must respond.';
  end if;
  if auth.uid()=session_row.assigned_consultant_id and not exists(select 1 from public.user_roles ur join public.consultant_profiles cp on cp.user_id=ur.user_id
    where ur.user_id=auth.uid() and ur.role='consultant'::public.app_role and cp.active) then raise exception 'Active consultant access is required.'; end if;
  if auth.uid()=student_id and not exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role='student'::public.app_role) then raise exception 'Student access is required.'; end if;
  update public.consultation_cancellation_requests set status=case when p_approve then 'approved' else 'rejected' end,
    decided_by=auth.uid(),decided_at=now() where id=p_cancellation_id and status='pending';
  if p_approve then
    update public.consultation_sessions set status='cancelled' where id=session_row.id and status='scheduled';
    if not found then raise exception 'The appointment status changed before cancellation.'; end if;
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
      values(session_row.id,auth.uid(),'status_changed','scheduled','cancelled');
  end if;
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(cancel_row.requested_by,'cancellation-decision:'||cancel_row.id::text,'cancellation',session_row.consultation_request_id,
    session_row.id,jsonb_build_object('approved',p_approve,'session_id',session_row.id)) on conflict(event_key) do nothing;
  return true;
end;
$$;

-- Admin decision routine now ignores elapsed appointments, resolves conflicts
-- made irrelevant by the new hours, and queues only future active sessions.
create or replace function public.admin_decide_consultant_schedule_change(
  p_request_id uuid,p_approve boolean,p_rejection_reason text default null
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare change_row public.consultant_schedule_change_requests%rowtype; old_schedule jsonb; next_schedule jsonb; profile_revision bigint;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_approve is null then raise exception 'Choose approve or reject.'; end if;
  if not p_approve and char_length(coalesce(p_rejection_reason,''))>2000 then raise exception 'Rejection reason is too long.'; end if;
  select * into change_row from public.consultant_schedule_change_requests where id=p_request_id for update;
  if not found or change_row.status<>'pending' then raise exception 'This schedule request is no longer pending.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(change_row.consultant_id::text,321));
  select schedule_revision into profile_revision from public.consultant_profiles where user_id=change_row.consultant_id for update;
  if profile_revision is null then raise exception 'The consultant profile no longer exists.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('iso_weekday',iso_weekday,'starts_local',starts_local,'ends_local',ends_local,'time_zone',time_zone) order by iso_weekday,starts_local),'[]'::jsonb)
    into old_schedule from public.consultant_working_hours where consultant_id=change_row.consultant_id;
  if profile_revision<>change_row.base_schedule_revision then
    update public.consultant_schedule_change_requests set status='stale',reviewed_by=auth.uid(),reviewed_at=now() where id=p_request_id;
    insert into public.consultant_schedule_history(consultant_id,request_id,actor_user_id,action,previous_schedule,next_schedule)
      values(change_row.consultant_id,change_row.id,auth.uid(),'stale',old_schedule,old_schedule);
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,payload)
      values(change_row.consultant_id,'schedule-change-decision:'||change_row.id::text,'schedule_change_decision',jsonb_build_object('request_id',change_row.id,'decision','stale'))
      on conflict(event_key) do nothing;
    return false;
  end if;
  next_schedule:=change_row.proposed_schedule;
  if p_approve then
    if not public.consultation_schedule_is_valid(next_schedule) then raise exception 'The proposed schedule is invalid.'; end if;
    delete from public.consultant_working_hours where consultant_id=change_row.consultant_id;
    insert into public.consultant_working_hours(consultant_id,iso_weekday,starts_local,ends_local,time_zone)
      select change_row.consultant_id,(v->>'iso_weekday')::smallint,(v->>'starts_local')::time,(v->>'ends_local')::time,v->>'time_zone'
      from jsonb_array_elements(next_schedule) v;
    update public.consultant_profiles set schedule_revision=schedule_revision+1,updated_at=now() where user_id=change_row.consultant_id;
    update public.consultant_schedule_change_requests set status='approved',reviewed_by=auth.uid(),reviewed_at=now() where id=p_request_id and status='pending';
    update public.consultation_schedule_conflicts c set status='resolved',resolved_at=now()
      from public.consultation_sessions s
      where c.session_id=s.id and c.consultant_id=change_row.consultant_id and c.status='needs_replacement'
        and s.starts_at>now() and s.status in ('scheduled','awaiting_consultant','awaiting_student')
        and exists(select 1 from jsonb_array_elements(next_schedule) v
          where extract(isodow from s.starts_at at time zone (v->>'time_zone'))::integer=(v->>'iso_weekday')::integer
            and s.starts_at at time zone (v->>'time_zone') >= (s.starts_at at time zone (v->>'time_zone'))::date+(v->>'starts_local')::time
            and s.ends_at at time zone (v->>'time_zone') <= (s.starts_at at time zone (v->>'time_zone'))::date+(v->>'ends_local')::time);
    with inserted as (
      insert into public.consultation_schedule_conflicts(consultant_id,session_id,schedule_change_request_id)
      select s.assigned_consultant_id,s.id,change_row.id from public.consultation_sessions s
      where s.assigned_consultant_id=change_row.consultant_id and s.starts_at>now()
        and s.status in ('scheduled','awaiting_consultant','awaiting_student')
        and not exists(select 1 from jsonb_array_elements(next_schedule) v
          where extract(isodow from s.starts_at at time zone (v->>'time_zone'))::integer=(v->>'iso_weekday')::integer
            and s.starts_at at time zone (v->>'time_zone') >= (s.starts_at at time zone (v->>'time_zone'))::date+(v->>'starts_local')::time
            and s.ends_at at time zone (v->>'time_zone') <= (s.starts_at at time zone (v->>'time_zone'))::date+(v->>'ends_local')::time)
      on conflict(session_id,schedule_change_request_id) do nothing
      returning session_id
    )
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,session_id,request_id,payload)
    select recipients.user_id,'schedule-conflict:'||change_row.id::text||':'||inserted.session_id::text||':'||recipients.user_id::text,
      'schedule_conflict',inserted.session_id,s.consultation_request_id,jsonb_build_object('session_id',inserted.session_id)
    from inserted join public.consultation_sessions s on s.id=inserted.session_id
    join public.consultation_requests r on r.id=s.consultation_request_id
    cross join lateral (values(r.user_id),(change_row.consultant_id)) recipients(user_id)
    on conflict(event_key) do nothing;
  else
    update public.consultant_schedule_change_requests set status='rejected',rejection_reason=nullif(btrim(p_rejection_reason,''),''),reviewed_by=auth.uid(),reviewed_at=now()
      where id=p_request_id and status='pending';
  end if;
  insert into public.consultant_schedule_history(consultant_id,request_id,actor_user_id,action,previous_schedule,next_schedule,reason)
    values(change_row.consultant_id,change_row.id,auth.uid(),case when p_approve then 'approved' else 'rejected' end,
      old_schedule,case when p_approve then next_schedule else old_schedule end,nullif(btrim(p_rejection_reason),''));
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,payload)
    values(change_row.consultant_id,'schedule-change-decision:'||change_row.id::text,'schedule_change_decision',
      jsonb_build_object('request_id',change_row.id,'decision',case when p_approve then 'approved' else 'rejected' end))
    on conflict(event_key) do nothing;
  return true;
end;
$$;

-- Admin-only mutation routes from the existing UI now notify participants in
-- the same transaction as scheduling, rescheduling, cancellation, or completion.
alter table public.in_app_notifications drop constraint if exists in_app_notifications_event_type_check;
alter table public.in_app_notifications add constraint in_app_notifications_event_type_check check(event_type in (
  'booking_submitted','consultant_decision','reschedule_proposed','student_response','booking_confirmed',
  'appointment_completed','cancellation','schedule_conflict','schedule_change_submitted','schedule_change_decision',
  'application_decision','invitation_status'));
create function public.notify_admin_session_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare request_user uuid; event_value text; event_key_value text;
begin
  if not public.is_admin() then return new; end if;
  if tg_op='INSERT' and new.status='scheduled' then
    event_value:='booking_confirmed';
  elsif tg_op='UPDATE' and new.status is distinct from old.status and new.status='cancelled' then
    event_value:='cancellation';
  elsif tg_op='UPDATE' and new.status is distinct from old.status and new.status='completed' then
    event_value:='appointment_completed';
  else
    return new;
  end if;
  select user_id into request_user from public.consultation_requests where id=new.consultation_request_id;
  event_key_value:='admin-session:'||new.id::text||':'||event_value;
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  select recipients.user_id,event_key_value||':'||recipients.user_id::text,event_value,new.consultation_request_id,new.id,jsonb_build_object('session_id',new.id)
  from (values(request_user),(new.assigned_consultant_id)) recipients(user_id)
  where recipients.user_id is not null on conflict(event_key) do nothing;
  return new;
end;
$$;
create trigger consultation_sessions_notify_admin_change after insert or update of status on public.consultation_sessions
for each row execute function public.notify_admin_session_change();

-- Revalidate the consultant role and current slot invariants at consultant
-- acceptance. A schedule-conflict ancestor remains confirmed until acceptance.
create or replace function public.consultant_decide_booking(
  p_session_id uuid,p_decision text,p_proposed_starts_at timestamptz default null,
  p_proposed_ends_at timestamptz default null,p_time_zone text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old_session public.consultation_sessions%rowtype; new_id uuid; subjects text[]; student_id uuid; conflict_source uuid;
begin
  if not exists(select 1 from public.user_roles r join public.consultant_profiles p on p.user_id=r.user_id
    where r.user_id=auth.uid() and r.role='consultant'::public.app_role and p.active) then
    raise exception 'Consultant access is required.';
  end if;
  select * into old_session from public.consultation_sessions
    where id=p_session_id and assigned_consultant_id=auth.uid() for update;
  if not found or old_session.status<>'awaiting_consultant' then raise exception 'This booking is not awaiting your response.'; end if;
  if p_decision not in ('accept','decline','propose') then raise exception 'Choose accept, decline, or propose.'; end if;
  select user_id into student_id from public.consultation_requests where id=old_session.consultation_request_id;
  if p_decision='propose' then
    if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'Choose a valid IANA time zone.'; end if;
    update public.consultation_sessions set status='rescheduled',consultant_responded_at=coalesce(consultant_responded_at,now()) where id=p_session_id;
    select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=old_session.consultation_request_id;
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
    if not public.consultation_slot_is_valid(auth.uid(),p_proposed_starts_at,p_proposed_ends_at,subjects) then raise exception 'The proposed time is unavailable.'; end if;
    insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
      values(old_session.consultation_request_id,auth.uid(),old_session.id,p_proposed_starts_at,p_proposed_ends_at,p_time_zone,'awaiting_student') returning id into new_id;
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
      values(old_session.id,auth.uid(),'reschedule_proposed','awaiting_consultant','rescheduled',new_id),(new_id,auth.uid(),'reschedule_proposed',null,'awaiting_student',old_session.id);
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
      values(student_id,'reschedule-proposed:'||new_id::text,'reschedule_proposed',old_session.consultation_request_id,new_id,jsonb_build_object('session_id',new_id))
      on conflict(event_key) do nothing;
    return new_id;
  elsif p_decision='accept' then
    conflict_source:=public.pending_schedule_conflict_source(p_session_id);
    if conflict_source is not null then perform public.resolve_schedule_conflict_source(conflict_source,p_session_id); end if;
    select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=old_session.consultation_request_id;
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
    if not public.consultation_slot_is_valid(auth.uid(),old_session.starts_at,old_session.ends_at,subjects,p_session_id) then
      raise exception 'The consultant or requested time is no longer available.';
    end if;
  end if;
  update public.consultation_sessions set status=case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end,
    consultant_responded_at=coalesce(consultant_responded_at,now()) where id=p_session_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
    values(p_session_id,auth.uid(),'consultant_decision','awaiting_consultant',case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(student_id,'consultant-decision:'||p_session_id::text,'consultant_decision',old_session.consultation_request_id,p_session_id,jsonb_build_object('decision',p_decision))
    on conflict(event_key) do nothing;
  return p_session_id;
end;
$$;

create or replace function public.student_respond_to_reschedule(p_session_id uuid,p_accept boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current_session public.consultation_sessions%rowtype; conflict_source uuid; subjects text[];
begin
  if auth.uid() is null or p_accept is null then raise exception 'A response is required.'; end if;
  if not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then
    raise exception 'Student access is required.';
  end if;
  select s.* into current_session from public.consultation_sessions s
    join public.consultation_requests r on r.id=s.consultation_request_id
    where s.id=p_session_id and r.user_id=auth.uid() for update of s;
  if not found or current_session.status<>'awaiting_student' then raise exception 'This proposal is no longer awaiting your response.'; end if;
  if not p_accept then raise exception 'Choose a replacement time when rejecting a proposal.'; end if;
  conflict_source:=public.pending_schedule_conflict_source(p_session_id);
  if conflict_source is not null then perform public.resolve_schedule_conflict_source(conflict_source,p_session_id); end if;
  select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=current_session.consultation_request_id;
  perform pg_advisory_xact_lock(hashtextextended(current_session.assigned_consultant_id::text,321));
  if not public.consultation_slot_is_valid(current_session.assigned_consultant_id,current_session.starts_at,current_session.ends_at,subjects,p_session_id) then
    raise exception 'The proposed time is no longer available.';
  end if;
  update public.consultation_sessions set status='scheduled' where id=p_session_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
    values(p_session_id,auth.uid(),'student_response','awaiting_student','scheduled',current_session.rescheduled_from);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(current_session.assigned_consultant_id,'student-response:'||p_session_id::text,'student_response',current_session.consultation_request_id,p_session_id,jsonb_build_object('accepted',true))
    on conflict(event_key) do nothing;
  return true;
end;
$$;

-- Protect the legacy assigned-request feed after consultant role/profile
-- revocation while preserving its established RETURNS TABLE column names.
create or replace function public.consultant_list_assigned_requests()
returns table(request_id uuid,session_id uuid,student_name text,student_email text,topic text,grade_level text,
  intended_term text,target_countries text,background text,questions text,contact_method text,contact_detail text,
  submitted_at timestamptz,session_status public.consultation_session_status,assigned_at timestamptz,
  consultant_responded_at timestamptz,starts_at timestamptz,ends_at timestamptz,time_zone text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.user_roles r join public.consultant_profiles p on p.user_id=r.user_id
    where r.user_id=auth.uid() and r.role='consultant'::public.app_role and p.active) then
    raise exception 'Active consultant access is required.';
  end if;
  return query select r.id,s.id,r.account_name,r.account_email,r.topic,r.grade_level,r.intended_term,r.target_countries,
    r.background,r.questions,r.preferred_contact_method,r.contact_detail,r.created_at,s.status,s.assigned_at,
    s.consultant_responded_at,s.starts_at,s.ends_at,s.time_zone
  from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.assigned_consultant_id=auth.uid() order by r.created_at desc;
end;
$$;

create function public.consultant_resolve_schedule_conflict(
  p_conflict_id uuid,p_proposed_starts_at timestamptz,p_proposed_ends_at timestamptz,p_time_zone text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare conflict_row public.consultation_schedule_conflicts%rowtype; source_session public.consultation_sessions%rowtype; subjects text[]; student_id uuid; new_id uuid;
begin
  if not exists(select 1 from public.user_roles r join public.consultant_profiles p on p.user_id=r.user_id
    where r.user_id=auth.uid() and r.role='consultant'::public.app_role and p.active) then raise exception 'Active consultant access is required.'; end if;
  select * into conflict_row from public.consultation_schedule_conflicts where id=p_conflict_id and status='needs_replacement' for update;
  if not found or conflict_row.consultant_id<>auth.uid() then raise exception 'This schedule conflict is unavailable.'; end if;
  select * into source_session from public.consultation_sessions where id=conflict_row.session_id and assigned_consultant_id=auth.uid() for update;
  if not found or source_session.status not in ('scheduled','awaiting_consultant','awaiting_student') or source_session.starts_at<=now() then raise exception 'The affected appointment is no longer active.'; end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'Choose a valid IANA time zone.'; end if;
  select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=source_session.consultation_request_id;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
  if not public.consultation_slot_is_valid(auth.uid(),p_proposed_starts_at,p_proposed_ends_at,subjects,source_session.id) then
    raise exception 'The proposed replacement time is unavailable.';
  end if;
  select user_id into student_id from public.consultation_requests where id=source_session.consultation_request_id;
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
    values(source_session.consultation_request_id,auth.uid(),source_session.id,p_proposed_starts_at,p_proposed_ends_at,p_time_zone,'awaiting_student') returning id into new_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
    values(source_session.id,auth.uid(),'reschedule_proposed','scheduled','scheduled',new_id),(new_id,auth.uid(),'reschedule_proposed',null,'awaiting_student',source_session.id);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(student_id,'schedule-conflict-proposal:'||new_id::text,'reschedule_proposed',source_session.consultation_request_id,new_id,jsonb_build_object('session_id',new_id))
    on conflict(event_key) do nothing;
  return new_id;
end;
$$;

-- Exact-slot lookup reveals only consultants who can accept that requested
-- interval; no other consultants' schedules or contact details are returned.
create function public.find_eligible_consultants_for_slot(p_subject_ids text[],p_starts_at timestamptz,p_ends_at timestamptz)
returns table(consultant_id uuid,display_name text,starts_at timestamptz,ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then
    raise exception 'Student access is required.';
  end if;
  return query select p.user_id,p.full_name,p_starts_at,p_ends_at
  from public.consultant_profiles p
  where p.active and public.consultation_slot_is_valid(p.user_id,p_starts_at,p_ends_at,p_subject_ids);
end;
$$;

revoke all on function public.refresh_consultation_request_state(uuid) from public,anon,authenticated;
revoke all on function public.sync_consultation_session_request_state() from public,anon,authenticated;
revoke all on function public.sync_consultation_conflict_request_state() from public,anon,authenticated;
revoke all on function public.sync_consultation_cancellation_request_state() from public,anon,authenticated;
revoke all on function public.consultation_slot_is_valid(uuid,timestamptz,timestamptz,text[],uuid) from public,anon,authenticated;
revoke all on function public.pending_schedule_conflict_source(uuid) from public,anon,authenticated;
revoke all on function public.resolve_schedule_conflict_source(uuid,uuid) from public,anon,authenticated;
revoke all on function public.notify_admin_session_change() from public,anon,authenticated;
revoke all on function public.consultation_slot_is_valid(uuid,timestamptz,timestamptz,text[]) from public,anon,authenticated;
revoke all on function public.admin_decide_consultant_schedule_change(uuid,boolean,text) from public,anon;
revoke all on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) from public,anon;
revoke all on function public.student_respond_to_reschedule(uuid,boolean) from public,anon;
revoke all on function public.consultant_list_assigned_requests() from public,anon;
revoke all on function public.student_reject_and_rebook(uuid,timestamptz,timestamptz,text) from public,anon;
revoke all on function public.request_consultation_cancellation(uuid,text) from public,anon;
revoke all on function public.respond_to_consultation_cancellation(uuid,boolean) from public,anon;
revoke all on function public.consultant_resolve_schedule_conflict(uuid,timestamptz,timestamptz,text) from public,anon;
revoke all on function public.find_eligible_consultants_for_slot(text[],timestamptz,timestamptz) from public,anon;
grant execute on function public.admin_decide_consultant_schedule_change(uuid,boolean,text) to authenticated;
grant execute on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.student_respond_to_reschedule(uuid,boolean) to authenticated;
grant execute on function public.consultant_list_assigned_requests() to authenticated;
grant execute on function public.student_reject_and_rebook(uuid,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.request_consultation_cancellation(uuid,text) to authenticated;
grant execute on function public.respond_to_consultation_cancellation(uuid,boolean) to authenticated;
grant execute on function public.consultant_resolve_schedule_conflict(uuid,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.find_eligible_consultants_for_slot(text[],timestamptz,timestamptz) to authenticated;

