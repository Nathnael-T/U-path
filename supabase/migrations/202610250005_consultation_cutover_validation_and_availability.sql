-- Cutover foundation: expose bounded, eligible slots and close the remaining
-- validation gap in the legacy admin RPCs while existing callers are retired.

create or replace function public.admin_schedule_consultation_session(
  p_consultation_request_id uuid,
  p_assigned_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_time_zone text,
  p_meeting_url text default null,
  p_location text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare request_status public.consultation_request_status; subjects text[]; new_session_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_assigned_consultant_id is null then raise exception 'Choose an active consultant.'; end if;
  select status into request_status from public.consultation_requests where id=p_consultation_request_id for update;
  if not found or request_status not in ('new'::public.consultation_request_status,'under_review'::public.consultation_request_status) then
    raise exception 'Only an open consultation request can be scheduled.';
  end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then
    raise exception 'Choose a valid IANA time zone.';
  end if;
  if p_meeting_url is not null and (char_length(btrim(p_meeting_url)) not between 9 and 2000 or btrim(p_meeting_url) !~* '^https://') then
    raise exception 'Meeting links must use HTTPS.';
  end if;
  if p_location is not null and char_length(btrim(p_location)) not between 1 and 500 then raise exception 'The location is too long.'; end if;
  select array_agg(subject_id order by subject_id) into subjects from public.consultation_request_subjects where request_id=p_consultation_request_id;
  perform pg_advisory_xact_lock(hashtextextended(p_assigned_consultant_id::text,321));
  if not public.consultation_slot_is_valid(p_assigned_consultant_id,p_starts_at,p_ends_at,subjects) then
    raise exception 'The consultant, subject, schedule, or requested time is unavailable.';
  end if;
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,starts_at,ends_at,time_zone,meeting_url,location)
    values(p_consultation_request_id,p_assigned_consultant_id,p_starts_at,p_ends_at,p_time_zone,nullif(btrim(p_meeting_url),''),nullif(btrim(p_location),''))
    returning id into new_session_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,new_status)
    values(new_session_id,auth.uid(),'scheduled','scheduled');
  return new_session_id;
end;
$$;

create or replace function public.admin_reschedule_consultation_session(
  p_session_id uuid,
  p_assigned_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_time_zone text,
  p_meeting_url text default null,
  p_location text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old_session public.consultation_sessions%rowtype; subjects text[]; new_session_id uuid; consultant_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  select * into old_session from public.consultation_sessions where id=p_session_id for update;
  if not found or old_session.status<>'scheduled' then raise exception 'Only a scheduled session can be rescheduled.'; end if;
  if p_assigned_consultant_id is null then raise exception 'Choose an active consultant.'; end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then
    raise exception 'Choose a valid IANA time zone.';
  end if;
  if p_meeting_url is not null and (char_length(btrim(p_meeting_url)) not between 9 and 2000 or btrim(p_meeting_url) !~* '^https://') then
    raise exception 'Meeting links must use HTTPS.';
  end if;
  if p_location is not null and char_length(btrim(p_location)) not between 1 and 500 then raise exception 'The location is too long.'; end if;
  select array_agg(subject_id order by subject_id) into subjects from public.consultation_request_subjects where request_id=old_session.consultation_request_id;
  for consultant_id in select distinct locked_id from unnest(array[old_session.assigned_consultant_id,p_assigned_consultant_id]) as locks(locked_id) order by locked_id loop
    perform pg_advisory_xact_lock(hashtextextended(consultant_id::text,321));
  end loop;
  if not public.consultation_slot_is_valid(p_assigned_consultant_id,p_starts_at,p_ends_at,subjects,old_session.id) then
    raise exception 'The consultant, subject, schedule, or requested time is unavailable.';
  end if;
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,meeting_url,location)
    values(old_session.consultation_request_id,p_assigned_consultant_id,old_session.id,p_starts_at,p_ends_at,p_time_zone,nullif(btrim(p_meeting_url),''),nullif(btrim(p_location),''))
    returning id into new_session_id;
  update public.consultation_sessions set status='rescheduled' where id=old_session.id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
    values(old_session.id,auth.uid(),'rescheduled','scheduled','rescheduled',new_session_id),
      (new_session_id,auth.uid(),'rescheduled',null,'scheduled',old_session.id);
  return new_session_id;
end;
$$;

