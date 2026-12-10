BEGIN;

CREATE TYPE public.consultation_session_operational_state AS ENUM (
  'operational',
  'historical',
  'unclassified'
);

ALTER TABLE public.consultation_sessions
  ADD COLUMN operational_state public.consultation_session_operational_state
    NOT NULL DEFAULT 'unclassified';

CREATE OR REPLACE FUNCTION public.enforce_consultation_message_participant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.consultation_sessions AS session
    JOIN public.consultation_requests AS request
      ON request.id = session.consultation_request_id
    LEFT JOIN public.consultant_profiles AS consultant
      ON consultant.user_id = session.assigned_consultant_id
    WHERE session.id = NEW.session_id
      AND session.operational_state = 'operational'
      AND (
        (request.user_id = NEW.sender_user_id AND EXISTS (
          SELECT 1 FROM public.user_roles AS role_row
          WHERE role_row.user_id = NEW.sender_user_id
            AND role_row.role = 'student'::public.app_role
        ))
        OR (session.assigned_consultant_id = NEW.sender_user_id
          AND consultant.active AND EXISTS (
            SELECT 1 FROM public.user_roles AS role_row
            WHERE role_row.user_id = NEW.sender_user_id
              AND role_row.role = 'consultant'::public.app_role
          ))
      )
  ) THEN
    RAISE EXCEPTION 'Only an operational consultation student or assigned active consultant may send a message.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP INDEX public.consultation_sessions_workflow_idx;
CREATE INDEX consultation_sessions_workflow_idx
  ON public.consultation_sessions
    (assigned_consultant_id, operational_state, status, created_at);

CREATE INDEX consultation_sessions_operational_consultant_start_idx
  ON public.consultation_sessions (assigned_consultant_id, starts_at, ends_at)
  WHERE operational_state = 'operational'
    AND status IN ('scheduled', 'awaiting_consultant', 'awaiting_student');

