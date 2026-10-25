-- Participant-initiated cancellation decisions and student replacement-time
-- selection. These operations preserve every prior session row.

create table public.consultation_cancellation_requests (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.consultation_sessions(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  reason text check (reason is null or char_length(reason) <= 2000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  check ((status='pending' and decided_by is null and decided_at is null)
    or (status<>'pending' and decided_at is not null))
);
create unique index consultation_cancellation_one_pending_idx
  on public.consultation_cancellation_requests(session_id) where status='pending';
alter table public.consultation_cancellation_requests enable row level security;
revoke all on public.consultation_cancellation_requests from public,anon,authenticated;
grant select on public.consultation_cancellation_requests to authenticated;
create policy "Cancellation requests are visible to participants and admins"
  on public.consultation_cancellation_requests for select to authenticated using (
    public.is_admin()
    or requested_by=(select auth.uid())
    or exists(select 1 from public.consultation_sessions s where s.id=session_id and s.assigned_consultant_id=(select auth.uid()))
    or exists(select 1 from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
      where s.id=session_id and r.user_id=(select auth.uid()))
  );

create function public.student_reject_and_rebook(
  p_session_id uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_time_zone text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare proposal public.consultation_sessions%rowtype; subjects text[]; new_id uuid;
begin
  select s.* into proposal from public.consultation_sessions s
  join public.consultation_requests r on r.id=s.consultation_request_id
  where s.id=p_session_id and r.user_id=auth.uid() for update of s;
  if not found or proposal.status<>'awaiting_student' then raise exception 'This proposal is no longer awaiting your response.'; end if;
  if p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then raise exception 'Choose a valid IANA time zone.'; end if;
  select array_agg(subject_id) into subjects from public.consultation_request_subjects where request_id=proposal.consultation_request_id;
  perform pg_advisory_xact_lock(hashtextextended(proposal.assigned_consultant_id::text,321));
  update public.consultation_sessions set status='declined' where id=p_session_id;
  if not public.consultation_slot_is_valid(proposal.assigned_consultant_id,p_starts_at,p_ends_at,subjects) then raise exception 'The selected time is unavailable.'; end if;
  insert into public.consultation_sessions(consultation_request_id,assigned_consultant_id,rescheduled_from,starts_at,ends_at,time_zone,status)
  values(proposal.consultation_request_id,proposal.assigned_consultant_id,p_session_id,p_starts_at,p_ends_at,p_time_zone,'awaiting_consultant') returning id into new_id;
  update public.consultation_requests set workflow_status='awaiting_consultant' where id=proposal.consultation_request_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status,related_session_id)
  values(p_session_id,auth.uid(),'student_response','awaiting_student','declined',new_id),
    (new_id,auth.uid(),'booking_submitted',null,'awaiting_consultant',p_session_id);
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
  values(proposal.assigned_consultant_id,'student-rebook:'||new_id::text,'booking_submitted',proposal.consultation_request_id,new_id,jsonb_build_object('session_id',new_id));
  return new_id;
end;
$$;

create function public.request_consultation_cancellation(p_session_id uuid,p_reason text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare session_row public.consultation_sessions%rowtype; student_id uuid; recipient uuid; cancellation_id uuid;
begin
  if auth.uid() is null or char_length(coalesce(p_reason,''))>2000 then raise exception 'Check the cancellation request.'; end if;
  select s.* into session_row from public.consultation_sessions s join public.consultation_requests r on r.id=s.consultation_request_id
  where s.id=p_session_id and s.status='scheduled' and (r.user_id=auth.uid() or s.assigned_consultant_id=auth.uid()) for update of s;
  if not found then raise exception 'Only an appointment participant can request cancellation.'; end if;
  select user_id into student_id from public.consultation_requests where id=session_row.consultation_request_id;
  recipient:=case when auth.uid()=session_row.assigned_consultant_id then student_id else session_row.assigned_consultant_id end;
  insert into public.consultation_cancellation_requests(session_id,requested_by,reason)
    values(p_session_id,auth.uid(),nullif(btrim(p_reason),'')) returning id into cancellation_id;
  update public.consultation_requests set workflow_status='cancellation_requested' where id=session_row.consultation_request_id;
  insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
    values(p_session_id,auth.uid(),'cancellation_requested','scheduled','scheduled');
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(recipient,'cancellation-request:'||cancellation_id::text,'cancellation',session_row.consultation_request_id,p_session_id,
      jsonb_build_object('cancellation_request_id',cancellation_id,'session_id',p_session_id));
  return cancellation_id;
end;
$$;

create function public.respond_to_consultation_cancellation(p_cancellation_id uuid,p_approve boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare cancel_row public.consultation_cancellation_requests%rowtype; session_row public.consultation_sessions%rowtype; student_id uuid;
begin
  if auth.uid() is null or p_approve is null then raise exception 'A response is required.'; end if;
  select * into cancel_row from public.consultation_cancellation_requests where id=p_cancellation_id and status='pending' for update;
  if not found then raise exception 'This cancellation request is no longer pending.'; end if;
  select * into session_row from public.consultation_sessions where id=cancel_row.session_id for update;
  if session_row.status<>'scheduled' then raise exception 'The appointment is no longer confirmed.'; end if;
  select user_id into student_id from public.consultation_requests where id=session_row.consultation_request_id;
  if cancel_row.requested_by=auth.uid() or auth.uid() not in (student_id,session_row.assigned_consultant_id) then
    raise exception 'The other appointment participant must respond.';
  end if;
  update public.consultation_cancellation_requests set status=case when p_approve then 'approved' else 'rejected' end,
    decided_by=auth.uid(),decided_at=now() where id=p_cancellation_id and status='pending';
  if p_approve then
    update public.consultation_sessions set status='cancelled' where id=session_row.id and status='scheduled';
    if not found then raise exception 'The appointment status changed before cancellation.'; end if;
    update public.consultation_requests set workflow_status='cancelled' where id=session_row.consultation_request_id;
    insert into public.consultation_session_events(session_id,actor_user_id,event_type,previous_status,new_status)
      values(session_row.id,auth.uid(),'status_changed','scheduled','cancelled');
  else
    update public.consultation_requests set workflow_status='confirmed' where id=session_row.consultation_request_id;
  end if;
  insert into public.in_app_notifications(recipient_user_id,event_key,event_type,request_id,session_id,payload)
    values(cancel_row.requested_by,'cancellation-decision:'||cancel_row.id::text,'cancellation',session_row.consultation_request_id,
      session_row.id,jsonb_build_object('approved',p_approve,'session_id',session_row.id));
  return true;
end;
$$;

revoke all on function public.student_reject_and_rebook(uuid,timestamptz,timestamptz,text) from public,anon;
revoke all on function public.request_consultation_cancellation(uuid,text) from public,anon;
revoke all on function public.respond_to_consultation_cancellation(uuid,boolean) from public,anon;
grant execute on function public.student_reject_and_rebook(uuid,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.request_consultation_cancellation(uuid,text) to authenticated;
grant execute on function public.respond_to_consultation_cancellation(uuid,boolean) to authenticated;
