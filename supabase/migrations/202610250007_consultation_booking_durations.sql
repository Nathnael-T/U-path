-- Make student booking duration explicit and enforce the choices offered by
-- the booking UI. The existing RPC remains as an internal implementation,
-- while authenticated clients must use the duration-validating entry point.

create function public.consultation_booking_duration_is_supported(p_duration_minutes integer)
returns boolean
language sql immutable security invoker set search_path = '' as $$
  select coalesce(p_duration_minutes = any(array[15,30,45,60,90,120]::integer[]),false)
$$;
revoke all on function public.consultation_booking_duration_is_supported(integer) from public,anon,authenticated;

create function public.submit_consultation_booking_with_duration(
  p_account_name text,p_topic text,p_grade_level text,p_intended_term text,p_target_countries text,
  p_background text,p_questions text,p_contact_method text,p_contact_detail text,
  p_consultant_id uuid,p_subject_ids text[],p_starts_at timestamptz,p_duration_minutes integer,p_time_zone text
)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role='student'::public.app_role) then
    raise exception 'Student access is required.';
  end if;
  if not public.consultation_booking_duration_is_supported(p_duration_minutes) then
    raise exception 'Choose a supported consultation duration.';
  end if;
  if p_starts_at is null or mod(extract(epoch from p_starts_at)::numeric,900)<>0 then
    raise exception 'Choose an available start time on a 15-minute boundary.';
  end if;
  return public.submit_consultation_booking(
    p_account_name,p_topic,p_grade_level,p_intended_term,p_target_countries,
    p_background,p_questions,p_contact_method,p_contact_detail,
    p_consultant_id,p_subject_ids,p_starts_at,
    p_starts_at+make_interval(mins=>p_duration_minutes),p_time_zone
  );
end;
$$;

revoke all on function public.submit_consultation_booking_with_duration(text,text,text,text,text,text,text,text,text,uuid,text[],timestamptz,integer,text) from public,anon;
grant execute on function public.submit_consultation_booking_with_duration(text,text,text,text,text,text,text,text,text,uuid,text[],timestamptz,integer,text) to authenticated;

-- This prevents clients from bypassing the duration allowlist through the
-- older end-time API. Its body remains available to the trusted wrapper.
revoke execute on function public.submit_consultation_booking(text,text,text,text,text,text,text,text,text,uuid,text[],timestamptz,timestamptz,text) from authenticated;
