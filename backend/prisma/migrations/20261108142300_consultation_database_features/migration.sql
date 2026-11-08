BEGIN;

-- One-time supplemental DDL for the custom PostgreSQL target, after the Prisma
-- baseline has created the consultation tables. This file is not a Supabase
-- migration and has not been applied to any database.
--
-- Prisma owns the model columns, enums, foreign keys, primary/unique keys, and
-- ordinary indexes represented in schema.prisma. This file owns only the
-- generated session duration, source CHECK/partial-index behavior, and
-- database triggers that Prisma cannot represent. Prisma's target-schema
-- baseline creates public.consultation_messages before this script is run.

CREATE OR REPLACE FUNCTION public.enforce_consultation_message_participant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.consultation_sessions AS session
    JOIN public.consultation_requests AS request
      ON request.id = session.consultation_request_id
    LEFT JOIN public.consultant_profiles AS consultant
      ON consultant.user_id = session.assigned_consultant_id
    WHERE session.id = NEW.session_id
      AND (
        (
          request.user_id = NEW.sender_user_id
          AND EXISTS (
            SELECT 1 FROM public.user_roles AS role_row
            WHERE role_row.user_id = NEW.sender_user_id
              AND role_row.role = 'student'::public.app_role
          )
        )
        OR (
          session.assigned_consultant_id = NEW.sender_user_id
          AND consultant.active
          AND EXISTS (
            SELECT 1 FROM public.user_roles AS role_row
            WHERE role_row.user_id = NEW.sender_user_id
              AND role_row.role = 'consultant'::public.app_role
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'Only the consultation student or assigned active consultant may send a message.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consultation_messages_check_participant ON public.consultation_messages;
CREATE TRIGGER consultation_messages_check_participant
BEFORE INSERT OR UPDATE OF session_id, sender_user_id
ON public.consultation_messages
FOR EACH ROW EXECUTE FUNCTION public.enforce_consultation_message_participant();

ALTER TABLE public.consultation_sessions
  ADD COLUMN duration_minutes integer
  GENERATED ALWAYS AS ((extract(epoch FROM (ends_at - starts_at)) / 60)::integer) STORED;

ALTER TABLE public.consultation_sessions
  ADD CONSTRAINT consultation_sessions_ends_at_check CHECK (ends_at > starts_at),
  ADD CONSTRAINT consultation_sessions_duration_minutes_check
    CHECK (duration_minutes > 0 AND ends_at = starts_at + make_interval(mins => duration_minutes)),
  ADD CONSTRAINT consultation_sessions_time_zone_check
    CHECK (char_length(time_zone) BETWEEN 1 AND 100),
  ADD CONSTRAINT consultation_sessions_meeting_url_check
    CHECK (meeting_url IS NULL OR char_length(meeting_url) BETWEEN 9 AND 2000),
  ADD CONSTRAINT consultation_sessions_location_check
    CHECK (location IS NULL OR char_length(location) BETWEEN 1 AND 500),
  ADD CONSTRAINT consultation_sessions_meeting_url_https_check
    CHECK (meeting_url IS NULL OR meeting_url ~* '^https://');

ALTER TABLE public.consultation_requests
  ADD CONSTRAINT consultation_requests_workflow_status_check CHECK (workflow_status IN (
    'legacy', 'awaiting_consultant', 'awaiting_student', 'confirmed', 'declined',
    'cancellation_requested', 'cancelled', 'completed', 'schedule_conflict'
  )),
  ADD CONSTRAINT consultation_requests_contact_detail_check
    CHECK (contact_detail IS NULL OR char_length(contact_detail) BETWEEN 2 AND 320);

ALTER TABLE public.consultant_profiles
  ADD CONSTRAINT consultant_profiles_schedule_revision_check CHECK (schedule_revision >= 0);

ALTER TABLE public.consultant_working_hours
  ADD CONSTRAINT consultant_working_hours_iso_weekday_check CHECK (iso_weekday BETWEEN 1 AND 7),
  ADD CONSTRAINT consultant_working_hours_time_zone_check CHECK (char_length(time_zone) BETWEEN 1 AND 100),
  ADD CONSTRAINT consultant_working_hours_range_check CHECK (ends_local > starts_local);

ALTER TABLE public.consultant_schedule_change_requests
  ADD CONSTRAINT consultant_schedule_change_requests_revision_check CHECK (base_schedule_revision >= 0),
  ADD CONSTRAINT consultant_schedule_change_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'stale')),
  ADD CONSTRAINT consultant_schedule_change_requests_review_check CHECK (
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status <> 'pending' AND reviewed_at IS NOT NULL)
  ),
  ADD CONSTRAINT consultant_schedule_change_requests_rejection_check
    CHECK (status = 'rejected' OR rejection_reason IS NULL);

