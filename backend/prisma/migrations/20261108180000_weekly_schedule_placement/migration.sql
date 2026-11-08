BEGIN;

CREATE OR REPLACE FUNCTION public.consultation_schedule_uses_time_zone(
  p_schedule jsonb,
  p_time_zone text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    jsonb_typeof(p_schedule) = 'array'
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_schedule) AS entry(value)
      WHERE entry.value->>'time_zone' <> p_time_zone
    ),
    false
  )
$$;

CREATE TABLE public.consultant_schedule_periods (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  consultant_id uuid NOT NULL,
  week_start date NOT NULL,
  time_zone text NOT NULL,
  schedule jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT consultant_schedule_periods_pkey PRIMARY KEY (id),
  CONSTRAINT consultant_schedule_periods_consultant_week_key UNIQUE (consultant_id, week_start),
  CONSTRAINT consultant_schedule_periods_consultant_fkey
    FOREIGN KEY (consultant_id) REFERENCES public.consultant_profiles(user_id)
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT consultant_schedule_periods_week_start_check
    CHECK (extract(isodow FROM week_start) = 1),
  CONSTRAINT consultant_schedule_periods_time_zone_check
    CHECK (char_length(time_zone) BETWEEN 1 AND 100),
  CONSTRAINT consultant_schedule_periods_revision_check CHECK (revision >= 0),
  CONSTRAINT consultant_schedule_periods_schedule_check
    CHECK (
      public.consultation_schedule_is_valid(schedule)
      AND public.consultation_schedule_uses_time_zone(schedule, time_zone)
    )
);

CREATE INDEX consultant_schedule_periods_week_idx
  ON public.consultant_schedule_periods (week_start, consultant_id);

CREATE OR REPLACE FUNCTION public.consultation_slot_is_valid(
  p_consultant_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_subject_ids text[],
  p_exclude_session_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  settings_row public.consultation_booking_settings%ROWTYPE;
  subject_count integer;
  covered_count integer;
  has_period boolean;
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

  SELECT EXISTS (
    SELECT 1
    FROM public.consultant_schedule_periods AS period
    WHERE period.consultant_id = p_consultant_id
      AND period.week_start = date_trunc('week', p_starts_at AT TIME ZONE period.time_zone)::date
  ) INTO has_period;

  IF has_period THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.consultant_schedule_periods AS period
      CROSS JOIN LATERAL jsonb_array_elements(period.schedule) AS entry(value)
      WHERE period.consultant_id = p_consultant_id
        AND period.week_start = date_trunc('week', p_starts_at AT TIME ZONE period.time_zone)::date
        AND extract(isodow FROM p_starts_at AT TIME ZONE period.time_zone)::integer
          = (entry.value->>'iso_weekday')::integer
        AND p_starts_at AT TIME ZONE period.time_zone
          >= (p_starts_at AT TIME ZONE period.time_zone)::date + (entry.value->>'starts_local')::time
        AND p_ends_at AT TIME ZONE period.time_zone
          <= (p_starts_at AT TIME ZONE period.time_zone)::date + (entry.value->>'ends_local')::time
        AND p_ends_at AT TIME ZONE period.time_zone >= p_starts_at AT TIME ZONE period.time_zone
    ) THEN
      RETURN false;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1
    FROM public.consultant_working_hours AS hours
    WHERE hours.consultant_id = p_consultant_id
      AND extract(isodow FROM p_starts_at AT TIME ZONE hours.time_zone) = hours.iso_weekday
      AND p_starts_at AT TIME ZONE hours.time_zone
        >= (p_starts_at AT TIME ZONE hours.time_zone)::date + hours.starts_local
      AND p_ends_at AT TIME ZONE hours.time_zone
        <= (p_starts_at AT TIME ZONE hours.time_zone)::date + hours.ends_local
      AND p_ends_at AT TIME ZONE hours.time_zone >= p_starts_at AT TIME ZONE hours.time_zone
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

CREATE OR REPLACE FUNCTION public.enforce_consultation_session_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  subject_ids text[];
  excluded_session_id uuid;
BEGIN
  IF NEW.status NOT IN ('scheduled', 'awaiting_consultant', 'awaiting_student') THEN
    RETURN NEW;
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

  IF NOT public.consultation_slot_is_valid(
    NEW.assigned_consultant_id, NEW.starts_at, NEW.ends_at, subject_ids, excluded_session_id
  ) THEN
    RAISE EXCEPTION 'The consultant, subject, schedule, or appointment time is no longer valid.';
  END IF;

  IF TG_OP = 'INSERT'
     AND NEW.rescheduled_from IS NULL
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

ALTER TABLE public.consultant_schedule_change_requests
  ADD COLUMN schedule_period_id uuid,
  ADD CONSTRAINT consultant_schedule_change_requests_period_fkey
    FOREIGN KEY (schedule_period_id) REFERENCES public.consultant_schedule_periods(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE public.consultation_sessions
  ADD COLUMN reschedule_offer_expires_at timestamptz(6);

CREATE INDEX consultation_sessions_pending_offer_expiry_idx
  ON public.consultation_sessions (reschedule_offer_expires_at)
  WHERE status = 'awaiting_student' AND reschedule_offer_expires_at IS NOT NULL;

DROP INDEX public.consultant_schedule_one_pending_idx;
CREATE UNIQUE INDEX consultant_schedule_one_pending_legacy_idx
  ON public.consultant_schedule_change_requests (consultant_id)
  WHERE status = 'pending' AND schedule_period_id IS NULL;
CREATE UNIQUE INDEX consultant_schedule_one_pending_period_idx
  ON public.consultant_schedule_change_requests (consultant_id, schedule_period_id)
  WHERE status = 'pending' AND schedule_period_id IS NOT NULL;

CREATE TABLE public.consultation_schedule_conflict_preferences (
  conflict_id uuid NOT NULL,
  willing boolean NOT NULL,
  availability jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT consultation_schedule_conflict_preferences_pkey PRIMARY KEY (conflict_id),
  CONSTRAINT consultation_schedule_conflict_preferences_conflict_fkey
    FOREIGN KEY (conflict_id) REFERENCES public.consultation_schedule_conflicts(id)
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT consultation_schedule_conflict_preferences_availability_check
    CHECK (jsonb_typeof(availability) = 'array')
);

UPDATE public.consultation_booking_settings
SET minimum_notice = greatest(minimum_notice, interval '12 hours'),
    break_minutes = greatest(break_minutes, 15),
    updated_at = now()
WHERE singleton;

ALTER TABLE public.consultation_booking_settings
  DROP CONSTRAINT consultation_booking_settings_notice_check,
  DROP CONSTRAINT consultation_booking_settings_break_check,
  ADD CONSTRAINT consultation_booking_settings_notice_check
    CHECK (minimum_notice >= interval '12 hours'),
  ADD CONSTRAINT consultation_booking_settings_break_check
    CHECK (break_minutes BETWEEN 15 AND 120);

COMMIT;
