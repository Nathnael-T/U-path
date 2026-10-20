-- Tighten initial scheduling eligibility and prevent premature completion.
-- CREATE OR REPLACE preserves the existing function owners and ACLs.

create or replace function public.admin_schedule_consultation_session(
  p_consultation_request_id uuid,
  p_assigned_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_time_zone text,
  p_meeting_url text default null,
  p_location text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_session_id uuid;
  request_status public.consultation_request_status;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;

  -- Lock the request through insertion. Normal status UPDATEs acquire a
  -- conflicting row lock, so eligibility and status changes are serialized.
  select request_row.status into request_status
  from public.consultation_requests as request_row
  where request_row.id = p_consultation_request_id
  for update;
  if not found then raise exception 'The consultation request was not found.'; end if;
  if request_status not in (
    'new'::public.consultation_request_status,
    'under_review'::public.consultation_request_status
  ) then
    raise exception 'Only new or under-review consultation requests can be scheduled.';
  end if;

  if p_assigned_consultant_id is null then raise exception 'Choose an active consultant.'; end if;
  perform 1 from public.user_roles as role_row
  where role_row.user_id = p_assigned_consultant_id
    and role_row.role = 'consultant'::public.app_role
  for share;
  if not found then raise exception 'The assigned account does not have the consultant role.'; end if;
  if p_starts_at is null or p_ends_at is null or p_starts_at <= now()
    or p_ends_at <= p_starts_at
    or mod(extract(epoch from (p_ends_at - p_starts_at)), 60) <> 0 then
    raise exception 'Choose a future start time and a positive whole-minute duration.';
  end if;
  if p_time_zone is null or char_length(p_time_zone) not between 1 and 100
    or (p_time_zone not in ('UTC', 'Etc/UTC') and position('/' in p_time_zone) = 0)
    or not exists (select 1 from pg_catalog.pg_timezone_names as zone where zone.name = p_time_zone) then
    raise exception 'Choose a valid IANA time zone or UTC.';
  end if;
  if p_meeting_url is not null and (char_length(btrim(p_meeting_url)) not between 9 and 2000
    or btrim(p_meeting_url) !~* '^https://') then
    raise exception 'Meeting links must use HTTPS.';
  end if;
  if p_location is not null and char_length(btrim(p_location)) not between 1 and 500 then
    raise exception 'The location is too long.';
  end if;

  -- Keep the same transaction-level lock used by rescheduling.
  perform pg_advisory_xact_lock(hashtextextended(p_assigned_consultant_id::text, 321));
  if exists (
    select 1 from public.consultation_sessions as session_row
    where session_row.assigned_consultant_id = p_assigned_consultant_id
      and session_row.status = 'scheduled'
      and session_row.starts_at < p_ends_at
      and session_row.ends_at > p_starts_at
  ) then
    raise exception 'The consultant already has an overlapping scheduled session.';
  end if;

  insert into public.consultation_sessions (
    consultation_request_id, assigned_consultant_id, starts_at, ends_at,
    time_zone, meeting_url, location
  ) values (
    p_consultation_request_id, p_assigned_consultant_id, p_starts_at, p_ends_at,
    p_time_zone, nullif(btrim(p_meeting_url), ''), nullif(btrim(p_location), '')
  ) returning id into new_session_id;

  insert into public.consultation_session_events (
    session_id, actor_user_id, event_type, new_status
  ) values (new_session_id, auth.uid(), 'scheduled', 'scheduled');
  return new_session_id;
end;
$$;

create or replace function public.admin_update_consultation_session_status(
  p_session_id uuid,
  p_new_status public.consultation_session_status
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_status public.consultation_session_status;
  session_ends_at timestamptz;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_new_status is null or p_new_status not in ('completed', 'cancelled') then
    raise exception 'Choose completed or cancelled; use the reschedule action to change a time.';
  end if;

  select status, ends_at into old_status, session_ends_at
  from public.consultation_sessions
  where id = p_session_id for update;
  if not found or old_status <> 'scheduled' then
    raise exception 'Only a scheduled session can be completed or cancelled.';
  end if;
  if p_new_status = 'completed' and session_ends_at > pg_catalog.now() then
    raise exception 'A session cannot be completed before its scheduled end time.';
  end if;

  update public.consultation_sessions set status = p_new_status
  where id = p_session_id and status = 'scheduled';
  if not found then raise exception 'The session status changed; reload and try again.'; end if;

  insert into public.consultation_session_events (
    session_id, actor_user_id, event_type, previous_status, new_status
  ) values (p_session_id, auth.uid(), 'status_changed', old_status, p_new_status);
  return true;
end;
$$;
