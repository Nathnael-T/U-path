alter table public.consultant_applications
  add column preferred_schedule jsonb
  check (preferred_schedule is null or public.consultation_schedule_is_valid(preferred_schedule));

create table public.consultant_application_subjects (
  application_id uuid not null references public.consultant_applications(id) on delete cascade,
  subject_id text not null references public.consultation_subjects(id) on delete restrict,
  primary key (application_id, subject_id)
);
alter table public.consultant_application_subjects enable row level security;
revoke all on public.consultant_application_subjects from public, anon, authenticated;

create function public.list_active_consultation_subjects()
returns table(id text, name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name
  from public.consultation_subjects s
  where s.active
  order by s.sort_order, s.name
$$;
revoke all on function public.list_active_consultation_subjects() from public;
grant execute on function public.list_active_consultation_subjects() to anon, authenticated;

create function public.submit_consultant_application_with_preferences(
  p_full_name text,
  p_email text,
  p_phone_number text,
  p_grade text,
  p_personal_essay text,
  p_age smallint,
  p_subject_ids text[],
  p_preferred_schedule jsonb,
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
  new_application_id uuid;
  subject_count integer;
  eligible_subject_count integer;
begin
  if p_full_name is null or p_email is null or p_phone_number is null or p_grade is null or p_personal_essay is null
    or char_length(btrim(p_full_name)) not between 1 and 120
    or char_length(email_value) not between 3 and 320
    or email_value !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or char_length(btrim(p_phone_number)) not between 3 and 40
    or btrim(p_phone_number) !~ '^[+()0-9 .-]{7,40}$'
    or char_length(regexp_replace(p_phone_number,'[^0-9]','','g')) not between 7 and 15
    or char_length(btrim(p_grade)) not between 1 and 80
    or p_age is null or p_age not between 18 and 120
    or char_length(essay_value) not between 1 and 12000 then
    raise exception 'Please check the application fields.';
  end if;
  essay_words := cardinality(regexp_split_to_array(essay_value, E'\\s+'));
  if essay_words > 400 then raise exception 'Please check the application fields.'; end if;
  if p_subject_ids is null or cardinality(p_subject_ids)=0
    or array_position(p_subject_ids,null) is not null then
    raise exception 'Choose at least one consultation subject.';
  end if;
  select count(distinct subject_id), count(distinct s.id)
    into subject_count, eligible_subject_count
  from unnest(p_subject_ids) as requested(subject_id)
  left join public.consultation_subjects s on s.id=requested.subject_id and s.active;
  if subject_count <> cardinality(p_subject_ids) or eligible_subject_count <> subject_count then
    raise exception 'Choose active consultation subjects.';
  end if;
  if p_preferred_schedule is null or jsonb_typeof(p_preferred_schedule) is distinct from 'array' then
    raise exception 'Enter valid preferred working days, hours, and time zone.';
  end if;
  if jsonb_array_length(p_preferred_schedule)=0 or not public.consultation_schedule_is_valid(p_preferred_schedule) then
    raise exception 'Enter valid preferred working days, hours, and time zone.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(email_value, 0));
  if exists (
    select 1 from public.consultant_applications
    where normalized_email=email_value and status in ('pending','approved')
  ) then
    return false;
  end if;

  insert into public.consultant_applications (
    applicant_user_id, full_name, email, normalized_email, phone_number,
    grade, personal_essay, age, preferred_schedule
  ) values (
    p_applicant_user_id, btrim(p_full_name), btrim(p_email), email_value,
    btrim(p_phone_number), btrim(p_grade), essay_value, p_age, p_preferred_schedule
  ) returning id into new_application_id;

  insert into public.consultant_application_subjects(application_id, subject_id)
  select new_application_id, requested.subject_id
  from unnest(p_subject_ids) as requested(subject_id);
  return true;
end;
$$;

revoke all on function public.submit_consultant_application_with_preferences(text,text,text,text,text,smallint,text[],jsonb,uuid) from public, anon, authenticated;
grant execute on function public.submit_consultant_application_with_preferences(text,text,text,text,text,smallint,text[],jsonb,uuid) to service_role;
revoke execute on function public.submit_consultant_application(text,text,text,text,text,uuid) from service_role;

create function public.admin_list_consultant_application_preferences()
returns table(application_id uuid, age smallint, specializations jsonb, preferred_schedule jsonb)
language sql stable security definer set search_path = '' as $$
  select a.id,
    a.age,
    coalesce((
      select jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) order by s.sort_order,s.name)
      from public.consultant_application_subjects application_subject
      join public.consultation_subjects s on s.id=application_subject.subject_id
      where application_subject.application_id=a.id
    ),'[]'::jsonb),
    a.preferred_schedule
  from public.consultant_applications a
  where public.is_admin()
  order by a.submitted_at desc
$$;
revoke all on function public.admin_list_consultant_application_preferences() from public, anon;
grant execute on function public.admin_list_consultant_application_preferences() to authenticated;
