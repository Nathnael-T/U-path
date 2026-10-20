-- Persist an expired invitation while returning a failed activation result.
-- Raising after the update would roll back the status change with the function
-- call's transaction. The existing client treats false as a failed activation.
create or replace function public.complete_consultant_invitation()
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
    return false;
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
