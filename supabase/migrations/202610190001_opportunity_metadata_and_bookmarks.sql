create type public.opportunity_type as enum ('volunteering', 'internship');
create type public.opportunity_location_scope as enum ('ethiopia', 'international', 'remote');
create type public.opportunity_work_arrangement as enum ('remote', 'in_person', 'hybrid');
create type public.opportunity_compensation_type as enum ('paid', 'voluntary_unpaid', 'expenses_stipend');
create type public.opportunity_field_of_interest as enum (
  'technology',
  'education',
  'environment_community',
  'business_entrepreneurship',
  'health_science',
  'other'
);

grant usage on type public.opportunity_type, public.opportunity_location_scope,
  public.opportunity_work_arrangement, public.opportunity_compensation_type,
  public.opportunity_field_of_interest to anon, authenticated;

-- Nullable metadata keeps existing published records visible until an admin verifies each value.
alter table public.opportunities
  add column opportunity_type public.opportunity_type,
  add column location_scope public.opportunity_location_scope,
  add column location_details text check (location_details is null or char_length(location_details) <= 240),
  add column work_arrangement public.opportunity_work_arrangement,
  add column compensation_type public.opportunity_compensation_type,
  add column field_of_interest public.opportunity_field_of_interest;

create index opportunities_published_deadline_idx
  on public.opportunities (deadline asc nulls last)
  where publication_status = 'published';
create index opportunities_published_type_idx
  on public.opportunities (opportunity_type)
  where publication_status = 'published' and opportunity_type is not null;
create index opportunities_published_location_scope_idx
  on public.opportunities (location_scope)
  where publication_status = 'published' and location_scope is not null;
create index opportunities_published_work_arrangement_idx
  on public.opportunities (work_arrangement)
  where publication_status = 'published' and work_arrangement is not null;
create index opportunities_published_compensation_idx
  on public.opportunities (compensation_type)
  where publication_status = 'published' and compensation_type is not null;
create index opportunities_published_field_idx
  on public.opportunities (field_of_interest)
  where publication_status = 'published' and field_of_interest is not null;

-- Admin-only metadata editing follows the existing is_admin() RLS policy.
grant update (opportunity_type, location_scope, location_details, work_arrangement, compensation_type, field_of_interest)
  on public.opportunities to authenticated;

create table public.opportunity_bookmarks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, opportunity_id)
);

create index opportunity_bookmarks_user_created_at_idx
  on public.opportunity_bookmarks (user_id, created_at desc);
create index opportunity_bookmarks_opportunity_id_idx
  on public.opportunity_bookmarks (opportunity_id);

alter table public.opportunity_bookmarks enable row level security;
revoke all on table public.opportunity_bookmarks from anon, authenticated;
grant select, insert, delete on table public.opportunity_bookmarks to authenticated;

create policy "Users can read their own opportunity bookmarks"
  on public.opportunity_bookmarks for select
  to authenticated
  using ((select auth.uid()) = user_id and not public.is_admin());

create policy "Users can bookmark published opportunities for themselves"
  on public.opportunity_bookmarks for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and not public.is_admin()
    and exists (
      select 1 from public.opportunities
      where opportunities.id = opportunity_id
        and opportunities.publication_status = 'published'
    )
  );

create policy "Users can remove their own opportunity bookmarks"
  on public.opportunity_bookmarks for delete
  to authenticated
  using ((select auth.uid()) = user_id and not public.is_admin());