ALTER TABLE public.consultant_schedule_history
  ADD CONSTRAINT consultant_schedule_history_action_check
    CHECK (action IN ('approved', 'rejected', 'stale', 'initial_import'));

ALTER TABLE public.consultation_booking_settings
  ADD CONSTRAINT consultation_booking_settings_singleton_check CHECK (singleton),
  ADD CONSTRAINT consultation_booking_settings_window_check CHECK (booking_window_days BETWEEN 1 AND 90),
  ADD CONSTRAINT consultation_booking_settings_notice_check CHECK (minimum_notice >= interval '0'),
  ADD CONSTRAINT consultation_booking_settings_break_check CHECK (break_minutes BETWEEN 0 AND 120);

ALTER TABLE public.consultation_schedule_conflicts
  ADD CONSTRAINT consultation_schedule_conflicts_status_check
    CHECK (status IN ('needs_replacement', 'resolved', 'cancelled'));

ALTER TABLE public.consultation_cancellation_requests
  ADD CONSTRAINT consultation_cancellation_requests_reason_check
    CHECK (reason IS NULL OR char_length(reason) <= 2000),
  ADD CONSTRAINT consultation_cancellation_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected')),
  ADD CONSTRAINT consultation_cancellation_requests_decision_check CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR (status <> 'pending' AND decided_at IS NOT NULL)
  );

ALTER TABLE public.consultation_session_events
  ADD CONSTRAINT consultation_session_events_event_type_check CHECK (event_type IN (
    'scheduled', 'status_changed', 'rescheduled', 'booking_submitted',
    'consultant_decision', 'reschedule_proposed', 'student_response',
    'cancellation_requested', 'schedule_conflict'
  ));

ALTER TABLE public.in_app_notifications
  ADD CONSTRAINT in_app_notifications_event_type_check CHECK (event_type IN (
    'booking_submitted', 'consultant_decision', 'reschedule_proposed',
    'student_response', 'booking_confirmed', 'appointment_completed',
    'cancellation', 'schedule_conflict', 'schedule_change_submitted',
    'schedule_change_decision', 'application_decision', 'invitation_status'
  )),
  ADD CONSTRAINT in_app_notifications_payload_check CHECK (jsonb_typeof(payload) = 'object');

CREATE UNIQUE INDEX consultant_schedule_one_pending_idx
  ON public.consultant_schedule_change_requests (consultant_id)
  WHERE status = 'pending';
CREATE UNIQUE INDEX consultation_cancellation_one_pending_idx
  ON public.consultation_cancellation_requests (session_id)
  WHERE status = 'pending';
CREATE INDEX consultation_sessions_consultant_start_idx
  ON public.consultation_sessions (assigned_consultant_id, starts_at)
  WHERE status = 'scheduled';
