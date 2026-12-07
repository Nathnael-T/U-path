BEGIN;

ALTER TABLE public.consultant_schedule_change_requests
  ADD COLUMN scope text NOT NULL DEFAULT 'recurring',
  ADD COLUMN week_start date,
  ADD COLUMN approved_at timestamptz(6),
  ADD COLUMN activated_at timestamptz(6);

UPDATE public.consultant_schedule_change_requests AS request
SET scope = 'weekly_exception',
    week_start = period.week_start
FROM public.consultant_schedule_periods AS period
WHERE request.schedule_period_id = period.id;

UPDATE public.consultant_schedule_change_requests
SET status = CASE status
      WHEN 'pending' THEN 'pending_admin'
      WHEN 'approved' THEN 'activated'
      ELSE status
    END,
    approved_at = CASE
      WHEN status = 'approved' THEN COALESCE(reviewed_at, requested_at)
      ELSE NULL
    END,
    activated_at = CASE
      WHEN status = 'approved' THEN COALESCE(reviewed_at, requested_at)
      ELSE NULL
    END;

UPDATE public.consultant_schedule_change_requests
SET schedule_period_id = NULL
WHERE status <> 'activated';

ALTER TABLE public.consultant_schedule_change_requests
  ALTER COLUMN status SET DEFAULT 'pending_admin',
  DROP CONSTRAINT consultant_schedule_change_requests_status_check,
  DROP CONSTRAINT consultant_schedule_change_requests_review_check,
  DROP CONSTRAINT consultant_schedule_change_requests_rejection_check,
  ADD CONSTRAINT consultant_schedule_change_requests_status_check
    CHECK (status IN (
      'pending_admin', 'approved_pending_resolution', 'rejected', 'stale', 'activated'
    )),
  ADD CONSTRAINT consultant_schedule_change_requests_scope_check
    CHECK (
      (scope = 'recurring' AND week_start IS NULL AND schedule_period_id IS NULL)
      OR (
        scope = 'weekly_exception'
        AND week_start IS NOT NULL
        AND extract(isodow FROM week_start) = 1
        AND (
          (status = 'activated' AND schedule_period_id IS NOT NULL)
          OR (status <> 'activated' AND schedule_period_id IS NULL)
        )
      )
    ),
  ADD CONSTRAINT consultant_schedule_change_requests_lifecycle_check
    CHECK (
      (
        status = 'pending_admin'
        AND reviewed_by IS NULL
        AND reviewed_at IS NULL
        AND approved_at IS NULL
        AND activated_at IS NULL
      )
      OR (
        status = 'approved_pending_resolution'
        AND reviewed_by IS NOT NULL
        AND reviewed_at IS NOT NULL
        AND approved_at IS NOT NULL
        AND activated_at IS NULL
      )
      OR (
        status IN ('rejected', 'stale')
        AND reviewed_at IS NOT NULL
        AND approved_at IS NULL
        AND activated_at IS NULL
      )
      OR (
        status = 'activated'
        AND reviewed_at IS NOT NULL
        AND approved_at IS NOT NULL
        AND activated_at IS NOT NULL
      )
    ),
  ADD CONSTRAINT consultant_schedule_change_requests_rejection_check
    CHECK (status = 'rejected' OR rejection_reason IS NULL);

ALTER TABLE public.consultant_schedule_history
  DROP CONSTRAINT consultant_schedule_history_action_check,
  ADD CONSTRAINT consultant_schedule_history_action_check
    CHECK (action IN (
      'approved',
      'approved_pending_resolution',
      'activated',
      'rejected',
      'stale',
      'initial_import'
    ));

DROP INDEX IF EXISTS public.consultant_schedule_one_pending_idx;
DROP INDEX IF EXISTS public.consultant_schedule_one_pending_legacy_idx;
DROP INDEX IF EXISTS public.consultant_schedule_one_pending_period_idx;

DO $block$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.consultant_schedule_change_requests
    WHERE status IN ('pending_admin', 'approved_pending_resolution')
    GROUP BY consultant_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce one unresolved schedule change per consultant: resolve duplicate requests first.';
  END IF;
END;
$block$;

CREATE UNIQUE INDEX consultant_schedule_one_unresolved_idx
  ON public.consultant_schedule_change_requests (consultant_id)
  WHERE status IN ('pending_admin', 'approved_pending_resolution');