DROP INDEX public.consultation_sessions_pending_offer_expiry_idx;
CREATE INDEX consultation_sessions_pending_offer_expiry_idx
  ON public.consultation_sessions (reschedule_offer_expires_at, id)
  WHERE operational_state = 'operational'
    AND status = 'awaiting_student'
    AND reschedule_offer_expires_at IS NOT NULL;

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
      AND session.operational_state = 'operational'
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
    p_consultant_id, p_starts_at, p_ends_at, p_subject_ids,
    p_exclude_session_id, NULL, false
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
    RAISE EXCEPTION USING ERRCODE = '55P03',
      MESSAGE = 'Consultant schedule is being changed; retry the session write.';
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.assigned_consultant_id IS DISTINCT FROM NEW.assigned_consultant_id
     AND NOT pg_catalog.pg_try_advisory_xact_lock(
       pg_catalog.hashtextextended(OLD.assigned_consultant_id::text, 321)
     ) THEN
    RAISE EXCEPTION USING ERRCODE = '55P03',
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
      SELECT id, rescheduled_from FROM public.consultation_sessions
      WHERE id = NEW.rescheduled_from
      UNION
      SELECT parent.id, parent.rescheduled_from
      FROM public.consultation_sessions AS parent
      JOIN ancestors AS child ON parent.id = child.rescheduled_from
    )
    SELECT id INTO excluded_session_id FROM ancestors
    WHERE rescheduled_from IS NULL LIMIT 1;
  ELSIF TG_OP = 'UPDATE' THEN
    excluded_session_id := NEW.id;
  END IF;

  apply_staged_schedule := TG_OP = 'INSERT' AND NEW.rescheduled_from IS NULL;
  IF NOT public.consultation_slot_is_valid(
    NEW.assigned_consultant_id, NEW.starts_at, NEW.ends_at, subject_ids,
    excluded_session_id, NEW.time_zone, apply_staged_schedule
  ) THEN
    RAISE EXCEPTION 'The consultant, subject, schedule, or appointment time is no longer valid.';
  END IF;

  IF apply_staged_schedule AND NEW.status = 'awaiting_consultant' AND (
    (extract(epoch FROM (NEW.ends_at - NEW.starts_at)) / 60)::integer
      <> ALL (ARRAY[15, 30, 45, 60, 90, 120]::integer[])
    OR extract(epoch FROM NEW.starts_at)::numeric % 900 <> 0
  ) THEN
    RAISE EXCEPTION 'Initial bookings require a supported duration and 15-minute start boundary.';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_consultation_request_state(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  next_workflow text;
  latest_status public.consultation_session_status;
  has_active boolean;
BEGIN
  IF p_request_id IS NULL THEN RETURN; END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.consultation_sessions AS session
      WHERE session.consultation_request_id = p_request_id
        AND session.operational_state = 'operational'
        AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
    ),
    (
      SELECT session.status
      FROM public.consultation_sessions AS session
      WHERE session.consultation_request_id = p_request_id
        AND session.operational_state = 'operational'
      ORDER BY session.created_at DESC, session.id DESC
      LIMIT 1
    )
  INTO has_active, latest_status;

  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
    WHERE session.consultation_request_id = p_request_id
      AND session.operational_state = 'operational'
      AND conflict.status = 'needs_replacement'
      AND session.starts_at > now()
  ) THEN
    next_workflow := 'schedule_conflict';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id
      AND session.operational_state = 'operational'
      AND session.status = 'awaiting_student'
  ) THEN
    next_workflow := 'awaiting_student';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id
      AND session.operational_state = 'operational'
      AND session.status = 'awaiting_consultant'
  ) THEN
    next_workflow := 'awaiting_consultant';
  ELSIF EXISTS (
    SELECT 1
    FROM public.consultation_cancellation_requests AS cancellation
    JOIN public.consultation_sessions AS session ON session.id = cancellation.session_id
    WHERE session.consultation_request_id = p_request_id
      AND session.operational_state = 'operational'
      AND cancellation.status = 'pending'
  ) THEN
    next_workflow := 'cancellation_requested';
  ELSIF has_active THEN
    next_workflow := 'confirmed';
  ELSIF EXISTS (
    SELECT 1 FROM public.consultation_sessions AS session
    WHERE session.consultation_request_id = p_request_id
      AND session.operational_state = 'operational'
      AND session.status = 'completed'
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
$function$;

CREATE OR REPLACE FUNCTION public.sync_consultation_session_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  conflict_resolution text;
BEGIN
  IF NEW.operational_state <> 'operational'
     AND (TG_OP = 'INSERT' OR OLD.operational_state <> 'operational') THEN
    RETURN NEW;
  END IF;

  IF NEW.operational_state = 'operational'
     AND TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('cancelled', 'completed') THEN
    conflict_resolution := CASE NEW.status
      WHEN 'cancelled' THEN 'appointment_cancelled'
      WHEN 'completed' THEN 'appointment_completed'
    END;
    UPDATE public.consultation_schedule_conflicts
    SET status = 'cancelled', resolution = conflict_resolution, resolved_at = pg_catalog.now()
    WHERE session_id = NEW.id AND status = 'needs_replacement';
  END IF;

  PERFORM public.refresh_consultation_request_state(NEW.consultation_request_id);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_consultation_conflict_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  request_id uuid;
  session_state public.consultation_session_operational_state;
BEGIN
  SELECT consultation_request_id, operational_state
  INTO request_id, session_state
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;
  IF session_state = 'operational' THEN
    PERFORM public.refresh_consultation_request_state(request_id);
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_consultation_cancellation_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  request_id uuid;
  session_state public.consultation_session_operational_state;
BEGIN
  SELECT consultation_request_id, operational_state
  INTO request_id, session_state
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;
  IF session_state = 'operational' THEN
    PERFORM public.refresh_consultation_request_state(request_id);
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.snapshot_consultation_response_deadline()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  configured_hours smallint;
  is_new_proposal boolean;
BEGIN
  IF NEW.operational_state <> 'operational' THEN RETURN NEW; END IF;
  IF NEW.status = 'awaiting_student' THEN
    IF TG_OP = 'INSERT' THEN
      is_new_proposal := true;
    ELSE
      is_new_proposal := OLD.status <> 'awaiting_student';
    END IF;
    IF is_new_proposal THEN
      SELECT reschedule_response_hours INTO configured_hours
      FROM public.consultation_booking_settings WHERE singleton;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Consultation response settings have not been initialized.';
      END IF;
      NEW.reschedule_response_hours := configured_hours;
      NEW.reschedule_offer_expires_at :=
        COALESCE(NEW.created_at, CURRENT_TIMESTAMP)
        + make_interval(hours => configured_hours::integer);
    ELSIF NEW.reschedule_response_hours IS DISTINCT FROM OLD.reschedule_response_hours
       OR NEW.reschedule_offer_expires_at IS DISTINCT FROM OLD.reschedule_offer_expires_at THEN
      RAISE EXCEPTION 'An existing consultation proposal deadline cannot be changed.';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_consultation_reminder_jobs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.operational_state = 'operational' AND NEW.status = 'awaiting_student' THEN
    INSERT INTO public.consultation_reminder_jobs (session_id, reminder_type, due_at, deadline_at)
    VALUES
      (NEW.id, 'email_24h', NEW.created_at + interval '24 hours', NEW.reschedule_offer_expires_at),
      (NEW.id, 'in_app_40h', NEW.created_at + interval '40 hours', NEW.reschedule_offer_expires_at)
    ON CONFLICT (session_id, reminder_type) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_consultation_reminder_job_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  proposal_created_at timestamptz(6);
  proposal_expires_at timestamptz(6);
  proposal_status public.consultation_session_status;
  proposal_state public.consultation_session_operational_state;
  offset_hours integer;
BEGIN
  SELECT created_at, reschedule_offer_expires_at, status, operational_state
  INTO proposal_created_at, proposal_expires_at, proposal_status, proposal_state
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;
  IF NOT FOUND OR proposal_state <> 'operational'
     OR proposal_status <> 'awaiting_student' OR proposal_expires_at IS NULL THEN
    RAISE EXCEPTION 'Reminder jobs require an operational student response proposal.';
  END IF;

  offset_hours := CASE NEW.reminder_type
    WHEN 'email_24h' THEN 24
    WHEN 'in_app_40h' THEN 40
    ELSE NULL
  END;
  IF offset_hours IS NULL THEN RAISE EXCEPTION 'Unsupported consultation reminder type.'; END IF;

  NEW.due_at := proposal_created_at + make_interval(hours => offset_hours);
  NEW.deadline_at := proposal_expires_at;
  IF NEW.due_at >= NEW.deadline_at OR NEW.deadline_at <= CURRENT_TIMESTAMP THEN
    NEW.status := 'skipped';
    NEW.claimed_at := NULL;
    NEW.sent_at := NULL;
    NEW.skipped_at := COALESCE(NEW.skipped_at, CURRENT_TIMESTAMP);
  ELSE
    NEW.status := 'pending';
    NEW.claimed_at := NULL;
    NEW.sent_at := NULL;
    NEW.skipped_at := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.skip_inactive_consultation_reminder_jobs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.operational_state = 'operational'
     AND OLD.status = 'awaiting_student'
     AND (NEW.status <> 'awaiting_student' OR NEW.operational_state <> 'operational') THEN
    UPDATE public.consultation_reminder_jobs
    SET status = 'skipped', claimed_at = NULL, skipped_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    WHERE session_id = NEW.id AND status IN ('pending', 'processing');
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_consultation_session_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.operational_state = 'operational' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.activate_schedule_after_conflict_resolution()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.status = 'needs_replacement'
     AND NEW.status IN ('resolved', 'cancelled')
     AND EXISTS (
       SELECT 1 FROM public.consultation_sessions AS session
       WHERE session.id = NEW.session_id
         AND session.operational_state = 'operational'
     ) THEN
    PERFORM public.activate_consultation_schedule_change(NEW.schedule_change_request_id);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER consultation_sessions_create_reminder_jobs
  ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_create_reminder_jobs
AFTER INSERT OR UPDATE OF status, operational_state
ON public.consultation_sessions
FOR EACH ROW
WHEN (NEW.status = 'awaiting_student' AND NEW.operational_state = 'operational')
EXECUTE FUNCTION public.create_consultation_reminder_jobs();

DROP TRIGGER consultation_sessions_snapshot_response_deadline
  ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_snapshot_response_deadline
BEFORE INSERT OR UPDATE OF status, operational_state,
  reschedule_response_hours, reschedule_offer_expires_at
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.snapshot_consultation_response_deadline();

DROP TRIGGER consultation_sessions_validate_schedule
  ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_validate_schedule
BEFORE INSERT OR UPDATE OF assigned_consultant_id, starts_at, ends_at,
  time_zone, status, operational_state
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.enforce_consultation_session_schedule();

DROP TRIGGER consultation_session_sync_request
  ON public.consultation_sessions;
CREATE TRIGGER consultation_session_sync_request
AFTER INSERT OR UPDATE OF status, operational_state
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.sync_consultation_session_request_state();

DROP TRIGGER consultation_sessions_skip_inactive_reminder_jobs
  ON public.consultation_sessions;
CREATE TRIGGER consultation_sessions_skip_inactive_reminder_jobs
AFTER UPDATE OF status, operational_state
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.skip_inactive_consultation_reminder_jobs();

DROP TRIGGER consultation_conflict_sync_request
  ON public.consultation_schedule_conflicts;
CREATE TRIGGER consultation_conflict_sync_request
AFTER INSERT OR UPDATE OF status
ON public.consultation_schedule_conflicts
FOR EACH ROW
EXECUTE FUNCTION public.sync_consultation_conflict_request_state();

DROP TRIGGER consultation_cancellation_sync_request
  ON public.consultation_cancellation_requests;
CREATE TRIGGER consultation_cancellation_sync_request
AFTER INSERT OR UPDATE OF status
ON public.consultation_cancellation_requests
FOR EACH ROW
EXECUTE FUNCTION public.sync_consultation_cancellation_request_state();

-- Existing sessions are deliberately unclassified, so none currently qualifies
-- as live workflow state. Preserve request.status and recompute its derived
-- workflow label from the new operational classification.
UPDATE public.consultation_requests
SET workflow_status = 'legacy';

COMMIT;
