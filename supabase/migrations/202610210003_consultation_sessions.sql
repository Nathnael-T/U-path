-- Consultation request status and scheduled-session status are separate.
-- A request may have multiple sessions (for example, follow-ups); rescheduling
-- retains the old row and creates a replacement linked by rescheduled_from.

create type public.consultation_session_status as enum (
  'scheduled', 'completed', 'cancelled', 'rescheduled'
);

create table public.consultation_sessions (
  id uuid primary key default gen_random_uuid(),
  consultation_request_id uuid not null
    references public.consultation_requests(id) on delete cascade,
  assigned_consultant_id uuid not null
    references auth.users(id) on delete restrict,
  rescheduled_from uuid unique
    references public.consultation_sessions(id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes integer generated always as
    ((extract(epoch from (ends_at - starts_at)) / 60)::integer) stored,
  time_zone text not null check (char_length(time_zone) between 1 and 100),
  meeting_url text check (meeting_url is null or char_length(meeting_url) between 9 and 2000),
  location text check (location is null or char_length(location) between 1 and 500),
  status public.consultation_session_status not null default 'scheduled',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (duration_minutes > 0 and ends_at = starts_at + make_interval(mins => duration_minutes)),
  check (meeting_url is null or meeting_url ~* '^https://')
);

create index consultation_sessions_request_idx
  on public.consultation_sessions (consultation_request_id, starts_at);
create index consultation_sessions_consultant_start_idx
  on public.consultation_sessions (assigned_consultant_id, starts_at)
  where status = 'scheduled';

create table public.consultation_session_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null
    references public.consultation_sessions(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  event_type text not null check (event_type in ('scheduled', 'status_changed', 'rescheduled')),
  previous_status public.consultation_session_status,
  new_status public.consultation_session_status not null,
  related_session_id uuid references public.consultation_sessions(id) on delete set null,
  occurred_at timestamptz not null default now()
);

create index consultation_session_events_session_idx
  on public.consultation_session_events (session_id, occurred_at);

alter table public.consultation_sessions enable row level security;
alter table public.consultation_session_events enable row level security;

revoke all on public.consultation_sessions from public, anon, authenticated, service_role;
grant select on public.consultation_sessions to authenticated;
revoke all on public.consultation_session_events from public, anon, authenticated, service_role;
grant select on public.consultation_session_events to authenticated;

create policy "Admins can read consultation sessions"
  on public.consultation_sessions for select
  to authenticated
  using (public.is_admin());

create policy "Assigned consultants can read their sessions"
  on public.consultation_sessions for select
  to authenticated
  using (
    assigned_consultant_id = (select auth.uid())
    and exists (
      select 1 from public.user_roles as role_row
      where role_row.user_id = (select auth.uid())
        and role_row.role = 'consultant'::public.app_role
    )
  );

create policy "Students can read sessions for their own requests"
  on public.consultation_sessions for select
  to authenticated
  using (
    exists (
      select 1 from public.user_roles as role_row
      where role_row.user_id = (select auth.uid())
        and role_row.role = 'student'::public.app_role
    )
    and exists (
      select 1 from public.consultation_requests as request_row
      where request_row.id = consultation_request_id
        and request_row.user_id = (select auth.uid())
    )
  );

create policy "Admins can read consultation session audit events"
  on public.consultation_session_events for select
  to authenticated
  using (public.is_admin());

create function public.set_consultation_session_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger consultation_sessions_set_updated_at
before update on public.consultation_sessions
for each row execute function public.set_consultation_session_updated_at();

-- Creation is admin-only. All writes are performed by these trusted functions;
-- authenticated clients receive SELECT only, and no service-role access is needed.
create function public.admin_schedule_consultation_session(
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
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_consultation_request_id is null or not exists (
    select 1 from public.consultation_requests as request_row
    where request_row.id = p_consultation_request_id
  ) then
    raise exception 'The consultation request was not found.';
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

  -- Serialize schedule attempts for this consultant before checking conflicts.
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

-- Rescheduling preserves the original session and atomically creates a linked
-- replacement. A source session can have only one replacement.
create function public.admin_reschedule_consultation_session(
  p_session_id uuid,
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
  old_session public.consultation_sessions%rowtype;
  new_session_id uuid;
  consultant_lock record;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  select * into old_session from public.consultation_sessions
  where id = p_session_id for update;
  if not found or old_session.status <> 'scheduled' then
    raise exception 'Only a scheduled session can be rescheduled.';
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

  -- Lock consultant IDs in a stable order to avoid cross-consultant deadlocks.
  for consultant_lock in
    select distinct consultant_id
    from unnest(array[old_session.assigned_consultant_id, p_assigned_consultant_id]) as consultants(consultant_id)
    order by consultant_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(consultant_lock.consultant_id::text, 321));
  end loop;

  if exists (
    select 1 from public.consultation_sessions as session_row
    where session_row.assigned_consultant_id = p_assigned_consultant_id
      and session_row.status = 'scheduled'
      and session_row.id <> old_session.id
      and session_row.starts_at < p_ends_at
      and session_row.ends_at > p_starts_at
  ) then
    raise exception 'The consultant already has an overlapping scheduled session.';
  end if;

  insert into public.consultation_sessions (
    consultation_request_id, assigned_consultant_id, rescheduled_from,
    starts_at, ends_at, time_zone, meeting_url, location
  ) values (
    old_session.consultation_request_id, p_assigned_consultant_id, old_session.id,
    p_starts_at, p_ends_at, p_time_zone, nullif(btrim(p_meeting_url), ''),
    nullif(btrim(p_location), '')
  ) returning id into new_session_id;

  update public.consultation_sessions set status = 'rescheduled'
  where id = old_session.id;

  insert into public.consultation_session_events (
    session_id, actor_user_id, event_type, previous_status, new_status, related_session_id
  ) values
    (old_session.id, auth.uid(), 'rescheduled', 'scheduled', 'rescheduled', new_session_id),
    (new_session_id, auth.uid(), 'rescheduled', null, 'scheduled', old_session.id);
  return new_session_id;
end;
$$;

create function public.admin_update_consultation_session_status(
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
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_new_status is null or p_new_status not in ('completed', 'cancelled') then
    raise exception 'Choose completed or cancelled; use the reschedule action to change a time.';
  end if;

  select status into old_status from public.consultation_sessions
  where id = p_session_id for update;
  if not found or old_status <> 'scheduled' then
    raise exception 'Only a scheduled session can be completed or cancelled.';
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

revoke all on function public.set_consultation_session_updated_at() from public, anon, authenticated, service_role;
revoke all on function public.admin_schedule_consultation_session(uuid, uuid, timestamptz, timestamptz, text, text, text) from public, anon, service_role;
revoke all on function public.admin_reschedule_consultation_session(uuid, uuid, timestamptz, timestamptz, text, text, text) from public, anon, service_role;
revoke all on function public.admin_update_consultation_session_status(uuid, public.consultation_session_status) from public, anon, service_role;
grant execute on function public.admin_schedule_consultation_session(uuid, uuid, timestamptz, timestamptz, text, text, text) to authenticated;
grant execute on function public.admin_reschedule_consultation_session(uuid, uuid, timestamptz, timestamptz, text, text, text) to authenticated;
grant execute on function public.admin_update_consultation_session_status(uuid, public.consultation_session_status) to authenticated;