CREATE INDEX in_app_notifications_recipient_unread_idx
  ON public.in_app_notifications (recipient_user_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE OR REPLACE FUNCTION public.consultation_schedule_is_valid(p_schedule jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  item jsonb;
  weekday_value integer;
  start_value time;
  end_value time;
  zone_value text;
BEGIN
  IF p_schedule IS NULL OR jsonb_typeof(p_schedule) <> 'array'
     OR jsonb_array_length(p_schedule) > 21 THEN
    RETURN false;
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_schedule)
  LOOP
    IF jsonb_typeof(item) <> 'object'
       OR (item - 'iso_weekday' - 'starts_local' - 'ends_local' - 'time_zone') <> '{}'::jsonb
       OR NOT (item ?& ARRAY['iso_weekday', 'starts_local', 'ends_local', 'time_zone']) THEN
      RETURN false;
    END IF;

    BEGIN
      weekday_value := (item->>'iso_weekday')::integer;
      start_value := (item->>'starts_local')::time;
      end_value := (item->>'ends_local')::time;
      zone_value := item->>'time_zone';
    EXCEPTION WHEN others THEN
      RETURN false;
    END;

    IF weekday_value IS NULL OR start_value IS NULL OR end_value IS NULL
       OR weekday_value NOT BETWEEN 1 AND 7 OR start_value >= end_value
       OR zone_value IS NULL OR char_length(zone_value) NOT BETWEEN 1 AND 100
       OR NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_timezone_names AS zone WHERE zone.name = zone_value
       ) THEN
      RETURN false;
    END IF;
  END LOOP;

  IF (SELECT count(DISTINCT value->>'time_zone') FROM jsonb_array_elements(p_schedule)) > 1 THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_schedule) WITH ORDINALITY AS first(value, ordinal)
    JOIN jsonb_array_elements(p_schedule) WITH ORDINALITY AS second(value, ordinal)
      ON first.ordinal < second.ordinal
    WHERE (first.value->>'iso_weekday')::integer = (second.value->>'iso_weekday')::integer
      AND (first.value->>'starts_local')::time < (second.value->>'ends_local')::time
      AND (first.value->>'ends_local')::time > (second.value->>'starts_local')::time
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

ALTER TABLE public.consultant_schedule_change_requests
  ADD CONSTRAINT consultant_schedule_change_requests_schedule_check
  CHECK (public.consultation_schedule_is_valid(proposed_schedule));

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
AS $$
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
$$;

CREATE OR REPLACE FUNCTION public.enforce_consultation_working_hours()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.iso_weekday NOT BETWEEN 1 AND 7 OR NEW.starts_local >= NEW.ends_local
     OR char_length(NEW.time_zone) NOT BETWEEN 1 AND 100
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_timezone_names AS zone WHERE zone.name = NEW.time_zone
     ) THEN
    RAISE EXCEPTION 'The consultant working-hours entry is invalid.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.consultant_working_hours AS hours
    WHERE hours.consultant_id = NEW.consultant_id
      AND hours.iso_weekday = NEW.iso_weekday
      AND hours.id IS DISTINCT FROM NEW.id
      AND hours.starts_local < NEW.ends_local
      AND hours.ends_local > NEW.starts_local
  ) THEN
    RAISE EXCEPTION 'Consultant working-hour entries cannot overlap.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.consultant_working_hours AS hours
    WHERE hours.consultant_id = NEW.consultant_id
      AND hours.time_zone <> NEW.time_zone
      AND hours.id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION 'Use one time zone for all consultant working hours.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_consultation_session_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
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

  IF TG_OP = 'INSERT' THEN
    excluded_session_id := NEW.rescheduled_from;
  ELSE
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

  IF NOT EXISTS (
    SELECT 1
    FROM public.consultant_working_hours AS hours
    WHERE hours.consultant_id = NEW.assigned_consultant_id
      AND hours.time_zone = NEW.time_zone
      AND extract(isodow FROM NEW.starts_at AT TIME ZONE hours.time_zone) = hours.iso_weekday
      AND NEW.starts_at AT TIME ZONE hours.time_zone
        >= (NEW.starts_at AT TIME ZONE hours.time_zone)::date + hours.starts_local
      AND NEW.ends_at AT TIME ZONE hours.time_zone
        <= (NEW.starts_at AT TIME ZONE hours.time_zone)::date + hours.ends_local
  ) THEN
    RAISE EXCEPTION 'Appointment time zone must match the approved consultant schedule.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_consultation_request_state(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  next_workflow text;
  latest_status public.consultation_session_status;
  has_active boolean;
