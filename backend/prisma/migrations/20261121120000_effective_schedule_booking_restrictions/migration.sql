-- Requires PostgreSQL 14 or newer for range_agg and multirange support.
BEGIN;

DO $version_check$
BEGIN
  IF current_setting('server_version_num')::integer < 140000 THEN
    RAISE EXCEPTION 'This migration requires PostgreSQL 14 or newer.';
  END IF;
END;
$version_check$;

CREATE OR REPLACE FUNCTION public.consultation_schedule_timezone()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  configured_time_zone text;
BEGIN
  configured_time_zone := coalesce(
    nullif(pg_catalog.current_setting('upath.schedule_timezone', true), ''),
    'Africa/Addis_Ababa'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names AS zone
    WHERE zone.name = configured_time_zone
  ) THEN
    RAISE EXCEPTION 'Invalid upath.schedule_timezone setting: %', configured_time_zone;
  END IF;

  RETURN configured_time_zone;
END;
$function$;

CREATE OR REPLACE FUNCTION public.consultation_schedule_slot_time_zones(
  p_schedule jsonb,
  p_starts_at timestamptz,
  p_ends_at timestamptz
)
RETURNS TABLE(time_zone text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH windows AS (
    SELECT
      entry.value->>'time_zone' AS schedule_time_zone,
      tstzrange(
        (
          (p_starts_at AT TIME ZONE (entry.value->>'time_zone'))::date
          + (entry.value->>'starts_local')::time
        ) AT TIME ZONE (entry.value->>'time_zone'),
        (
          (p_starts_at AT TIME ZONE (entry.value->>'time_zone'))::date
          + (entry.value->>'ends_local')::time
        ) AT TIME ZONE (entry.value->>'time_zone'),
        '[)'
      ) AS slot_window
    FROM jsonb_array_elements(p_schedule) AS entry(value)
    WHERE p_starts_at IS NOT NULL
      AND p_ends_at IS NOT NULL
      AND p_ends_at > p_starts_at
      AND (entry.value->>'iso_weekday')::integer
        = extract(isodow FROM p_starts_at AT TIME ZONE (entry.value->>'time_zone'))::integer
      AND (entry.value->>'starts_local')::time < (entry.value->>'ends_local')::time
  ),
  coverage AS (
    SELECT schedule_time_zone, range_agg(slot_window) AS available_windows
    FROM windows
    GROUP BY schedule_time_zone
  )
  SELECT coverage.schedule_time_zone
  FROM coverage
  WHERE coverage.available_windows @> tstzrange(p_starts_at, p_ends_at, '[)')
$function$;

CREATE OR REPLACE FUNCTION public.consultation_effective_schedule_time_zones(
  p_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_apply_staged_schedule boolean
)
RETURNS TABLE(time_zone text)
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $function$
DECLARE
  has_period boolean;
  staged_scope text;
  staged_week_start date;
  staged_schedule jsonb;
  configured_time_zone text;
  staged_period_time_zone text;
  staged_applies boolean := false;
BEGIN
  IF p_consultant_id IS NULL OR p_starts_at IS NULL OR p_ends_at IS NULL
     OR p_ends_at <= p_starts_at THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.consultant_schedule_periods AS period
    WHERE period.consultant_id = p_consultant_id
      AND period.week_start
        = date_trunc('week', p_starts_at AT TIME ZONE period.time_zone)::date
  ) INTO has_period;

  IF p_apply_staged_schedule THEN
    SELECT request.scope, request.week_start, request.proposed_schedule
    INTO staged_scope, staged_week_start, staged_schedule
    FROM public.consultant_schedule_change_requests AS request
    WHERE request.consultant_id = p_consultant_id
      AND request.status = 'approved_pending_resolution'
    ORDER BY request.approved_at DESC NULLS LAST, request.created_at DESC
    LIMIT 1;

    IF FOUND THEN
      IF staged_scope = 'recurring' AND NOT has_period THEN
        staged_applies := true;
      ELSIF staged_scope = 'weekly_exception' THEN
        SELECT period.time_zone
        INTO staged_period_time_zone
        FROM public.consultant_schedule_periods AS period
        WHERE period.consultant_id = p_consultant_id
          AND period.week_start = staged_week_start;

        configured_time_zone := coalesce(
          staged_period_time_zone,
          public.consultation_schedule_timezone()
        );
        staged_applies := date_trunc(
          'week',
          p_starts_at AT TIME ZONE configured_time_zone
        )::date = staged_week_start;
      END IF;

      IF staged_applies AND NOT EXISTS (
        SELECT 1
        FROM public.consultation_schedule_slot_time_zones(
          staged_schedule, p_starts_at, p_ends_at
        ) AS staged_slot
      ) THEN
        RETURN;
      END IF;
    END IF;
  END IF;

  IF has_period THEN
    RETURN QUERY
    SELECT DISTINCT period.time_zone
    FROM public.consultant_schedule_periods AS period
    WHERE period.consultant_id = p_consultant_id
      AND period.week_start
        = date_trunc('week', p_starts_at AT TIME ZONE period.time_zone)::date
      AND EXISTS (
        SELECT 1
        FROM public.consultation_schedule_slot_time_zones(
          period.schedule, p_starts_at, p_ends_at
        ) AS active_slot
        WHERE active_slot.time_zone = period.time_zone
      );
  ELSE
    RETURN QUERY
    WITH recurring_schedule AS (
      SELECT coalesce(
        jsonb_agg(jsonb_build_object(
          'iso_weekday', hours.iso_weekday,
          'starts_local', hours.starts_local,
          'ends_local', hours.ends_local,
          'time_zone', hours.time_zone
        )),
        '[]'::jsonb
      ) AS schedule
      FROM public.consultant_working_hours AS hours
      WHERE hours.consultant_id = p_consultant_id
    )
    SELECT DISTINCT active_slot.time_zone
    FROM recurring_schedule
    CROSS JOIN LATERAL public.consultation_schedule_slot_time_zones(
      recurring_schedule.schedule, p_starts_at, p_ends_at
    ) AS active_slot;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.consultation_slot_is_valid(
  p_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_subject_ids text[],
  p_exclude_session_id uuid,
  p_time_zone text,
  p_apply_staged_schedule boolean
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $function$
DECLARE
  settings_row public.consultation_booking_settings%ROWTYPE;
  subject_count integer;
  covered_count integer;
BEGIN
  SELECT * INTO settings_row
  FROM public.consultation_booking_settings
  WHERE singleton;
  IF NOT FOUND OR p_consultant_id IS NULL OR p_starts_at IS NULL OR p_ends_at IS NULL
     OR p_ends_at <= p_starts_at
     OR p_starts_at < now() + settings_row.minimum_notice
     OR p_starts_at > now() + make_interval(days => settings_row.booking_window_days) THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.consultant_profiles AS profile
    JOIN public.user_roles AS role_row ON role_row.user_id = profile.user_id
    WHERE profile.user_id = p_consultant_id
      AND profile.active
      AND role_row.role = 'consultant'::public.app_role
  ) THEN
    RETURN false;
  END IF;

  SELECT count(DISTINCT subject_id) INTO subject_count
  FROM unnest(coalesce(p_subject_ids, ARRAY[]::text[])) AS requested(subject_id);
  SELECT count(DISTINCT eligibility.subject_id) INTO covered_count
  FROM public.consultant_subjects AS eligibility
  JOIN public.consultation_subjects AS subject
    ON subject.id = eligibility.subject_id AND subject.active
  WHERE eligibility.consultant_id = p_consultant_id
    AND eligibility.subject_id = ANY(coalesce(p_subject_ids, ARRAY[]::text[]));
  IF subject_count = 0 OR covered_count <> subject_count THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.consultation_effective_schedule_time_zones(
      p_consultant_id, p_starts_at, p_ends_at, p_apply_staged_schedule
    ) AS effective_schedule
    WHERE p_time_zone IS NULL OR effective_schedule.time_zone = p_time_zone
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.consultation_sessions AS session
    WHERE session.assigned_consultant_id = p_consultant_id
      AND session.id IS DISTINCT FROM p_exclude_session_id
      AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
      AND session.starts_at < p_ends_at + make_interval(mins => settings_row.break_minutes)
      AND session.ends_at + make_interval(mins => settings_row.break_minutes) > p_starts_at
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.consultation_slot_is_valid(
  p_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_subject_ids text[],
  p_exclude_session_id uuid
)
RETURNS boolean
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $function$
  SELECT public.consultation_slot_is_valid(
    p_consultant_id,
    p_starts_at,
    p_ends_at,
    p_subject_ids,
    p_exclude_session_id,
    NULL,
    false
  )