-- Return only times the student can currently book. The candidate horizon is
-- capped by booking settings and slots are rounded to 15-minute boundaries.
create function public.list_consultation_availability(
  p_subject_ids text[], p_from timestamptz, p_through timestamptz, p_duration_minutes integer default 60
)
returns table(consultant_id uuid, display_name text, starts_at timestamptz, ends_at timestamptz, time_zone text)
language plpgsql stable security definer set search_path = '' as $$
declare earliest timestamptz; latest timestamptz; step_start timestamptz;
begin
  if auth.uid() is null or not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then
    raise exception 'Student access is required.';
  end if;
  if p_subject_ids is null or cardinality(p_subject_ids)=0 or array_position(p_subject_ids,null) is not null
    or cardinality(p_subject_ids)<>(select count(distinct value) from unnest(p_subject_ids) as subjects(value))
    or p_from is null or p_through is null or p_duration_minutes is null
    or p_duration_minutes not between 15 and 180 or p_duration_minutes%15<>0 or p_through<=p_from then
    raise exception 'Choose subjects and a valid availability range and duration.';
  end if;
  select greatest(p_from,now()+s.minimum_notice),least(p_through,now()+make_interval(days=>s.booking_window_days))
    into earliest,latest from public.consultation_booking_settings s where singleton;
  if earliest is null or latest<=earliest or latest-p_from>interval '31 days' then return; end if;
  step_start:=to_timestamp(ceil(extract(epoch from earliest)/900)*900);
  return query
  select p.user_id,p.full_name,candidate.slot_at,candidate.slot_at+make_interval(mins=>p_duration_minutes),h.time_zone
  from generate_series(step_start,latest-make_interval(mins=>p_duration_minutes),interval '15 minutes') candidate(slot_at)
  join public.consultant_profiles p on p.active
  join public.consultant_working_hours h on h.consultant_id=p.user_id
  where public.consultation_slot_is_valid(p.user_id,candidate.slot_at,candidate.slot_at+make_interval(mins=>p_duration_minutes),p_subject_ids)
    and extract(isodow from candidate.slot_at at time zone h.time_zone)=h.iso_weekday
    and candidate.slot_at at time zone h.time_zone >= (candidate.slot_at at time zone h.time_zone)::date+h.starts_local
    and (candidate.slot_at+make_interval(mins=>p_duration_minutes)) at time zone h.time_zone <= (candidate.slot_at at time zone h.time_zone)::date+h.ends_local
  order by candidate.slot_at,p.full_name;
