BEGIN;

DO $block$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts
    WHERE status = 'needs_replacement'
    GROUP BY original_session_id, schedule_change_request_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce one unresolved schedule conflict per appointment lineage and schedule request. Resolve duplicate conflict rows first.';
  END IF;
END;
$block$;

CREATE UNIQUE INDEX consultation_schedule_conflicts_one_unresolved_lineage_idx
  ON public.consultation_schedule_conflicts (
    original_session_id,
    schedule_change_request_id
  )
  WHERE status = 'needs_replacement';

ALTER TABLE public.consultation_schedule_conflicts
  DROP CONSTRAINT consultation_schedule_conflicts_resolution_check,
  ADD CONSTRAINT consultation_schedule_conflicts_resolution_check
    CHECK (
      (status = 'needs_replacement' AND resolution IS NULL)
      OR (
        status IN ('resolved', 'cancelled')
        AND resolution IS NOT NULL
        AND resolution IN (
          'replacement_accepted',
          'student_declined',
          'offer_expired',
          'appointment_cancelled',
          'appointment_completed',
          'legacy_resolved',
          'legacy_cancelled'
        )
      )
    );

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
    ORDER BY request.approved_at DESC NULLS LAST, request.requested_at DESC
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

CREATE OR REPLACE FUNCTION public.activate_consultation_schedule_change(
  p_request_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  change_row public.consultant_schedule_change_requests%ROWTYPE;
  v_consultant_id uuid;
  v_active_revision bigint;
  v_schedule_period_id uuid;
  v_period_revision bigint;
  v_period_time_zone text;
  v_previous_schedule jsonb;
  v_lock_acquired boolean;
  v_changed_count integer;
BEGIN
  SELECT request.consultant_id
  INTO v_consultant_id
  FROM public.consultant_schedule_change_requests AS request
  WHERE request.id = p_request_id;

  IF v_consultant_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(v_consultant_id::text, 321)
  )
  INTO v_lock_acquired;

  IF NOT v_lock_acquired THEN
    RAISE EXCEPTION USING
      ERRCODE = '55P03',
      MESSAGE = 'Consultant scheduling is temporarily busy. Retry activation.';
  END IF;

  SELECT *
  INTO change_row
  FROM public.consultant_schedule_change_requests AS request
  WHERE request.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND OR change_row.status <> 'approved_pending_resolution' THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts AS conflict
    WHERE conflict.schedule_change_request_id = p_request_id
      AND conflict.status = 'needs_replacement'
  ) THEN
    RETURN false;
  END IF;

  SELECT history.previous_schedule
  INTO v_previous_schedule
  FROM public.consultant_schedule_history AS history
  WHERE history.request_id = p_request_id
    AND history.action = 'approved_pending_resolution'
  ORDER BY history.occurred_at DESC, history.id DESC
  LIMIT 1;
  v_previous_schedule := coalesce(v_previous_schedule, '[]'::jsonb);

  IF change_row.scope = 'recurring' THEN
    SELECT profile.schedule_revision
    INTO v_active_revision
    FROM public.consultant_profiles AS profile
    WHERE profile.user_id = v_consultant_id
    FOR UPDATE;

    IF v_active_revision IS NULL OR v_active_revision <> change_row.base_schedule_revision THEN
      RAISE EXCEPTION
        'The consultant recurring schedule changed before the approved schedule could activate.';
    END IF;

    DELETE FROM public.consultant_working_hours
    WHERE consultant_working_hours.consultant_id = v_consultant_id;

    INSERT INTO public.consultant_working_hours (
      consultant_id,
      iso_weekday,
      starts_local,
      ends_local,
      time_zone
    )
    SELECT
      v_consultant_id,
      (entry.value->>'iso_weekday')::smallint,
      (entry.value->>'starts_local')::time,
      (entry.value->>'ends_local')::time,
      entry.value->>'time_zone'
    FROM jsonb_array_elements(change_row.proposed_schedule) AS entry(value);

    UPDATE public.consultant_profiles
    SET schedule_revision = schedule_revision + 1,
        updated_at = pg_catalog.now()
    WHERE user_id = v_consultant_id;

    v_schedule_period_id := NULL;
  ELSIF change_row.scope = 'weekly_exception' THEN
    SELECT period.revision, period.time_zone
    INTO v_period_revision, v_period_time_zone
    FROM public.consultant_schedule_periods AS period
    WHERE period.consultant_id = v_consultant_id
      AND period.week_start = change_row.week_start
    FOR UPDATE;

    IF coalesce(v_period_revision, 0) <> change_row.base_schedule_revision THEN
      RAISE EXCEPTION
        'The consultant weekly schedule changed before the approved exception could activate.';
    END IF;

    v_period_time_zone := coalesce(
      change_row.proposed_schedule->0->>'time_zone',
      v_period_time_zone,
      public.consultation_schedule_timezone()
    );

    INSERT INTO public.consultant_schedule_periods (
      consultant_id,
      week_start,
      time_zone,
      schedule,
      revision,
      updated_at
    )
    VALUES (
      v_consultant_id,
      change_row.week_start,
      v_period_time_zone,
      change_row.proposed_schedule,
      1,
      pg_catalog.now()
    )
    ON CONFLICT (consultant_id, week_start)
    DO UPDATE SET
      time_zone = EXCLUDED.time_zone,
      schedule = EXCLUDED.schedule,
      revision = public.consultant_schedule_periods.revision + 1,
      updated_at = pg_catalog.now()
    RETURNING id INTO v_schedule_period_id;
  ELSE
    RAISE EXCEPTION 'Unsupported consultant schedule-change scope: %', change_row.scope;
  END IF;

  UPDATE public.consultant_schedule_change_requests
  SET status = 'activated',
      schedule_period_id = v_schedule_period_id,
      activated_at = pg_catalog.now()
  WHERE id = p_request_id
    AND status = 'approved_pending_resolution';

  GET DIAGNOSTICS v_changed_count = ROW_COUNT;
  IF v_changed_count <> 1 THEN
    RAISE EXCEPTION 'The approved schedule change could not be activated atomically.';
  END IF;

  INSERT INTO public.consultant_schedule_history (
    consultant_id,
    request_id,
    actor_user_id,
    action,
    previous_schedule,
    next_schedule
  )
  VALUES (
    v_consultant_id,
    p_request_id,
    change_row.reviewed_by,
    'activated',
    v_previous_schedule,
    change_row.proposed_schedule
  );

  INSERT INTO public.in_app_notifications (
    recipient_user_id,
    event_key,
    event_type,
    payload
  )
  VALUES (
    v_consultant_id,
    'schedule-change-activated:' || p_request_id::text,
    'schedule_change_decision',
    jsonb_build_object('request_id', p_request_id, 'decision', 'activated')
  )
  ON CONFLICT (event_key) DO NOTHING;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_consultation_session_request_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  conflict_status text;
  conflict_resolution text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('cancelled', 'completed') THEN
    conflict_status := 'cancelled';
    conflict_resolution := CASE NEW.status
      WHEN 'cancelled' THEN 'appointment_cancelled'
      WHEN 'completed' THEN 'appointment_completed'
    END;

    UPDATE public.consultation_schedule_conflicts
    SET status = conflict_status,
        resolution = conflict_resolution,
        resolved_at = pg_catalog.now()
    WHERE session_id = NEW.id
      AND status = 'needs_replacement';
  END IF;

  PERFORM public.refresh_consultation_request_state(NEW.consultation_request_id);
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
     AND NEW.status IN ('resolved', 'cancelled') THEN
    PERFORM public.activate_consultation_schedule_change(
      NEW.schedule_change_request_id
    );
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER consultation_conflict_activate_schedule_change
AFTER UPDATE OF status
ON public.consultation_schedule_conflicts
FOR EACH ROW
EXECUTE FUNCTION public.activate_schedule_after_conflict_resolution();

COMMENT ON FUNCTION public.activate_consultation_schedule_change(uuid) IS
  'Activates an approved schedule change only after its unresolved conflict queue is empty. Recurring activation preserves dated weekly periods.';

COMMIT;
