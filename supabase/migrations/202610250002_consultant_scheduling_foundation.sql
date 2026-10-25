-- Consultant scheduling, booking, audit, and in-app notification foundation.
-- Existing application fields and invitation activation remain in place.

alter table public.consultant_applications add column age smallint
  check (age is null or age between 18 and 120);

create table public.consultation_subjects (
  id text primary key check (id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  name text not null check (char_length(name) between 1 and 120),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
insert into public.consultation_subjects (id, name, sort_order) values
  ('college-planning', 'College planning', 10),
  ('college-research', 'College research', 20),
  ('common-app', 'Common App', 30),
  ('essays', 'Application essays', 40),
  ('financial-aid', 'Financial aid and scholarships', 50),
  ('sat-reading-writing', 'SAT Reading and Writing', 60),
  ('sat-math', 'SAT Math', 70),
  ('opportunities', 'Opportunities', 80)
on conflict (id) do nothing;

create table public.consultant_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  application_id uuid not null unique references public.consultant_applications(id) on delete restrict,
  full_name text not null check (char_length(full_name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 320),
  phone_number text not null check (char_length(phone_number) between 3 and 40),
  age smallint check (age is null or age between 18 and 120),
  schedule_revision bigint not null default 0 check (schedule_revision >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.consultant_subjects (
  consultant_id uuid not null references public.consultant_profiles(user_id) on delete cascade,
  subject_id text not null references public.consultation_subjects(id) on delete restrict,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  primary key (consultant_id, subject_id)
);

create table public.consultant_working_hours (
  id uuid primary key default gen_random_uuid(),
  consultant_id uuid not null references public.consultant_profiles(user_id) on delete cascade,
  iso_weekday smallint not null check (iso_weekday between 1 and 7),
  starts_local time not null,
  ends_local time not null,
  time_zone text not null check (char_length(time_zone) between 1 and 100),
  check (ends_local > starts_local),
  unique (consultant_id, iso_weekday, starts_local, ends_local)
);
create index consultant_working_hours_owner_idx on public.consultant_working_hours (consultant_id, iso_weekday, starts_local);

create table public.consultant_schedule_change_requests (
  id uuid primary key default gen_random_uuid(),
  consultant_id uuid not null references public.consultant_profiles(user_id) on delete cascade,
  proposed_schedule jsonb not null check (jsonb_typeof(proposed_schedule) = 'array' and jsonb_array_length(proposed_schedule) <= 21),
  base_schedule_revision bigint not null check (base_schedule_revision >= 0),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'stale')),
  rejection_reason text check (rejection_reason is null or char_length(rejection_reason) <= 2000),
  requested_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  check ((status = 'pending' and reviewed_by is null and reviewed_at is null)
    or (status <> 'pending' and reviewed_at is not null)),
  check (status = 'rejected' or rejection_reason is null)
);
create unique index consultant_schedule_one_pending_idx on public.consultant_schedule_change_requests (consultant_id) where status = 'pending';
create index consultant_schedule_requests_review_idx on public.consultant_schedule_change_requests (status, requested_at);

create table public.consultant_schedule_history (
  id uuid primary key default gen_random_uuid(),
  consultant_id uuid not null references public.consultant_profiles(user_id) on delete cascade,
  request_id uuid references public.consultant_schedule_change_requests(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('approved', 'rejected', 'stale', 'initial_import')),
  previous_schedule jsonb not null,
  next_schedule jsonb not null,
  reason text,
  occurred_at timestamptz not null default now()
);

create table public.consultation_booking_settings (
  singleton boolean primary key default true check (singleton),
  booking_window_days integer not null default 30 check (booking_window_days between 1 and 90),
  minimum_notice interval not null default interval '12 hours' check (minimum_notice >= interval '0'),
  break_minutes integer not null default 15 check (break_minutes between 0 and 120),
  updated_at timestamptz not null default now()
);
insert into public.consultation_booking_settings (singleton) values (true) on conflict do nothing;

alter table public.consultation_requests
  add column workflow_status text not null default 'legacy',
  add column contact_detail text check (contact_detail is null or char_length(contact_detail) between 2 and 320),
  add constraint consultation_requests_workflow_status_check check (workflow_status in
    ('legacy', 'awaiting_consultant', 'awaiting_student', 'confirmed', 'declined', 'cancellation_requested', 'cancelled', 'completed', 'schedule_conflict'));
alter table public.consultation_sessions
  add column assigned_at timestamptz not null default now(),
  add column consultant_responded_at timestamptz;
create table public.consultation_request_subjects (
  request_id uuid not null references public.consultation_requests(id) on delete cascade,
  subject_id text not null references public.consultation_subjects(id) on delete restrict,
  primary key (request_id, subject_id)
);
create table public.consultation_schedule_conflicts (
  id uuid primary key default gen_random_uuid(),
  consultant_id uuid not null references public.consultant_profiles(user_id) on delete restrict,
  session_id uuid not null references public.consultation_sessions(id) on delete restrict,
  schedule_change_request_id uuid not null references public.consultant_schedule_change_requests(id) on delete restrict,
  status text not null default 'needs_replacement' check (status in ('needs_replacement', 'resolved', 'cancelled')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (session_id, schedule_change_request_id)
);
create index consultation_schedule_conflicts_queue_idx on public.consultation_schedule_conflicts (consultant_id, status, created_at);

create table public.in_app_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null unique,
  event_type text not null check (event_type in (
    'booking_submitted', 'consultant_decision', 'reschedule_proposed', 'student_response',
    'booking_confirmed', 'cancellation', 'schedule_conflict', 'schedule_change_submitted',
    'schedule_change_decision', 'application_decision', 'invitation_status')),
  request_id uuid references public.consultation_requests(id) on delete cascade,
  session_id uuid references public.consultation_sessions(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index in_app_notifications_recipient_unread_idx on public.in_app_notifications (recipient_user_id, created_at desc) where read_at is null;
create index in_app_notifications_request_idx on public.in_app_notifications (request_id, created_at desc);

alter table public.consultation_session_events drop constraint if exists consultation_session_events_event_type_check;
alter table public.consultation_session_events add constraint consultation_session_events_event_type_check
  check (event_type in ('scheduled', 'status_changed', 'rescheduled', 'booking_submitted', 'consultant_decision', 'reschedule_proposed', 'student_response', 'cancellation_requested', 'schedule_conflict'));
create index consultation_sessions_workflow_idx on public.consultation_sessions (assigned_consultant_id, status, created_at);

-- Covers both the new consultant-led RPCs and the retained admin scheduling
-- RPCs, so overlapping requests cannot bypass the transaction lock checks.
create function public.enforce_consultation_session_spacing()
returns trigger language plpgsql security definer set search_path = '' as $$
declare break_value integer;
begin
  if new.status not in ('scheduled','awaiting_consultant','awaiting_student') then return new; end if;
  select break_minutes into break_value from public.consultation_booking_settings where singleton;
  if exists(select 1 from public.consultation_sessions s
    where s.assigned_consultant_id=new.assigned_consultant_id
      and s.status in ('scheduled','awaiting_consultant','awaiting_student')
      and s.id<>new.id and (new.rescheduled_from is null or s.id<>new.rescheduled_from)
      and s.starts_at < new.ends_at+make_interval(mins=>break_value)
      and s.ends_at+make_interval(mins=>break_value)>new.starts_at) then
    raise exception 'The consultant already has an overlapping appointment or required break.';
  end if;
  return new;
end;
$$;
create trigger consultation_sessions_enforce_spacing before insert or update of assigned_consultant_id,starts_at,ends_at,status
on public.consultation_sessions for each row execute function public.enforce_consultation_session_spacing();

-- Successful invitation activation already updates invitation status within the
-- protected complete_consultant_invitation transaction. This trigger attaches
-- the approved application without changing that RPC or weakening its checks.
create function public.provision_consultant_profile_from_invitation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare app public.consultant_applications%rowtype;
begin
  if new.status = 'accepted' and old.status is distinct from 'accepted' then
    select application.* into app from public.consultant_applications application
    where application.id = new.application_id and application.status = 'approved';
    if not found then raise exception 'An approved application is required to provision a consultant profile.'; end if;
    insert into public.consultant_profiles (user_id, application_id, full_name, email, phone_number, age)
    values (new.invited_user_id, app.id, app.full_name, app.email, app.phone_number, app.age)
    on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;
create trigger consultant_invitation_provision_profile
after update of status on public.consultant_invitations
for each row execute function public.provision_consultant_profile_from_invitation();

-- Existing activated invitees predate the provisioning trigger. Backfill only
-- accepted invitations whose consultant role and verified email still match.
insert into public.consultant_profiles (user_id,application_id,full_name,email,phone_number,age)
select invitation.invited_user_id,application.id,application.full_name,application.email,application.phone_number,application.age
from public.consultant_invitations invitation
join public.consultant_applications application on application.id=invitation.application_id and application.status='approved'
join public.user_roles role_row on role_row.user_id=invitation.invited_user_id and role_row.role='consultant'::public.app_role
join auth.users auth_user on auth_user.id=invitation.invited_user_id
where invitation.status='accepted' and lower(auth_user.email)=application.normalized_email
  and auth_user.email_confirmed_at is not null
on conflict (user_id) do nothing;

create function public.consultation_schedule_is_valid(p_schedule jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare item jsonb; weekday_value integer; start_value time; end_value time; zone_value text;
begin
  if p_schedule is null or jsonb_typeof(p_schedule) <> 'array' or jsonb_array_length(p_schedule) > 21 then return false; end if;
  for item in select value from jsonb_array_elements(p_schedule) loop
    if jsonb_typeof(item) <> 'object'
      or (item - 'iso_weekday' - 'starts_local' - 'ends_local' - 'time_zone') <> '{}'::jsonb
      or not (item ?& array['iso_weekday','starts_local','ends_local','time_zone']) then return false; end if;
    begin
      weekday_value := (item->>'iso_weekday')::integer;
      start_value := (item->>'starts_local')::time;
      end_value := (item->>'ends_local')::time;
      zone_value := item->>'time_zone';
    exception when others then return false; end;
    if weekday_value is null or start_value is null or end_value is null or weekday_value not between 1 and 7 or start_value >= end_value
      or zone_value is null or char_length(zone_value) not between 1 and 100
      or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = zone_value) then return false; end if;
  end loop;
  if (select count(distinct value->>'time_zone') from jsonb_array_elements(p_schedule)) > 1 then return false; end if;
  if exists(select 1 from jsonb_array_elements(p_schedule) with ordinality a(value,ordinality)
    join jsonb_array_elements(p_schedule) with ordinality b(value,ordinality) on a.ordinality < b.ordinality
    where (a.value->>'iso_weekday')::integer=(b.value->>'iso_weekday')::integer
      and (a.value->>'starts_local')::time < (b.value->>'ends_local')::time
      and (a.value->>'ends_local')::time > (b.value->>'starts_local')::time) then return false; end if;
  return true;
end;
$$;

create function public.submit_consultant_schedule_change(p_proposed_schedule jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare profile_revision bigint; new_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if not public.consultation_schedule_is_valid(p_proposed_schedule) then raise exception 'The proposed schedule is invalid.'; end if;
  select schedule_revision into profile_revision from public.consultant_profiles where user_id = auth.uid() and active for update;
  if not found then raise exception 'An active consultant profile is required.'; end if;
  insert into public.consultant_schedule_change_requests (consultant_id, proposed_schedule, base_schedule_revision)
  values (auth.uid(), p_proposed_schedule, profile_revision) returning id into new_id;
  insert into public.in_app_notifications (recipient_user_id, event_key, event_type, payload)
  select role_row.user_id, 'schedule-change-submitted:' || new_id::text || ':' || role_row.user_id::text,
    'schedule_change_submitted', jsonb_build_object('schedule_change_request_id', new_id)
  from public.user_roles role_row where role_row.role = 'admin'::public.app_role;
  return new_id;
end;
$$;

create function public.admin_set_consultant_subjects(p_consultant_id uuid,p_subject_ids text[])
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_subject_ids is null or exists(select 1 from unnest(p_subject_ids) as input(subject_id) left join public.consultation_subjects c on c.id=input.subject_id and c.active where c.id is null) then
    raise exception 'Choose only active consultation subjects.';
  end if;
  if not exists(select 1 from public.consultant_profiles where user_id=p_consultant_id and active) then raise exception 'An active consultant profile is required.'; end if;
  delete from public.consultant_subjects where consultant_id=p_consultant_id;
  insert into public.consultant_subjects(consultant_id,subject_id,assigned_by)
    select p_consultant_id,s,auth.uid() from (select distinct unnest(p_subject_ids) s) q;
  return true;
end;
$$;

create function public.admin_update_consultation_booking_settings(p_booking_window_days integer,p_minimum_notice_minutes integer,p_break_minutes integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_booking_window_days not between 1 and 90 or p_minimum_notice_minutes not between 0 and 10080 or p_break_minutes not between 0 and 120 then
    raise exception 'Booking settings are outside the allowed range.';
  end if;
  update public.consultation_booking_settings set booking_window_days=p_booking_window_days,
    minimum_notice=make_interval(mins=>p_minimum_notice_minutes),break_minutes=p_break_minutes,updated_at=now() where singleton;
  return true;
end;
$$;

create function public.admin_decide_consultant_schedule_change(p_request_id uuid, p_approve boolean, p_rejection_reason text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare change_row public.consultant_schedule_change_requests%rowtype; old_schedule jsonb; next_schedule jsonb; profile_revision bigint;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if not p_approve and char_length(coalesce(p_rejection_reason,'')) > 2000 then raise exception 'Rejection reason is too long.'; end if;
  select * into change_row from public.consultant_schedule_change_requests where id = p_request_id for update;
  if not found or change_row.status <> 'pending' then raise exception 'This schedule request is no longer pending.'; end if;
  select schedule_revision into profile_revision from public.consultant_profiles where user_id = change_row.consultant_id for update;
  if profile_revision is null then raise exception 'The consultant profile no longer exists.'; end if;
  if profile_revision <> change_row.base_schedule_revision then
    update public.consultant_schedule_change_requests set status='stale', reviewed_by=auth.uid(), reviewed_at=now() where id=p_request_id;
    select coalesce(jsonb_agg(jsonb_build_object('iso_weekday',iso_weekday,'starts_local',starts_local,'ends_local',ends_local,'time_zone',time_zone) order by iso_weekday, starts_local),'[]'::jsonb)
      into old_schedule from public.consultant_working_hours where consultant_id=change_row.consultant_id;
    insert into public.consultant_schedule_history (consultant_id,request_id,actor_user_id,action,previous_schedule,next_schedule)
      values(change_row.consultant_id,change_row.id,auth.uid(),'stale',old_schedule,old_schedule);
    insert into public.in_app_notifications (recipient_user_id,event_key,event_type,payload)
      values(change_row.consultant_id,'schedule-change-decision:'||change_row.id::text,'schedule_change_decision',jsonb_build_object('request_id',change_row.id,'decision','stale'));
    return false;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('iso_weekday',iso_weekday,'starts_local',starts_local,'ends_local',ends_local,'time_zone',time_zone) order by iso_weekday, starts_local),'[]'::jsonb)
  into old_schedule from public.consultant_working_hours where consultant_id=change_row.consultant_id;
  next_schedule := change_row.proposed_schedule;
  if p_approve then
    if not public.consultation_schedule_is_valid(next_schedule) then raise exception 'The proposed schedule is invalid.'; end if;
    delete from public.consultant_working_hours where consultant_id=change_row.consultant_id;
    insert into public.consultant_working_hours (consultant_id, iso_weekday, starts_local, ends_local, time_zone)
    select change_row.consultant_id, (v->>'iso_weekday')::smallint, (v->>'starts_local')::time, (v->>'ends_local')::time, v->>'time_zone'
    from jsonb_array_elements(next_schedule) v;
    update public.consultant_profiles set schedule_revision=schedule_revision+1, updated_at=now() where user_id=change_row.consultant_id;
    update public.consultant_schedule_change_requests set status='approved', reviewed_by=auth.uid(), reviewed_at=now() where id=p_request_id and status='pending';
    -- Confirmed appointments stay at their original times; affected work is queued.
    insert into public.consultation_schedule_conflicts (consultant_id, session_id, schedule_change_request_id)
    select s.assigned_consultant_id, s.id, change_row.id from public.consultation_sessions s
    where s.assigned_consultant_id=change_row.consultant_id and s.status in ('scheduled','awaiting_consultant','awaiting_student')
      and not exists (select 1 from jsonb_array_elements(next_schedule) v
        where (extract(isodow from s.starts_at at time zone (v->>'time_zone'))::integer)=(v->>'iso_weekday')::integer
          and (s.starts_at at time zone (v->>'time_zone'))::time >= (v->>'starts_local')::time
          and (s.ends_at at time zone (v->>'time_zone'))::time <= (v->>'ends_local')::time);
    insert into public.in_app_notifications (recipient_user_id,event_key,event_type,session_id,request_id,payload)
    select distinct r.user_id, 'schedule-conflict:'||change_row.id::text||':'||s.id::text||':'||r.user_id::text,
      'schedule_conflict',s.id,s.consultation_request_id,jsonb_build_object('session_id',s.id)
    from public.consultation_schedule_conflicts c join public.consultation_sessions s on s.id=c.session_id
    join public.consultation_requests r on r.id=s.consultation_request_id
    where c.schedule_change_request_id=change_row.id
    union all
    select change_row.consultant_id,'schedule-conflict:'||change_row.id::text||':'||s.id::text||':'||change_row.consultant_id::text,
      'schedule_conflict',s.id,s.consultation_request_id,jsonb_build_object('session_id',s.id)
    from public.consultation_schedule_conflicts c join public.consultation_sessions s on s.id=c.session_id
    where c.schedule_change_request_id=change_row.id;
  else
    update public.consultant_schedule_change_requests set status='rejected', rejection_reason=nullif(btrim(p_rejection_reason),''), reviewed_by=auth.uid(), reviewed_at=now() where id=p_request_id and status='pending';
  end if;
  insert into public.consultant_schedule_history (consultant_id,request_id,actor_user_id,action,previous_schedule,next_schedule,reason)
  values (change_row.consultant_id,change_row.id,auth.uid(),case when p_approve then 'approved' else 'rejected' end,
    old_schedule,case when p_approve then next_schedule else old_schedule end,nullif(btrim(p_rejection_reason),''));
  insert into public.in_app_notifications (recipient_user_id,event_key,event_type,payload)
  values (change_row.consultant_id,'schedule-change-decision:'||change_row.id::text,'schedule_change_decision',jsonb_build_object('request_id',change_row.id,'decision',case when p_approve then 'approved' else 'rejected' end));
  return true;
end;
$$;

-- Identity is taken from Auth even while the existing student form remains in use.
create function public.bind_consultation_request_identity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in is required.'; end if;
  if not exists (select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then raise exception 'Student access is required.'; end if;
  new.user_id := auth.uid();
  select u.email into new.account_email from auth.users u where u.id=auth.uid();
  if new.account_email is null then raise exception 'A verified account email is required.'; end if;
  return new;
end;
$$;
create trigger consultation_requests_bind_identity before insert on public.consultation_requests
for each row execute function public.bind_consultation_request_identity();

create function public.consultation_slot_is_valid(p_consultant uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_subject_ids text[])
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare settings public.consultation_booking_settings%rowtype; subject_count integer; covered_count integer;
begin
  select * into settings from public.consultation_booking_settings where singleton;
  if p_starts_at is null or p_ends_at is null or p_ends_at<=p_starts_at
    or p_starts_at < now()+settings.minimum_notice or p_starts_at > now()+make_interval(days=>settings.booking_window_days) then return false; end if;
  if not exists (select 1 from public.consultant_profiles p where p.user_id=p_consultant and p.active) then return false; end if;
  select count(distinct subject_id) into subject_count from unnest(coalesce(p_subject_ids,'{}')) as subjects(subject_id);
  select count(distinct cs.subject_id) into covered_count from public.consultant_subjects cs join public.consultation_subjects s on s.id=cs.subject_id and s.active
    where cs.consultant_id=p_consultant and cs.subject_id=any(coalesce(p_subject_ids,'{}'));
  if subject_count=0 or covered_count<>subject_count then return false; end if;
  if not exists (select 1 from public.consultant_working_hours h
    where h.consultant_id=p_consultant
      and extract(isodow from p_starts_at at time zone h.time_zone)=h.iso_weekday
      and p_starts_at at time zone h.time_zone >= (p_starts_at at time zone h.time_zone)::date + h.starts_local
      and p_ends_at at time zone h.time_zone <= (p_starts_at at time zone h.time_zone)::date + h.ends_local
      and p_ends_at at time zone h.time_zone >= p_starts_at at time zone h.time_zone) then return false; end if;
  if exists (select 1 from public.consultation_sessions s where s.assigned_consultant_id=p_consultant
    and s.status in ('scheduled','awaiting_consultant','awaiting_student')
    and s.starts_at < p_ends_at + make_interval(mins=>settings.break_minutes)
    and s.ends_at + make_interval(mins=>settings.break_minutes) > p_starts_at) then return false; end if;
  return true;
end;
$$;

create function public.submit_consultation_booking(
  p_account_name text,p_topic text,p_grade_level text,p_intended_term text,p_target_countries text,
  p_background text,p_questions text,p_contact_method text,p_contact_detail text,
  p_consultant_id uuid,p_subject_ids text[],p_starts_at timestamptz,p_ends_at timestamptz,p_time_zone text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare account_email text; request_id uuid; session_id uuid; settings public.consultation_booking_settings%rowtype;
begin
  if auth.uid() is null or not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then raise exception 'Student access is required.'; end if;
  select email into account_email from auth.users where id=auth.uid();
  if account_email is null then raise exception 'A verified account email is required.'; end if;
  if char_length(btrim(p_account_name)) not between 1 and 160 or char_length(btrim(p_topic)) not between 3 and 160
    or char_length(btrim(p_grade_level)) not between 1 and 100 or char_length(btrim(p_intended_term)) not between 2 and 100
    or char_length(btrim(p_target_countries)) not between 2 and 1000 or char_length(btrim(p_background)) not between 20 and 3000
    or char_length(btrim(p_questions)) not between 10 and 3000 then raise exception 'Check the consultation request fields.'; end if;
  if p_contact_method='Phone call' and char_length(btrim(coalesce(p_contact_detail,''))) not between 3 and 100 then raise exception 'A phone number is required.'; end if;
  if p_contact_method='Zoom' and char_length(btrim(coalesce(p_contact_detail,''))) not between 2 and 160 then raise exception 'A Zoom account identifier is required.'; end if;
  if p_contact_method='Google Meet' and (coalesce(p_contact_detail,'') !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then raise exception 'A Google account email is required.'; end if;
  if p_contact_method not in ('Email','Phone call','Zoom','Google Meet','Video call') then raise exception 'Choose a supported contact method.'; end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'Choose a valid IANA time zone.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_consultant_id::text,321));
  if not public.consultation_slot_is_valid(p_consultant_id,p_starts_at,p_ends_at,p_subject_ids) then raise exception 'The consultant or requested time is unavailable.'; end if;
  insert into public.consultation_requests (user_id,account_name,account_email,topic,grade_level,intended_term,target_countries,background,questions,preferred_contact_method,workflow_status,contact_detail)
  values (auth.uid(),btrim(p_account_name),account_email,btrim(p_topic),btrim(p_grade_level),btrim(p_intended_term),btrim(p_target_countries),btrim(p_background),btrim(p_questions),p_contact_method,'awaiting_consultant',nullif(btrim(p_contact_detail),'')) returning id into request_id;
  insert into public.consultation_request_subjects select request_id,x from (select distinct unnest(p_subject_ids) x) q;
  insert into public.consultation_sessions (consultation_request_id,assigned_consultant_id,starts_at,ends_at,time_zone,status)
  values (request_id,p_consultant_id,p_starts_at,p_ends_at,p_time_zone,'awaiting_consultant') returning id into session_id;
  insert into public.consultation_session_events (session_id,actor_user_id,event_type,new_status) values(session_id,auth.uid(),'booking_submitted','awaiting_consultant');
  insert into public.in_app_notifications (recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(p_consultant_id,'booking-submitted:'||session_id::text,'booking_submitted',request_id,session_id,jsonb_build_object('request_id',request_id,'session_id',session_id));
  return session_id;
end;
$$;

create function public.consultant_decide_booking(p_session_id uuid,p_decision text,p_proposed_starts_at timestamptz default null,p_proposed_ends_at timestamptz default null,p_time_zone text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old_session public.consultation_sessions%rowtype; new_id uuid; subjects text[]; student_id uuid;
begin
  select * into old_session from public.consultation_sessions where id=p_session_id and assigned_consultant_id=auth.uid() for update;
  if not found or old_session.status<>'awaiting_consultant' then raise exception 'This booking is not awaiting your response.'; end if;
  if p_decision not in ('accept','decline','propose') then raise exception 'Choose accept, decline, or propose.'; end if;
  select user_id into student_id from public.consultation_requests where id=old_session.consultation_request_id;
  if p_decision='propose' then
    update public.consultation_sessions set status='rescheduled',consultant_responded_at=coalesce(consultant_responded_at,now()) where id=p_session_id;
    select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=old_session.consultation_request_id;
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,321));
    if not public.consultation_slot_is_valid(auth.uid(),p_proposed_starts_at,p_proposed_ends_at,subjects)
      or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'The proposed time is unavailable.'; end if;
    insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
    values(old_session.consultation_request_id,auth.uid(),old_session.id,p_proposed_starts_at,p_proposed_ends_at,p_time_zone,'awaiting_student') returning id into new_id;
    update public.consultation_requests set workflow_status='awaiting_student' where id=old_session.consultation_request_id;
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
    values(old_session.id,auth.uid(),'reschedule_proposed','awaiting_consultant','rescheduled',new_id),(new_id,auth.uid(),'reschedule_proposed',null,'awaiting_student',old_session.id);
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(student_id,'reschedule-proposed:'||new_id::text,'reschedule_proposed',old_session.consultation_request_id,new_id,jsonb_build_object('session_id',new_id));
    return new_id;
  end if;
  update public.consultation_sessions set status=case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end,
    consultant_responded_at=coalesce(consultant_responded_at,now()) where id=p_session_id;
  update public.consultation_requests set workflow_status=case when p_decision='accept' then 'confirmed' else 'declined' end where id=old_session.consultation_request_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
  values(p_session_id,auth.uid(),'consultant_decision','awaiting_consultant',case when p_decision='accept' then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(student_id,'consultant-decision:'||p_session_id::text,'consultant_decision',old_session.consultation_request_id,p_session_id,jsonb_build_object('decision',p_decision));
  return p_session_id;
end;
$$;

create function public.student_respond_to_reschedule(p_session_id uuid,p_accept boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current_session public.consultation_sessions%rowtype; previous_id uuid;
begin
  select s.* into current_session from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.id=p_session_id and r.user_id=auth.uid() for update of s;
  if not found or current_session.status<>'awaiting_student' then raise exception 'This proposal is no longer awaiting your response.'; end if;
  if p_accept is false then raise exception 'Choose a replacement time when rejecting a proposal.'; end if;
  if p_accept then
    perform pg_advisory_xact_lock(hashtextextended(current_session.assigned_consultant_id::text,321));
    if exists(select 1 from public.consultation_sessions s where s.assigned_consultant_id=current_session.assigned_consultant_id and s.status in ('scheduled','awaiting_consultant','awaiting_student')
      and s.starts_at < current_session.ends_at+(select make_interval(mins=>break_minutes) from public.consultation_booking_settings where singleton)
      and s.ends_at+(select make_interval(mins=>break_minutes) from public.consultation_booking_settings where singleton)>current_session.starts_at and s.id<>current_session.id) then raise exception 'The proposed time is no longer available.'; end if;
    update public.consultation_sessions set status='scheduled' where id=p_session_id;
    update public.consultation_requests set workflow_status='confirmed' where id=current_session.consultation_request_id;
  else
    update public.consultation_sessions set status='declined' where id=p_session_id;
    update public.consultation_requests set workflow_status='awaiting_consultant' where id=current_session.consultation_request_id;
  end if;
  previous_id:=current_session.rescheduled_from;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
  values(p_session_id,auth.uid(),'student_response','awaiting_student',case when p_accept then 'scheduled'::public.consultation_session_status else 'declined'::public.consultation_session_status end,previous_id);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(current_session.assigned_consultant_id,'student-response:'||p_session_id::text,'student_response',current_session.consultation_request_id,p_session_id,jsonb_build_object('accepted',p_accept));
  return true;
end;
$$;

create function public.consultant_list_assigned_requests()
returns table (request_id uuid, session_id uuid, student_name text, student_email text, topic text,
  grade_level text, intended_term text, target_countries text, background text, questions text,
  contact_method text, contact_detail text, submitted_at timestamptz, session_status public.consultation_session_status,
  assigned_at timestamptz, consultant_responded_at timestamptz, starts_at timestamptz, ends_at timestamptz, time_zone text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.user_roles where user_id=auth.uid() and role='consultant'::public.app_role) then
    raise exception 'Consultant access is required.';
  end if;
  return query select r.id,s.id,r.account_name,r.account_email,r.topic,r.grade_level,r.intended_term,r.target_countries,
    r.background,r.questions,r.preferred_contact_method,r.contact_detail,r.created_at,s.status,s.assigned_at,s.consultant_responded_at,s.starts_at,s.ends_at,s.time_zone
  from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.assigned_consultant_id=auth.uid() order by r.created_at desc;
end;
$$;

create function public.notify_consultant_application_decision()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status and new.applicant_user_id is not null then
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,payload)
    values(new.applicant_user_id,'application-decision:'||new.id::text||':'||new.status::text,
      'application_decision',jsonb_build_object('application_id',new.id,'status',new.status::text)) on conflict(event_key) do nothing;
  end if;
  return new;
end;
$$;
create trigger consultant_application_decision_notification after update of status on public.consultant_applications
for each row execute function public.notify_consultant_application_decision();

create function public.notify_consultant_invitation_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status and new.invited_user_id is not null then
    insert into public.in_app_notifications(recipient_user_id,event_key,event_type,payload)
    values(new.invited_user_id,'invitation-status:'||new.id::text||':'||new.status::text,
      'invitation_status',jsonb_build_object('invitation_id',new.id,'status',new.status::text)) on conflict(event_key) do nothing;
  end if;
  return new;
end;
$$;
create trigger consultant_invitation_status_notification after update of status on public.consultant_invitations
for each row execute function public.notify_consultant_invitation_status();

-- Keep request completion coupled to the terminal appointment state.
create function public.sync_consultation_workflow_completion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='completed' and old.status is distinct from new.status then
    update public.consultation_requests set status='completed',workflow_status='completed' where id=new.consultation_request_id;
  elsif new.status='cancelled' and old.status is distinct from new.status then
    update public.consultation_requests set workflow_status='cancelled' where id=new.consultation_request_id and workflow_status<>'completed';
  end if;
  return new;
end;
$$;
create trigger consultation_session_sync_request after update of status on public.consultation_sessions
for each row execute function public.sync_consultation_workflow_completion();

-- Lock down client writes to workflow and notification records. Existing SELECT
-- RLS for requests/sessions remains; notification ownership is explicit.
alter table public.consultant_profiles enable row level security;
alter table public.consultation_subjects enable row level security;
alter table public.consultant_subjects enable row level security;
alter table public.consultant_working_hours enable row level security;
alter table public.consultant_schedule_change_requests enable row level security;
alter table public.consultant_schedule_history enable row level security;
alter table public.consultation_booking_settings enable row level security;
alter table public.consultation_request_subjects enable row level security;
alter table public.consultation_schedule_conflicts enable row level security;
alter table public.in_app_notifications enable row level security;

revoke all on public.consultant_profiles,public.consultation_subjects,public.consultant_subjects,public.consultant_working_hours,
  public.consultant_schedule_change_requests,public.consultant_schedule_history,public.consultation_booking_settings,
  public.consultation_request_subjects,public.consultation_schedule_conflicts,public.in_app_notifications from public,anon,authenticated;
grant select on public.consultation_subjects to authenticated;
grant select on public.consultant_profiles,public.consultant_subjects,public.consultant_working_hours to authenticated;
grant select on public.consultant_schedule_change_requests,public.consultant_schedule_history to authenticated;
grant select on public.consultation_schedule_conflicts to authenticated;
grant select on public.consultation_request_subjects,public.in_app_notifications to authenticated;
create policy "Active subject catalog is readable" on public.consultation_subjects for select to authenticated using(active or public.is_admin());
create policy "Consultant profiles are private to owner and admins" on public.consultant_profiles for select to authenticated using(user_id=(select auth.uid()) or public.is_admin());
create policy "Subject assignments are readable to owner and admins" on public.consultant_subjects for select to authenticated using(consultant_id=(select auth.uid()) or public.is_admin());
create policy "Schedules are readable to owner and admins" on public.consultant_working_hours for select to authenticated using(consultant_id=(select auth.uid()) or public.is_admin());
create policy "Schedule requests are readable to owner and admins" on public.consultant_schedule_change_requests for select to authenticated using(consultant_id=(select auth.uid()) or public.is_admin());
create policy "Schedule history is readable to owner and admins" on public.consultant_schedule_history for select to authenticated using(consultant_id=(select auth.uid()) or public.is_admin());
create policy "Schedule conflicts are readable to owner and admins" on public.consultation_schedule_conflicts for select to authenticated using(consultant_id=(select auth.uid()) or public.is_admin());
create policy "Request subjects are readable to request owner consultant and admins" on public.consultation_request_subjects for select to authenticated using(
  public.is_admin() or exists(select 1 from public.consultation_requests r where r.id=request_id and r.user_id=(select auth.uid()))
  or exists(select 1 from public.consultation_sessions s where s.consultation_request_id=request_id and s.assigned_consultant_id=(select auth.uid())));
create policy "Users can read their own notifications" on public.in_app_notifications for select to authenticated using(recipient_user_id=(select auth.uid()));
create policy "Users can mark their own notifications read" on public.in_app_notifications for update to authenticated using(recipient_user_id=(select auth.uid()) and read_at is null) with check(recipient_user_id=(select auth.uid()) and read_at is not null);
grant update (read_at) on public.in_app_notifications to authenticated;

revoke all on function public.provision_consultant_profile_from_invitation() from public,anon,authenticated;
revoke all on function public.consultation_schedule_is_valid(jsonb) from public,anon,authenticated;
revoke all on function public.bind_consultation_request_identity() from public,anon,authenticated;
revoke all on function public.consultation_slot_is_valid(uuid,timestamptz,timestamptz,text[]) from public,anon,authenticated;
revoke all on function public.sync_consultation_workflow_completion() from public,anon,authenticated;
revoke all on function public.enforce_consultation_session_spacing() from public,anon,authenticated;
revoke all on function public.submit_consultant_schedule_change(jsonb) from public,anon;
revoke all on function public.admin_set_consultant_subjects(uuid,text[]) from public,anon;
revoke all on function public.admin_update_consultation_booking_settings(integer,integer,integer) from public,anon;
revoke all on function public.admin_decide_consultant_schedule_change(uuid,boolean,text) from public,anon;
revoke all on function public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamptz,timestamptz,text) from public,anon;
revoke all on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) from public,anon;
revoke all on function public.student_respond_to_reschedule(uuid,boolean) from public,anon;
revoke all on function public.consultant_list_assigned_requests() from public,anon;
revoke all on function public.notify_consultant_application_decision() from public,anon,authenticated;
revoke all on function public.notify_consultant_invitation_status() from public,anon,authenticated;
grant execute on function public.submit_consultant_schedule_change(jsonb) to authenticated;
grant execute on function public.admin_set_consultant_subjects(uuid,text[]) to authenticated;
grant execute on function public.admin_update_consultation_booking_settings(integer,integer,integer) to authenticated;
grant execute on function public.admin_decide_consultant_schedule_change(uuid,boolean,text) to authenticated;
grant execute on function public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamptz,timestamptz,text) to authenticated;
grant execute on function public.consultant_decide_booking(uuid,text,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.student_respond_to_reschedule(uuid,boolean) to authenticated;
grant execute on function public.consultant_list_assigned_requests() to authenticated;

