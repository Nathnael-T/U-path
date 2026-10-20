-- Consultant applications are public-facing submissions, but all database access
-- is mediated by trusted server functions or admin-only RPCs.

alter type public.app_role add value if not exists 'consultant';

create type public.consultant_application_status as enum ('pending', 'approved', 'rejected');

create table public.consultant_applications (
  id uuid primary key default gen_random_uuid(),
  applicant_user_id uuid references auth.users(id) on delete set null,
  full_name text not null check (char_length(full_name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 320),
  normalized_email text not null check (char_length(normalized_email) between 3 and 320),
  phone_number text not null check (char_length(phone_number) between 3 and 40),
  grade text not null check (char_length(grade) between 1 and 80),
  personal_essay text not null check (char_length(personal_essay) between 1 and 12000),
  status public.consultant_application_status not null default 'pending',
  public_rejection_reason text check (public_rejection_reason is null or char_length(public_rejection_reason) <= 2000),
  admin_notes text check (admin_notes is null or char_length(admin_notes) <= 4000),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (normalized_email = lower(btrim(email))),
  check (reviewed_at is null or reviewed_at >= submitted_at),
  check ((status = 'pending' and reviewed_at is null and reviewed_by is null)
    or (status in ('approved', 'rejected') and reviewed_at is not null)),
  check (status = 'rejected' or public_rejection_reason is null)
);

create unique index consultant_applications_one_pending_per_email_idx
  on public.consultant_applications (normalized_email)
  where status = 'pending';
create index consultant_applications_status_submitted_idx
  on public.consultant_applications (status, submitted_at desc);
create index consultant_applications_applicant_user_idx
  on public.consultant_applications (applicant_user_id)
  where applicant_user_id is not null;

create function public.validate_consultant_essay_word_count()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  normalized_essay text := btrim(new.personal_essay);
  word_count integer;
begin
  if normalized_essay = '' then
    raise exception 'A personal essay is required.';
  end if;
  word_count := cardinality(regexp_split_to_array(normalized_essay, E'\\s+'));
  if word_count > 400 then
    raise exception 'The personal essay may contain no more than 400 words.';
  end if;
  return new;
end;
$$;

create trigger consultant_applications_validate_essay
before insert or update of personal_essay on public.consultant_applications
for each row execute function public.validate_consultant_essay_word_count();

create trigger consultant_applications_set_updated_at
before update on public.consultant_applications
for each row execute function public.set_updated_at();

alter table public.consultant_applications enable row level security;
revoke all on public.consultant_applications from public, anon, authenticated;

-- A hashed client-network fingerprint is retained only for the active throttle
-- window; raw IP addresses are never stored.
create table public.consultant_application_rate_limits (
  fingerprint text primary key check (fingerprint ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0)
);
alter table public.consultant_application_rate_limits enable row level security;
revoke all on public.consultant_application_rate_limits from public, anon, authenticated;

create function public.consume_consultant_application_rate_limit(p_fingerprint text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_count integer;
begin
  if p_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'Invalid rate-limit fingerprint.'; end if;
  delete from public.consultant_application_rate_limits
  where window_started_at < now() - interval '30 days';
  insert into public.consultant_application_rate_limits (fingerprint, window_started_at, request_count)
  values (p_fingerprint, now(), 1)
  on conflict (fingerprint) do update set
    window_started_at = case
      when public.consultant_application_rate_limits.window_started_at <= now() - interval '24 hours' then now()
      else public.consultant_application_rate_limits.window_started_at
    end,
    request_count = case
      when public.consultant_application_rate_limits.window_started_at <= now() - interval '24 hours' then 1
      else public.consultant_application_rate_limits.request_count + 1
    end
  returning request_count into next_count;
  return next_count <= 5;
end;
$$;

create function public.submit_consultant_application(
  p_full_name text,
  p_email text,
  p_phone_number text,
  p_grade text,
  p_personal_essay text,
  p_applicant_user_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  email_value text := lower(btrim(p_email));
  essay_value text := btrim(p_personal_essay);
  essay_words integer;
begin
  if char_length(btrim(p_full_name)) not between 1 and 120
    or char_length(email_value) not between 3 and 320
    or email_value !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or char_length(btrim(p_phone_number)) not between 3 and 40
    or char_length(btrim(p_grade)) not between 1 and 80
    or char_length(essay_value) not between 1 and 12000 then
    raise exception 'Please check the application fields.';
  end if;
  essay_words := cardinality(regexp_split_to_array(essay_value, E'\\s+'));
  if essay_words > 400 then raise exception 'Please check the application fields.'; end if;

  -- Serialize submissions for this email so concurrent requests cannot create
  -- duplicate pending applications. Rejected applicants may submit again.
  perform pg_advisory_xact_lock(hashtextextended(email_value, 0));
  if exists (
    select 1 from public.consultant_applications
    where normalized_email = email_value and status in ('pending', 'approved')
  ) then
    return false;
  end if;

  insert into public.consultant_applications (
    applicant_user_id, full_name, email, normalized_email, phone_number, grade, personal_essay
  ) values (
    p_applicant_user_id, btrim(p_full_name), btrim(p_email), email_value,
    btrim(p_phone_number), btrim(p_grade), essay_value
  );
  return true;
end;
$$;

create function public.admin_list_consultant_applications()
returns table (
  id uuid,
  applicant_user_id uuid,
  full_name text,
  email text,
  phone_number text,
  grade text,
  personal_essay text,
  status public.consultant_application_status,
  public_rejection_reason text,
  admin_notes text,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  return query
    select application.id, application.applicant_user_id, application.full_name,
      application.email, application.phone_number, application.grade,
      application.personal_essay, application.status, application.public_rejection_reason,
      application.admin_notes, application.submitted_at, application.reviewed_at,
      application.reviewed_by, application.created_at, application.updated_at
    from public.consultant_applications as application
    order by application.submitted_at desc;
end;
$$;

create function public.admin_review_consultant_application(
  p_application_id uuid,
  p_decision text,
  p_public_rejection_reason text default null,
  p_admin_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer_email text;
  reviewed_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception 'Choose a valid review decision.'; end if;
  if char_length(coalesce(p_public_rejection_reason, '')) > 2000
    or char_length(coalesce(p_admin_notes, '')) > 4000 then
    raise exception 'Review notes exceed the allowed length.';
  end if;
  select lower(email) into reviewer_email from auth.users where id = auth.uid();
  update public.consultant_applications as application
  set status = p_decision::public.consultant_application_status,
      public_rejection_reason = case when p_decision = 'rejected' then nullif(btrim(p_public_rejection_reason), '') else null end,
      admin_notes = nullif(btrim(p_admin_notes), ''),
      reviewed_at = now(),
      reviewed_by = auth.uid()
  where application.id = p_application_id
    and application.status = 'pending'
    and (application.applicant_user_id is null or application.applicant_user_id <> auth.uid())
    and application.normalized_email is distinct from reviewer_email
  returning application.id into reviewed_id;
  if not found then raise exception 'No pending application can be reviewed by this account.'; end if;
  return reviewed_id;
end;
$$;

revoke all on function public.validate_consultant_essay_word_count() from public, anon, authenticated;
revoke all on function public.consume_consultant_application_rate_limit(text) from public, anon, authenticated;
revoke all on function public.submit_consultant_application(text, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_list_consultant_applications() from public, anon;
revoke all on function public.admin_review_consultant_application(uuid, text, text, text) from public, anon;
grant execute on function public.consume_consultant_application_rate_limit(text) to service_role;
grant execute on function public.submit_consultant_application(text, text, text, text, text, uuid) to service_role;
grant execute on function public.admin_list_consultant_applications() to authenticated;
grant execute on function public.admin_review_consultant_application(uuid, text, text, text) to authenticated;