ALTER TABLE public.consultation_booking_settings
  ADD COLUMN reschedule_response_hours smallint NOT NULL DEFAULT 48,
  ADD CONSTRAINT consultation_booking_settings_response_hours_check
    CHECK (reschedule_response_hours BETWEEN 24 AND 72);

ALTER TABLE public.consultation_sessions
  ADD COLUMN reschedule_response_hours smallint;

UPDATE public.consultation_sessions
SET reschedule_response_hours = CASE
  WHEN reschedule_offer_expires_at IS NULL THEN 48
  ELSE GREATEST(
    24,
    LEAST(
      72,
      CEIL(extract(epoch FROM (reschedule_offer_expires_at - created_at)) / 3600)::integer
    )
  )
END
WHERE status = 'awaiting_student';

UPDATE public.consultation_sessions
SET reschedule_offer_expires_at =
      created_at + make_interval(hours => reschedule_response_hours::integer)
WHERE status = 'awaiting_student'
  AND reschedule_offer_expires_at IS NULL;

ALTER TABLE public.consultation_sessions
  ADD CONSTRAINT consultation_sessions_reschedule_response_hours_check
    CHECK (
      reschedule_response_hours IS NULL
      OR reschedule_response_hours BETWEEN 24 AND 72
    ),
  ADD CONSTRAINT consultation_sessions_reschedule_deadline_check
    CHECK (
      status <> 'awaiting_student'
      OR (
        reschedule_response_hours IS NOT NULL
        AND reschedule_offer_expires_at IS NOT NULL
      )
    );

ALTER TABLE public.consultation_schedule_conflicts
  ADD COLUMN original_session_id uuid,
  ADD COLUMN original_booking_at timestamptz(6),
  ADD COLUMN resolution text;

WITH RECURSIVE lineage(
  conflict_id,
  session_id,
  parent_session_id,
  booking_at,
  path
) AS (
  SELECT
    conflict.id,
    session.id,
    session.rescheduled_from,
    session.created_at,
    ARRAY[session.id]::uuid[]
  FROM public.consultation_schedule_conflicts AS conflict
  JOIN public.consultation_sessions AS session ON session.id = conflict.session_id

  UNION ALL

  SELECT
    lineage.conflict_id,
    parent.id,
    parent.rescheduled_from,
    parent.created_at,
    lineage.path || parent.id
  FROM lineage
  JOIN public.consultation_sessions AS parent
    ON parent.id = lineage.parent_session_id
  WHERE NOT parent.id = ANY(lineage.path)
),
roots AS (
  SELECT DISTINCT ON (conflict_id)
    conflict_id,
    session_id AS original_session_id,
    booking_at AS original_booking_at
  FROM lineage
  WHERE parent_session_id IS NULL
  ORDER BY conflict_id, cardinality(path) DESC
)
UPDATE public.consultation_schedule_conflicts AS conflict
SET original_session_id = roots.original_session_id,
    original_booking_at = roots.original_booking_at
FROM roots
WHERE conflict.id = roots.conflict_id;

DO $block$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts
    WHERE original_session_id IS NULL OR original_booking_at IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot preserve original booking timestamps: a conflict has broken or cyclic session lineage.';
  END IF;
END;
$block$;

UPDATE public.consultation_schedule_conflicts AS conflict
SET resolution = CASE
  WHEN conflict.status = 'resolved' THEN 'legacy_resolved'
  WHEN session.status = 'cancelled' THEN 'appointment_cancelled'
  ELSE 'legacy_cancelled'
END
FROM public.consultation_sessions AS session
WHERE session.id = conflict.session_id
  AND conflict.status IN ('resolved', 'cancelled');

