-- On an update, exclude the session being validated from the overlap query.
-- Keep excluding the reschedule source during inserts so it remains in history
-- until the replacement is accepted through its authorized workflow.
create or replace function public.enforce_consultation_session_schedule_time_zone()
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

  if tg_op='INSERT' then
    excluded_session_id:=new.rescheduled_from;
  else
    excluded_session_id:=new.id;
  end if;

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

revoke all on function public.enforce_consultation_session_schedule_time_zone() from public,anon,authenticated;
