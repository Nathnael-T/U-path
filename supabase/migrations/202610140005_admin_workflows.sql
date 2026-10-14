create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles
    where user_id = (select auth.uid())
      and role = 'admin'::public.app_role
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

revoke all on table public.user_roles from anon, authenticated;
grant select on table public.user_roles to authenticated;

create policy "Admins can read all opportunities"
  on public.opportunities for select
  to authenticated
  using (public.is_admin());

create policy "Admins can create opportunities"
  on public.opportunities for insert
  to authenticated
  with check (public.is_admin());

create policy "Admins can update opportunities"
  on public.opportunities for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant insert on table public.opportunities to authenticated;
grant update (title, organization, summary, eligibility, deadline, official_url, publication_status, application_questions) on table public.opportunities to authenticated;

create policy "Admins can read all applications"
  on public.opportunity_applications for select
  to authenticated
  using (public.is_admin());

create policy "Admins can update application statuses"
  on public.opportunity_applications for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant update (status) on table public.opportunity_applications to authenticated;

create or replace function public.enforce_application_status_transition()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.status = 'new' and new.status not in ('new', 'under_review', 'accepted', 'rejected') then
    raise exception 'Invalid application status transition.';
  end if;

  if old.status = 'under_review' and new.status not in ('under_review', 'accepted', 'rejected') then
    raise exception 'Invalid application status transition.';
  end if;

  if old.status in ('accepted', 'rejected') and new.status <> old.status then
    raise exception 'Completed application decisions cannot be changed.';
  end if;

  return new;
end;
$$;

create trigger opportunity_application_status_transition
before update of status on public.opportunity_applications
for each row execute function public.enforce_application_status_transition();

create policy "Admins can read all consultation requests"
  on public.consultation_requests for select
  to authenticated
  using (public.is_admin());

create policy "Admins can update consultation statuses"
  on public.consultation_requests for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant update (status) on table public.consultation_requests to authenticated;

create or replace function public.enforce_consultation_status_transition()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.status = 'new' and new.status not in ('new', 'under_review', 'completed') then
    raise exception 'Invalid consultation status transition.';
  end if;

  if old.status = 'under_review' and new.status not in ('under_review', 'completed') then
    raise exception 'Invalid consultation status transition.';
  end if;

  if old.status = 'completed' and new.status <> old.status then
    raise exception 'Completed consultation requests cannot be changed.';
  end if;

  return new;
end;
$$;

create trigger consultation_status_transition
before update of status on public.consultation_requests
for each row execute function public.enforce_consultation_status_transition();

revoke all on function public.enforce_application_status_transition() from public, anon, authenticated;
revoke all on function public.enforce_consultation_status_transition() from public, anon, authenticated;
