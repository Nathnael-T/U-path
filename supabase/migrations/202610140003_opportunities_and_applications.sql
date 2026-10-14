create type public.opportunity_publication_status as enum ('draft', 'published', 'archived');
create type public.opportunity_application_status as enum ('new', 'under_review', 'accepted', 'rejected');
create or replace function public.jsonb_object_key_count(value jsonb)
returns integer
language sql
immutable
parallel safe
returns null on null input
as $$
  select case
    when jsonb_typeof(value) = 'object' then (
      select count(*)::integer from jsonb_object_keys(value)
    )
    else 0
  end;
$$;

create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 160),
  organization text not null check (char_length(organization) between 2 and 160),
  summary text not null check (char_length(summary) between 20 and 2000),
  eligibility text not null check (char_length(eligibility) between 10 and 2000),
  deadline date,
  official_url text not null check (official_url ~ '^https://'),
  publication_status public.opportunity_publication_status not null default 'draft',
  application_questions jsonb not null default '[]'::jsonb check (jsonb_typeof(application_questions) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.opportunity_applications (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete restrict,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  grade_level text not null check (char_length(grade_level) between 1 and 100),
  motivation text not null check (char_length(motivation) between 20 and 3000),
  relevant_experience text check (relevant_experience is null or char_length(relevant_experience) <= 3000),
  skills text check (skills is null or char_length(skills) <= 2000),
  achievements text check (achievements is null or char_length(achievements) <= 2000),
  availability text not null check (char_length(availability) between 3 and 1500),
  responses jsonb not null default '{}'::jsonb check (jsonb_typeof(responses) = 'object' and public.jsonb_object_key_count(responses) <= 10),
  status public.opportunity_application_status not null default 'new',
  created_at timestamptz not null default now(),
  unique (opportunity_id, user_id)
);

alter table public.opportunities enable row level security;
alter table public.opportunity_applications enable row level security;

create policy "Anyone can read published opportunities"
  on public.opportunities for select
  to anon, authenticated
  using (publication_status = 'published');

create policy "Users can read their own applications"
  on public.opportunity_applications for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own new applications"
  on public.opportunity_applications for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and status = 'new'
    and exists (
      select 1
      from public.opportunities
      where opportunities.id = opportunity_id
        and opportunities.publication_status = 'published'
    )
  );

create trigger opportunities_set_updated_at
before update on public.opportunities
for each row execute function public.set_updated_at();

revoke all on table public.opportunities from anon, authenticated;
grant select on table public.opportunities to anon, authenticated;
revoke all on table public.opportunity_applications from anon, authenticated;
grant select, insert on table public.opportunity_applications to authenticated;
