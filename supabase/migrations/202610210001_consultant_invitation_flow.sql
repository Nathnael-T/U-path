-- Consultant invitations are created by trusted server code and accepted only
-- by the invited, email-verified Auth user. Existing signups remain students.

create type public.consultant_invitation_status as enum (
  'preparing', 'sent', 'accepted', 'expired', 'failed'
);

create table public.consultant_invitations (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.consultant_applications(id) on delete cascade,
  normalized_email text not null check (char_length(normalized_email) between 3 and 320),
  status public.consultant_invitation_status not null default 'preparing',
  invited_user_id uuid,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  expires_at timestamptz not null default (now() + interval '1 hour'),
  accepted_at timestamptz,
  check (accepted_at is null or accepted_at >= created_at),
  check ((status = 'preparing' and invited_user_id is null and sent_at is null)
    or status <> 'preparing'),
  check ((status in ('sent', 'accepted') and invited_user_id is not null and sent_at is not null)
    or status not in ('sent', 'accepted')),
  check ((status = 'accepted') = (accepted_at is not null))
);

create unique index consultant_invitations_one_active_email_idx
  on public.consultant_invitations (normalized_email)
  where status in ('preparing', 'sent');
create index consultant_invitations_application_created_idx
  on public.consultant_invitations (application_id, created_at desc);
create index consultant_invitations_invited_user_idx
  on public.consultant_invitations (invited_user_id)
  where invited_user_id is not null;

alter table public.consultant_invitations enable row level security;
revoke all on public.consultant_invitations from public, anon, authenticated;

