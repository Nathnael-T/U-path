-- Require a current consultant role for schedule requests, and keep each
-- active appointment's stored time-zone label bound to its approved hours.

create or replace function public.submit_consultant_schedule_change(p_proposed_schedule jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare profile_revision bigint; new_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Active consultant access is required.';
  end if;
  perform 1 from public.user_roles role_row
  where role_row.user_id=auth.uid() and role_row.role='consultant'::public.app_role
  for share;
  if not found then
    raise exception 'Active consultant access is required.';
  end if;
  if not public.consultation_schedule_is_valid(p_proposed_schedule) then
    raise exception 'The proposed schedule is invalid.';
  end if;
  select schedule_revision into profile_revision
  from public.consultant_profiles
  where user_id=auth.uid() and active
  for update;
  if not found then raise exception 'Active consultant access is required.'; end if;
  insert into public.consultant_schedule_change_requests (consultant_id, proposed_schedule, base_schedule_revision)
  values (auth.uid(), p_proposed_schedule, profile_revision) returning id into new_id;
  insert into public.in_app_notifications (recipient_user_id, event_key, event_type, payload)
  select role_row.user_id, 'schedule-change-submitted:' || new_id::text || ':' || role_row.user_id::text,
    'schedule_change_submitted', jsonb_build_object('schedule_change_request_id', new_id)
  from public.user_roles role_row where role_row.role = 'admin'::public.app_role;
  return new_id;
end;
$$;

create function public.enforce_consultation_session_schedule_time_zone()
returns trigger language plpgsql security definer set search_path = '' as $$
declare subject_ids text[]; excluded_session_id uuid;
begin
  if new.status not in ('scheduled','awaiting_consultant','awaiting_student') then
    return new;
  end if;

  select array_agg(request_subject.subject_id order by request_subject.subject_id)
    into subject_ids
  from public.consultation_request_subjects request_subject
  where request_subject.request_id=new.consultation_request_id;

  excluded_session_id:=coalesce(new.rescheduled_from,new.id);
  if not public.consultation_slot_is_valid(
    new.assigned_consultant_id,new.starts_at,new.ends_at,subject_ids,excluded_session_id
  ) then
    raise exception 'The consultant, subject, schedule, or appointment time is no longer valid.';
  end if;

  if not exists (
    select 1
    from public.consultant_working_hours working_hour
    where working_hour.consultant_id=new.assigned_consultant_id
      and working_hour.time_zone=new.time_zone
      and extract(isodow from new.starts_at at time zone working_hour.time_zone)=working_hour.iso_weekday
      and new.starts_at at time zone working_hour.time_zone >=
        (new.starts_at at time zone working_hour.time_zone)::date+working_hour.starts_local
      and new.ends_at at time zone working_hour.time_zone <=
        (new.starts_at at time zone working_hour.time_zone)::date+working_hour.ends_local
  ) then
    raise exception 'Appointment time zone must match the approved consultant schedule.';
  end if;
  return new;
end;
$$;

create trigger consultation_sessions_validate_schedule_time_zone
before insert or update of assigned_consultant_id,starts_at,ends_at,time_zone,status
on public.consultation_sessions
for each row execute function public.enforce_consultation_session_schedule_time_zone();

revoke all on function public.enforce_consultation_session_schedule_time_zone() from public,anon,authenticated;