end;
$$;
revoke all on function public.list_consultation_availability(text[],timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.list_consultation_availability(text[],timestamptz,timestamptz,integer) to authenticated;

-- Allow consultants to propose a new time for both pending bookings and
-- already-confirmed sessions. A confirmed session remains intact as history;
-- the linked proposal becomes active only after the student accepts it.
create or replace function public.consultant_decide_booking(
  p_session_id uuid,p_decision text,p_proposed_starts_at timestamptz default null,
  p_proposed_ends_at timestamptz default null,p_time_zone text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare current_session public.consultation_sessions%rowtype; subjects text[]; student_id uuid; new_id uuid;
begin
  if not exists(select 1 from public.user_roles r join public.consultant_profiles p on p.user_id=r.user_id
    where r.user_id=auth.uid() and r.role='consultant'::public.app_role and p.active) then
    raise exception 'Active consultant access is required.';
  end if;
  select * into current_session from public.consultation_sessions
    where id=p_session_id and assigned_consultant_id=auth.uid() for update;
  if not found then raise exception 'This appointment is unavailable.'; end if;
  if p_decision='propose' then
    if current_session.status not in ('awaiting_consultant','scheduled') then raise exception 'This appointment cannot be rescheduled in its current state.'; end if;
    if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then
      raise exception 'Choose a valid IANA time zone.';
    end if;
    select array_agg(subject_id order by subject_id) into subjects from public.consultation_request_subjects where request_id=current_session.consultation_request_id;
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
    if not public.consultation_slot_is_valid(auth.uid(),p_proposed_starts_at,p_proposed_ends_at,subjects,current_session.id) then
      raise exception 'The proposed time is no longer available.';
    end if;
    select user_id into student_id from public.consultation_requests where id=current_session.consultation_request_id;
    update public.consultation_sessions set status='rescheduled',consultant_responded_at=coalesce(consultant_responded_at,now()) where id=current_session.id;
    insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
      values(current_session.consultation_request_id,auth.uid(),current_session.id,p_proposed_starts_at,p_proposed_ends_at,p_time_zone,'awaiting_student') returning id into new_id;
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
      values(current_session.id,auth.uid(),'reschedule_proposed',current_session.status,'rescheduled',new_id),
        (new_id,auth.uid(),'reschedule_proposed',null,'awaiting_student',current_session.id);
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
      values(student_id,'reschedule-proposed:'||new_id::text,'reschedule_proposed',current_session.consultation_request_id,new_id,jsonb_build_object('session_id',new_id))
      on conflict(event_key) do nothing;
    return new_id;
  end if;
  if p_decision not in ('accept','decline') or current_session.status<>'awaiting_consultant' then
    raise exception 'Choose a valid decision for a booking awaiting your response.';
  end if;
  select array_agg(subject_id order by subject_id) into subjects from public.consultation_request_subjects where request_id=current_session.consultation_request_id;
  if p_decision='accept' then
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
    if not public.consultation_slot_is_valid(auth.uid(),current_session.starts_at,current_session.ends_at,subjects,current_session.id) then
      raise exception 'The consultant, subject, schedule, or requested time is no longer available.';
    end if;
  end if;
  select user_id into student_id from public.consultation_requests where id=current_session.consultation_request_id;
  update public.consultation_sessions set status=case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end,
    consultant_responded_at=coalesce(consultant_responded_at,now()) where id=current_session.id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
    values(current_session.id,auth.uid(),'consultant_decision','awaiting_consultant',case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(student_id,'consultant-decision:'||current_session.id::text,'consultant_decision',current_session.consultation_request_id,current_session.id,jsonb_build_object('decision',p_decision))
    on conflict(event_key) do nothing;
  return current_session.id;
end;
$$;
revoke all on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) from public,anon;
grant execute on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) to authenticated;

create function public.admin_classify_consultation_request(p_request_id uuid,p_subject_ids text[])
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_request_id is null or not exists(select 1 from public.consultation_requests r where r.id=p_request_id for update) then
    raise exception 'The consultation request was not found.';
  end if;
  if p_subject_ids is null or cardinality(p_subject_ids)=0 or array_position(p_subject_ids,null) is not null
    or cardinality(p_subject_ids)<>(select count(distinct value) from unnest(p_subject_ids) as subjects(value))
    or exists(select 1 from unnest(p_subject_ids) as input(value)
      left join public.consultation_subjects catalog on catalog.id=input.value and catalog.active where catalog.id is null) then
    raise exception 'Choose one or more active consultation subjects.';
  end if;
  delete from public.consultation_request_subjects where request_id=p_request_id;
  insert into public.consultation_request_subjects(request_id,subject_id)
    select p_request_id,value from unnest(p_subject_ids) as subjects(value);
  return true;
end;
$$;
revoke all on function public.admin_classify_consultation_request(uuid,text[]) from public,anon;
grant execute on function public.admin_classify_consultation_request(uuid,text[]) to authenticated;

create function public.consultant_complete_consultation_session(p_session_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare session_row public.consultation_sessions%rowtype; request_owner uuid;
begin
  if not exists(select 1 from public.user_roles r join public.consultant_profiles p on p.user_id=r.user_id
    where r.user_id=auth.uid() and r.role='consultant'::public.app_role and p.active) then
    raise exception 'Active consultant access is required.';
  end if;
  select * into session_row from public.consultation_sessions
    where id=p_session_id and assigned_consultant_id=auth.uid() for update;
  if not found or session_row.status<>'scheduled' then raise exception 'Only your scheduled appointment can be completed.'; end if;
  if session_row.ends_at is null or session_row.ends_at>now() then raise exception 'An appointment can be completed only after its scheduled end.'; end if;
  select user_id into request_owner from public.consultation_requests where id=session_row.consultation_request_id;
  update public.consultation_sessions set status='completed' where id=session_row.id and status='scheduled';
  if not found then raise exception 'The appointment status changed before completion.'; end if;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
    values(session_row.id,auth.uid(),'status_changed','scheduled','completed');
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(request_owner,'consultant-completed:'||session_row.id::text,'appointment_completed',session_row.consultation_request_id,session_row.id,jsonb_build_object('session_id',session_row.id))
    on conflict(event_key) do nothing;
  return true;
end;
$$;
revoke all on function public.consultant_complete_consultation_session(uuid) from public,anon;
grant execute on function public.consultant_complete_consultation_session(uuid) to authenticated;

-- Session audit history is visible only to an appointment participant or admin.
create policy "Participants can read consultation session events"
  on public.consultation_session_events for select to authenticated using (
    public.is_admin()
    or exists(select 1 from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
      where s.id=session_id and r.user_id=(select auth.uid())
        and exists(select 1 from public.user_roles role_row where role_row.user_id=(select auth.uid()) and role_row.role='student'::public.app_role))
    or exists(select 1 from public.consultation_sessions s where s.id=session_id and s.assigned_consultant_id=(select auth.uid())
      and exists(select 1 from public.user_roles role_row join public.consultant_profiles p on p.user_id=role_row.user_id
        where role_row.user_id=(select auth.uid()) and role_row.role='consultant'::public.app_role and p.active))
  );

create policy "Assigned active consultants can read their requests"
  on public.consultation_requests for select to authenticated using (
    exists(select 1 from public.user_roles role_row join public.consultant_profiles profile on profile.user_id=role_row.user_id
      where role_row.user_id=(select auth.uid()) and role_row.role='consultant'::public.app_role and profile.active)
    and exists(select 1 from public.consultation_sessions session_row
      where session_row.consultation_request_id=id and session_row.assigned_consultant_id=(select auth.uid()))
  );

drop policy if exists "Assigned consultants can read their sessions" on public.consultation_sessions;
create policy "Assigned active consultants can read their sessions"
  on public.consultation_sessions for select to authenticated using (
    assigned_consultant_id=(select auth.uid()) and exists(
      select 1 from public.user_roles role_row join public.consultant_profiles profile on profile.user_id=role_row.user_id
      where role_row.user_id=(select auth.uid()) and role_row.role='consultant'::public.app_role and profile.active)
  );
