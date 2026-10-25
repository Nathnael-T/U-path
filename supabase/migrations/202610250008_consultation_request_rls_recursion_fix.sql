-- Avoid the consultation_sessions -> consultation_requests -> consultation_sessions
-- RLS cycle while retaining assigned active-consultant request visibility.
create function public.consultant_can_read_assigned_consultation_request(p_request_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.consultation_sessions session_row
    join public.user_roles role_row on role_row.user_id=session_row.assigned_consultant_id
    join public.consultant_profiles profile_row on profile_row.user_id=session_row.assigned_consultant_id
    where session_row.consultation_request_id=p_request_id
      and session_row.assigned_consultant_id=(select auth.uid())
      and role_row.role='consultant'::public.app_role
      and profile_row.active
  )
$$;
revoke all on function public.consultant_can_read_assigned_consultation_request(uuid) from public,anon;
grant execute on function public.consultant_can_read_assigned_consultation_request(uuid) to authenticated;

drop policy if exists "Assigned active consultants can read their requests" on public.consultation_requests;
create policy "Assigned active consultants can read their requests"
  on public.consultation_requests for select to authenticated
  using (public.consultant_can_read_assigned_consultation_request(id));