$function$;

CREATE OR REPLACE FUNCTION public.enforce_consultation_session_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  subject_ids text[];
  excluded_session_id uuid;
  consultant_lock_key bigint;
  apply_staged_schedule boolean;
BEGIN
  IF NEW.status NOT IN ('scheduled', 'awaiting_consultant', 'awaiting_student') THEN
    RETURN NEW;
  END IF;

  consultant_lock_key := pg_catalog.hashtextextended(NEW.assigned_consultant_id::text, 321);
  IF NOT pg_catalog.pg_try_advisory_xact_lock(consultant_lock_key) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55P03',
      MESSAGE = 'Consultant schedule is being changed; retry the session write.';
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.assigned_consultant_id IS DISTINCT FROM NEW.assigned_consultant_id
     AND NOT pg_catalog.pg_try_advisory_xact_lock(
       pg_catalog.hashtextextended(OLD.assigned_consultant_id::text, 321)
     ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55P03',
      MESSAGE = 'Consultant schedule is being changed; retry the session write.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names AS zone WHERE zone.name = NEW.time_zone
  ) THEN
    RAISE EXCEPTION 'Choose a valid IANA time zone.';
  END IF;

  SELECT array_agg(subject.subject_id ORDER BY subject.subject_id)
  INTO subject_ids
  FROM public.consultation_request_subjects AS subject
  WHERE subject.request_id = NEW.consultation_request_id;

  IF NEW.rescheduled_from IS NOT NULL THEN
    WITH RECURSIVE ancestors(id, rescheduled_from) AS (
      SELECT id, rescheduled_from
      FROM public.consultation_sessions
      WHERE id = NEW.rescheduled_from
      UNION
      SELECT parent.id, parent.rescheduled_from
      FROM public.consultation_sessions AS parent
      JOIN ancestors AS child ON parent.id = child.rescheduled_from
    )
    SELECT id INTO excluded_session_id
    FROM ancestors
    WHERE rescheduled_from IS NULL
    LIMIT 1;
  ELSIF TG_OP = 'UPDATE' THEN
    excluded_session_id := NEW.id;
  END IF;

  apply_staged_schedule := TG_OP = 'INSERT' AND NEW.rescheduled_from IS NULL;

  IF NOT public.consultation_slot_is_valid(
    NEW.assigned_consultant_id,
    NEW.starts_at,
    NEW.ends_at,
    subject_ids,
    excluded_session_id,
    NEW.time_zone,
    apply_staged_schedule
  ) THEN
    RAISE EXCEPTION 'The consultant, subject, schedule, or appointment time is no longer valid.';
  END IF;

  IF apply_staged_schedule
     AND NEW.status = 'awaiting_consultant'
     AND (
       (extract(epoch FROM (NEW.ends_at - NEW.starts_at)) / 60)::integer
         <> ALL (ARRAY[15, 30, 45, 60, 90, 120]::integer[])
       OR extract(epoch FROM NEW.starts_at)::numeric % 900 <> 0
     ) THEN
    RAISE EXCEPTION 'Initial bookings require a supported duration and 15-minute start boundary.';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.consultation_schedule_timezone() IS
  'Reads the centralized upath.schedule_timezone database setting; defaults to Africa/Addis_Ababa.';
COMMENT ON FUNCTION public.consultation_schedule_slot_time_zones(jsonb, timestamptz, timestamptz) IS
  'Returns schedule time zones whose merged continuous intervals fully cover the candidate slot.';
COMMENT ON FUNCTION public.consultation_effective_schedule_time_zones(uuid, timestamptz, timestamptz, boolean) IS
  'Canonical active and optionally staged schedule-slot check used by availability, booking validation, and the session trigger.';
COMMENT ON FUNCTION public.enforce_consultation_session_schedule() IS
  'Uses the consultant advisory lock nonblockingly for active session writes, then validates the canonical effective schedule.';

COMMIT;