BEGIN
  IF p_request_id IS NULL THEN
    RETURN;
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.consultation_sessions AS session
      WHERE session.consultation_request_id = p_request_id
        AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
    ),
    (
      SELECT session.status
      FROM public.consultation_sessions AS session
      WHERE session.consultation_request_id = p_request_id
      ORDER BY session.created_at DESC, session.id DESC
      LIMIT 1
    )
  INTO has_active, latest_status;

  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
    WHERE session.consultation_request_id = p_request_id
      AND conflict.status = 'needs_replacement'
      AND session.starts_at > now()
  ) THEN
    next_workflow := 'schedule_conflict';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id AND session.status = 'awaiting_student'
  ) THEN
    next_workflow := 'awaiting_student';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id AND session.status = 'awaiting_consultant'
  ) THEN
    next_workflow := 'awaiting_consultant';
  ELSIF EXISTS (
    SELECT 1
    FROM public.consultation_cancellation_requests AS cancellation
    JOIN public.consultation_sessions AS session ON session.id = cancellation.session_id
    WHERE session.consultation_request_id = p_request_id AND cancellation.status = 'pending'
  ) THEN
    next_workflow := 'cancellation_requested';
  ELSIF has_active THEN
    next_workflow := 'confirmed';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id AND session.status = 'completed'
  ) THEN
    next_workflow := 'completed';
  ELSIF latest_status = 'cancelled' THEN
    next_workflow := 'cancelled';
  ELSIF latest_status = 'declined' THEN
    next_workflow := 'declined';
  ELSE
    next_workflow := 'legacy';
  END IF;

  UPDATE public.consultation_requests AS request
  SET workflow_status = next_workflow,
      status = CASE
        WHEN next_workflow = 'completed'
        THEN 'completed'::public.consultation_request_status
        ELSE request.status
      END
  WHERE request.id = p_request_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_consultation_session_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  conflict_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('cancelled', 'completed', 'rescheduled') THEN
    conflict_status := CASE WHEN NEW.status = 'rescheduled' THEN 'resolved' ELSE 'cancelled' END;
    UPDATE public.consultation_schedule_conflicts
    SET status = conflict_status, resolved_at = now()
    WHERE session_id = NEW.id AND status = 'needs_replacement';
  END IF;

  PERFORM public.refresh_consultation_request_state(NEW.consultation_request_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_consultation_conflict_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  request_id uuid;
BEGIN
  SELECT consultation_request_id INTO request_id
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;
  PERFORM public.refresh_consultation_request_state(request_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_consultation_cancellation_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  request_id uuid;
BEGIN
  SELECT consultation_request_id INTO request_id
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;
  PERFORM public.refresh_consultation_request_state(request_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_consultation_session_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consultant_working_hours_validate ON public.consultant_working_hours;
CREATE TRIGGER consultant_working_hours_validate
BEFORE INSERT OR UPDATE ON public.consultant_working_hours
FOR EACH ROW EXECUTE FUNCTION public.enforce_consultation_working_hours();

DROP TRIGGER IF EXISTS consultation_sessions_validate_schedule ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_validate_schedule
BEFORE INSERT OR UPDATE OF assigned_consultant_id, starts_at, ends_at, time_zone, status
ON public.consultation_sessions
FOR EACH ROW EXECUTE FUNCTION public.enforce_consultation_session_schedule();

DROP TRIGGER IF EXISTS consultation_sessions_set_updated_at ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_set_updated_at
BEFORE UPDATE ON public.consultation_sessions
FOR EACH ROW EXECUTE FUNCTION public.set_consultation_session_updated_at();

DROP TRIGGER IF EXISTS consultation_session_sync_request ON public.consultation_sessions;
CREATE TRIGGER consultation_session_sync_request
AFTER INSERT OR UPDATE OF status ON public.consultation_sessions
FOR EACH ROW EXECUTE FUNCTION public.sync_consultation_session_request_state();

DROP TRIGGER IF EXISTS consultation_conflict_sync_request ON public.consultation_schedule_conflicts;
CREATE TRIGGER consultation_conflict_sync_request
AFTER INSERT OR UPDATE OF status ON public.consultation_schedule_conflicts
FOR EACH ROW EXECUTE FUNCTION public.sync_consultation_conflict_request_state();

DROP TRIGGER IF EXISTS consultation_cancellation_sync_request ON public.consultation_cancellation_requests;
CREATE TRIGGER consultation_cancellation_sync_request
AFTER INSERT OR UPDATE OF status ON public.consultation_cancellation_requests
FOR EACH ROW EXECUTE FUNCTION public.sync_consultation_cancellation_request_state();

COMMIT;
