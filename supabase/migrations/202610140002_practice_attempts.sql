create type public.practice_subject as enum ('reading-writing', 'math');

create table public.practice_question_keys (
  question_id text primary key,
  subject public.practice_subject not null,
  correct_option text not null check (correct_option in ('A', 'B', 'C', 'D'))
);

insert into public.practice_question_keys (question_id, subject, correct_option)
values
  ('rw-01', 'reading-writing', 'B'), ('rw-02', 'reading-writing', 'C'),
  ('rw-03', 'reading-writing', 'B'), ('rw-04', 'reading-writing', 'C'),
  ('rw-05', 'reading-writing', 'D'), ('rw-06', 'reading-writing', 'B'),
  ('rw-07', 'reading-writing', 'B'), ('rw-08', 'reading-writing', 'B'),
  ('rw-09', 'reading-writing', 'C'), ('rw-10', 'reading-writing', 'B'),
  ('math-01', 'math', 'B'), ('math-02', 'math', 'A'),
  ('math-03', 'math', 'B'), ('math-04', 'math', 'C'),
  ('math-05', 'math', 'B'), ('math-06', 'math', 'B'),
  ('math-07', 'math', 'B'), ('math-08', 'math', 'D'),
  ('math-09', 'math', 'A'), ('math-10', 'math', 'B');

create table public.practice_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  subject public.practice_subject not null,
  question_count integer not null default 10 check (question_count = 10),
  answered_count integer not null check (answered_count between 0 and question_count),
  correct_count integer not null check (correct_count between 0 and answered_count),
  completed_at timestamptz not null default now()
);

alter table public.practice_question_keys enable row level security;
alter table public.practice_attempts enable row level security;

create policy "Users can read their own practice attempts"
  on public.practice_attempts for select
  to authenticated
  using ((select auth.uid()) = user_id);

create function public.save_practice_attempt(
  p_subject public.practice_subject,
  p_answers jsonb
)
returns table (attempt_id uuid, answered_count integer, correct_count integer)
language plpgsql
security definer set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  expected_count integer;
  new_attempt_id uuid;
  calculated_correct_count integer;
begin
  if current_user_id is null then
    raise exception 'Authentication is required.';
  end if;

  if jsonb_typeof(p_answers) <> 'array' then
    raise exception 'Answers must be a JSON array.';
  end if;

  select count(*) into expected_count
  from public.practice_question_keys
  where subject = p_subject;

  if jsonb_array_length(p_answers) <> expected_count then
    raise exception 'A completed practice set must include every question.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_answers) as answer
    where jsonb_typeof(answer) <> 'object'
      or not (answer ? 'question_id')
      or not (answer ? 'choice')
      or answer ->> 'choice' not in ('A', 'B', 'C', 'D')
  ) then
    raise exception 'Each answer must include a valid question ID and choice.';
  end if;

  if (select count(distinct answer ->> 'question_id') from jsonb_array_elements(p_answers) as answer) <> expected_count then
    raise exception 'Each question must appear exactly once.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_answers) as answer
    left join public.practice_question_keys as question_key
      on question_key.question_id = answer ->> 'question_id'
     and question_key.subject = p_subject
    where question_key.question_id is null
  ) then
    raise exception 'An answer references an invalid practice question.';
  end if;

  select count(*) into calculated_correct_count
  from jsonb_array_elements(p_answers) as answer
  join public.practice_question_keys as question_key
    on question_key.question_id = answer ->> 'question_id'
   and question_key.subject = p_subject
   and question_key.correct_option = answer ->> 'choice';

  insert into public.practice_attempts (user_id, subject, answered_count, correct_count)
  values (current_user_id, p_subject, expected_count, calculated_correct_count)
  returning id into new_attempt_id;

  return query select new_attempt_id, expected_count, calculated_correct_count;
end;
$$;

revoke all on table public.practice_question_keys from anon, authenticated;
revoke all on function public.save_practice_attempt(public.practice_subject, jsonb) from public, anon;
grant execute on function public.save_practice_attempt(public.practice_subject, jsonb) to authenticated;

revoke all on table public.practice_attempts from anon, authenticated;
grant select on table public.practice_attempts to authenticated;