-- This is called with the authenticated administrator's JWT. The RPC locks by
-- normalized email, checks approval and account existence, and reserves one
-- invitation before the Edge Function contacts Supabase Auth.
create function public.admin_prepare_consultant_invitation(p_application_id uuid)
returns table (invitation_id uuid, invited_email text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  application_email text;
  application_status public.consultant_application_status;
  active_invitation public.consultant_invitations%rowtype;
  new_invitation_id uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;

  select application.normalized_email, application.status
    into application_email, application_status
  from public.consultant_applications as application
  where application.id = p_application_id
  for update;
  if not found or application_status <> 'approved' then
    raise exception 'Only approved applications can be invited.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(application_email, 0));

  update public.consultant_invitations as invitation
  set status = case
    when invitation.status = 'sent' then 'expired'::public.consultant_invitation_status
    else 'failed'::public.consultant_invitation_status
  end
  where invitation.normalized_email = application_email
    and invitation.status in ('preparing', 'sent')
    and ((invitation.status = 'sent' and invitation.expires_at <= now())
      or (invitation.status = 'preparing' and invitation.created_at < now() - interval '10 minutes'));

  select invitation.* into active_invitation
  from public.consultant_invitations as invitation
  where invitation.normalized_email = application_email
    and invitation.status in ('preparing', 'sent')
  order by invitation.created_at desc
  limit 1;
  if found then raise exception 'An invitation is already active or being prepared.'; end if;

  if exists (
    select 1 from auth.users as auth_user
    where lower(auth_user.email) = application_email
  ) then
    raise exception 'An Auth account already uses this email; existing accounts cannot be converted.';
  end if;

  insert into public.consultant_invitations (application_id, normalized_email, invited_by)
  values (p_application_id, application_email, auth.uid())
  returning id into new_invitation_id;

  return query select new_invitation_id, application_email;
end;
$$;

-- Service-role-only finalization after Auth has created the invited user and
-- sent its one-time email link. No invitation token is persisted in the app DB.
create function public.finalize_consultant_invitation(p_invitation_id uuid, p_invited_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  expected_email text;
  auth_email text;
  application_status public.consultant_application_status;
begin
  select invitation.normalized_email, application.status
    into expected_email, application_status
  from public.consultant_invitations as invitation
  join public.consultant_applications as application on application.id = invitation.application_id
  where invitation.id = p_invitation_id and invitation.status = 'preparing'
  for update of invitation;
  if not found or application_status <> 'approved' then
    raise exception 'The invitation cannot be finalized.';
  end if;

  select lower(auth_user.email) into auth_email
  from auth.users as auth_user where auth_user.id = p_invited_user_id;
  if auth_email is null or auth_email <> expected_email then
    raise exception 'The invited account email does not match the approved application.';
  end if;

  update public.consultant_invitations as invitation
  set status = 'sent', invited_user_id = p_invited_user_id,
      sent_at = now(), expires_at = now() + interval '1 hour'
  where invitation.id = p_invitation_id and invitation.status = 'preparing';
  if not found then raise exception 'The invitation is no longer available.'; end if;
  return true;
end;
$$;

create function public.fail_consultant_invitation(p_invitation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.consultant_invitations
  set status = 'failed'
  where id = p_invitation_id and status = 'preparing';
  return found;
end;
$$;

create function public.admin_list_consultant_invitation_status()
returns table (
  application_id uuid,
  invitation_status text,
  invited_user_id uuid,
  sent_at timestamptz,
  expires_at timestamptz,
  accepted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'Administrator access is required.'; end if;
  return query
    select distinct on (invitation.application_id)
      invitation.application_id,
      case when invitation.status = 'sent' and invitation.expires_at <= now()
        then 'expired' else invitation.status::text end,
      invitation.invited_user_id, invitation.sent_at,
      invitation.expires_at, invitation.accepted_at
    from public.consultant_invitations as invitation
    order by invitation.application_id, invitation.created_at desc;
end;
$$;

-- The signed-in invitee cannot pass a target user ID or role. Their verified
-- email, exact invited user ID, approved application, expiry and current role
-- are all checked under a row lock before role assignment and token consumption.
create function public.complete_consultant_invitation()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_invitation public.consultant_invitations%rowtype;
  application_email text;
  application_status public.consultant_application_status;
  auth_email text;
  auth_email_confirmed_at timestamptz;
  current_role public.app_role;
begin
  if auth.uid() is null then raise exception 'Sign in using the consultant invitation link.'; end if;

  select invitation.* into current_invitation
  from public.consultant_invitations as invitation
  where invitation.invited_user_id = auth.uid()
    and invitation.status in ('sent', 'accepted')
  order by invitation.created_at desc
  limit 1
  for update;
  if not found then raise exception 'No active consultant invitation was found.'; end if;

  select application.normalized_email, application.status
    into application_email, application_status
  from public.consultant_applications as application
  where application.id = current_invitation.application_id;
  select lower(auth_user.email), auth_user.email_confirmed_at
    into auth_email, auth_email_confirmed_at
  from auth.users as auth_user where auth_user.id = auth.uid();

  if application_status <> 'approved' or auth_email <> application_email
    or auth_email <> current_invitation.normalized_email
    or auth_email_confirmed_at is null then
    raise exception 'The invitation could not be verified.';
  end if;

  select role into current_role from public.user_roles
  where user_id = auth.uid() for update;
  if current_invitation.status = 'accepted' then
    if current_role = 'consultant' then return true; end if;
    raise exception 'The invitation has already been used.';
  end if;
  if current_invitation.expires_at <= now() then
    update public.consultant_invitations set status = 'expired'
    where id = current_invitation.id and status = 'sent';
    raise exception 'The invitation has expired.';
  end if;
  if current_role is distinct from 'student'::public.app_role then
    raise exception 'This invitation cannot change the role of an existing account.';
  end if;

  update public.user_roles set role = 'consultant'::public.app_role
  where user_id = auth.uid() and role = 'student'::public.app_role;
  if not found then raise exception 'The invited account role could not be updated.'; end if;

  update public.consultant_invitations
  set status = 'accepted', accepted_at = now()
  where id = current_invitation.id and status = 'sent';
  if not found then raise exception 'The invitation has already been used.'; end if;
  return true;
end;
$$;

revoke all on function public.admin_prepare_consultant_invitation(uuid) from public, anon;
revoke all on function public.finalize_consultant_invitation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.fail_consultant_invitation(uuid) from public, anon, authenticated;
revoke all on function public.admin_list_consultant_invitation_status() from public, anon;
revoke all on function public.complete_consultant_invitation() from public, anon;

grant execute on function public.admin_prepare_consultant_invitation(uuid) to authenticated;
grant execute on function public.finalize_consultant_invitation(uuid, uuid) to service_role;
grant execute on function public.fail_consultant_invitation(uuid) to service_role;
grant execute on function public.admin_list_consultant_invitation_status() to authenticated;
grant execute on function public.complete_consultant_invitation() to authenticated;