ALTER TABLE public.consultation_schedule_conflicts
  ALTER COLUMN original_session_id SET NOT NULL,
  ALTER COLUMN original_booking_at SET NOT NULL,
  ADD CONSTRAINT consultation_schedule_conflicts_original_session_fkey
    FOREIGN KEY (original_session_id) REFERENCES public.consultation_sessions(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  DROP CONSTRAINT consultation_schedule_conflicts_status_check,
  ADD CONSTRAINT consultation_schedule_conflicts_status_check
    CHECK (status IN ('needs_replacement', 'resolved', 'cancelled')),
  ADD CONSTRAINT consultation_schedule_conflicts_resolution_check
    CHECK (
      (status = 'needs_replacement' AND resolution IS NULL)
      OR (
        status IN ('resolved', 'cancelled')
        AND resolution IN (
          'replacement_accepted',
          'student_declined',
          'offer_expired',
          'appointment_cancelled',
          'legacy_resolved',
          'legacy_cancelled'
        )
      )
    );

DROP INDEX IF EXISTS public.consultation_schedule_conflicts_queue_idx;
CREATE INDEX consultation_schedule_conflicts_queue_idx
  ON public.consultation_schedule_conflicts (
    consultant_id,
    status,
    original_booking_at,
    created_at,
    id
  );

CREATE OR REPLACE FUNCTION public.set_consultation_conflict_original_booking()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  root_session_id uuid;
  root_booking_at timestamptz(6);
BEGIN
  WITH RECURSIVE ancestors(id, parent_id, created_at, path) AS (
    SELECT
      session.id,
      session.rescheduled_from,
      session.created_at,
      ARRAY[session.id]::uuid[]
    FROM public.consultation_sessions AS session
    WHERE session.id = NEW.session_id

    UNION ALL

    SELECT
      parent.id,
      parent.rescheduled_from,
      parent.created_at,
      ancestors.path || parent.id
    FROM ancestors
    JOIN public.consultation_sessions AS parent ON parent.id = ancestors.parent_id
    WHERE NOT parent.id = ANY(ancestors.path)
  )
  SELECT id, created_at
  INTO root_session_id, root_booking_at
  FROM ancestors
  WHERE parent_id IS NULL
  ORDER BY cardinality(path) DESC
  LIMIT 1;

  IF root_session_id IS NULL THEN
    RAISE EXCEPTION 'A schedule conflict must have an unbroken appointment lineage.';
  END IF;

  NEW.original_session_id := root_session_id;
  NEW.original_booking_at := root_booking_at;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER consultation_schedule_conflicts_set_original_booking
BEFORE INSERT OR UPDATE OF session_id, original_session_id, original_booking_at
ON public.consultation_schedule_conflicts
FOR EACH ROW
EXECUTE FUNCTION public.set_consultation_conflict_original_booking();

CREATE OR REPLACE FUNCTION public.snapshot_consultation_response_deadline()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  configured_hours smallint;
  is_new_proposal boolean;
BEGIN
  IF NEW.status = 'awaiting_student' THEN
    IF TG_OP = 'INSERT' THEN
      is_new_proposal := true;
    ELSE
      is_new_proposal := OLD.status <> 'awaiting_student';
    END IF;

    IF is_new_proposal THEN
      SELECT reschedule_response_hours
      INTO configured_hours
      FROM public.consultation_booking_settings
      WHERE singleton;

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

CREATE TRIGGER consultation_sessions_snapshot_response_deadline
BEFORE INSERT OR UPDATE OF status, reschedule_response_hours, reschedule_offer_expires_at
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.snapshot_consultation_response_deadline();

CREATE TABLE public.consultation_reminder_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  reminder_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  due_at timestamptz(6) NOT NULL,
  deadline_at timestamptz(6) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  claimed_at timestamptz(6),
  sent_at timestamptz(6),
  skipped_at timestamptz(6),
  last_error text,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT consultation_reminder_jobs_pkey PRIMARY KEY (id),
  CONSTRAINT consultation_reminder_jobs_session_type_key UNIQUE (session_id, reminder_type),
  CONSTRAINT consultation_reminder_jobs_session_fkey
    FOREIGN KEY (session_id) REFERENCES public.consultation_sessions(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT consultation_reminder_jobs_type_check
    CHECK (reminder_type IN ('email_24h', 'in_app_40h')),
  CONSTRAINT consultation_reminder_jobs_status_check
    CHECK (status IN ('pending', 'processing', 'sent', 'skipped')),
  CONSTRAINT consultation_reminder_jobs_attempts_check CHECK (attempts >= 0),
  CONSTRAINT consultation_reminder_jobs_claim_check
    CHECK ((status = 'processing') = (claimed_at IS NOT NULL)),
  CONSTRAINT consultation_reminder_jobs_sent_check
    CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT consultation_reminder_jobs_skipped_check
    CHECK ((status = 'skipped') = (skipped_at IS NOT NULL)),
  CONSTRAINT consultation_reminder_jobs_deadline_check
    CHECK (due_at < deadline_at OR status = 'skipped')
);

CREATE INDEX consultation_reminder_jobs_due_idx
  ON public.consultation_reminder_jobs (status, due_at, id);

INSERT INTO public.consultation_reminder_jobs (
  session_id,
  reminder_type,
  status,
  due_at,
  deadline_at,
  skipped_at
)
SELECT
  session.id,
  reminder.reminder_type,
  CASE
    WHEN session.reschedule_offer_expires_at <= CURRENT_TIMESTAMP
      OR session.created_at + make_interval(hours => reminder.offset_hours)
        >= session.reschedule_offer_expires_at
    THEN 'skipped'
    ELSE 'pending'
  END,
  session.created_at + make_interval(hours => reminder.offset_hours),
  session.reschedule_offer_expires_at,
  CASE
    WHEN session.reschedule_offer_expires_at <= CURRENT_TIMESTAMP
      OR session.created_at + make_interval(hours => reminder.offset_hours)
        >= session.reschedule_offer_expires_at
    THEN CURRENT_TIMESTAMP
    ELSE NULL
  END
FROM public.consultation_sessions AS session
CROSS JOIN (VALUES ('email_24h', 24), ('in_app_40h', 40))
  AS reminder(reminder_type, offset_hours)
WHERE session.status = 'awaiting_student'
ON CONFLICT (session_id, reminder_type) DO NOTHING;

CREATE OR REPLACE FUNCTION public.set_consultation_reminder_job_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  proposal_created_at timestamptz(6);
  proposal_expires_at timestamptz(6);
  proposal_status public.consultation_session_status;
  offset_hours integer;
BEGIN
  SELECT created_at, reschedule_offer_expires_at, status
  INTO proposal_created_at, proposal_expires_at, proposal_status
  FROM public.consultation_sessions
  WHERE id = NEW.session_id;

  IF NOT FOUND
     OR proposal_status <> 'awaiting_student'
     OR proposal_expires_at IS NULL THEN
    RAISE EXCEPTION 'Reminder jobs require an active student response proposal.';
  END IF;

  offset_hours := CASE NEW.reminder_type
    WHEN 'email_24h' THEN 24
    WHEN 'in_app_40h' THEN 40
    ELSE NULL
  END;

  IF offset_hours IS NULL THEN
    RAISE EXCEPTION 'Unsupported consultation reminder type.';
  END IF;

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

CREATE TRIGGER consultation_reminder_jobs_set_schedule
BEFORE INSERT
ON public.consultation_reminder_jobs
FOR EACH ROW
EXECUTE FUNCTION public.set_consultation_reminder_job_schedule();

CREATE OR REPLACE FUNCTION public.create_consultation_reminder_jobs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status = 'awaiting_student' THEN
    INSERT INTO public.consultation_reminder_jobs (session_id, reminder_type, due_at, deadline_at)
    VALUES
      (NEW.id, 'email_24h', NEW.created_at + interval '24 hours', NEW.reschedule_offer_expires_at),
      (NEW.id, 'in_app_40h', NEW.created_at + interval '40 hours', NEW.reschedule_offer_expires_at)
    ON CONFLICT (session_id, reminder_type) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER consultation_sessions_create_reminder_jobs
AFTER INSERT OR UPDATE OF status
ON public.consultation_sessions
FOR EACH ROW
WHEN (NEW.status = 'awaiting_student')
EXECUTE FUNCTION public.create_consultation_reminder_jobs();

CREATE OR REPLACE FUNCTION public.skip_inactive_consultation_reminder_jobs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.status = 'awaiting_student' AND NEW.status <> 'awaiting_student' THEN
    UPDATE public.consultation_reminder_jobs
    SET status = 'skipped',
        claimed_at = NULL,
        skipped_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    WHERE session_id = NEW.id
      AND status IN ('pending', 'processing');
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER consultation_sessions_skip_inactive_reminder_jobs
AFTER UPDATE OF status
ON public.consultation_sessions
FOR EACH ROW
EXECUTE FUNCTION public.skip_inactive_consultation_reminder_jobs();

COMMIT;
