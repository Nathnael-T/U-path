create type public.consultation_request_status as enum ('new', 'under_review', 'completed');

create table public.consultation_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_name text not null check (char_length(account_name) between 1 and 160),
  account_email text not null check (char_length(account_email) between 3 and 320),
  topic text not null check (char_length(topic) between 3 and 160),
  grade_level text not null check (char_length(grade_level) between 1 and 100),
  intended_term text not null check (char_length(intended_term) between 2 and 100),
  target_countries text not null check (char_length(target_countries) between 2 and 1000),
  background text not null check (char_length(background) between 20 and 3000),
  questions text not null check (char_length(questions) between 10 and 3000),
  preferred_contact_method text not null check (char_length(preferred_contact_method) between 2 and 100),
  status public.consultation_request_status not null default 'new',
  created_at timestamptz not null default now()
);

alter table public.consultation_requests enable row level security;

create policy "Users can read their own consultation requests"
  on public.consultation_requests for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own new consultation requests"
  on public.consultation_requests for insert
  to authenticated
  with check ((select auth.uid()) = user_id and status = 'new');

revoke all on table public.consultation_requests from anon, authenticated;
grant select, insert on table public.consultation_requests to authenticated;
