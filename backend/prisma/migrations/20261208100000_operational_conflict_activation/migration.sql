BEGIN;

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

  -- Serialize classification/status changes for every linked session before
  -- deciding whether unresolved conflicts remain. This preserves evidence rows.
  PERFORM conflict.id
  FROM public.consultation_schedule_conflicts AS conflict
  JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
  WHERE conflict.schedule_change_request_id = p_request_id
    AND conflict.status = 'needs_replacement'
  ORDER BY conflict.id
  FOR UPDATE OF conflict, session;

  IF EXISTS (
    SELECT 1
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
    WHERE conflict.schedule_change_request_id = p_request_id
      AND conflict.status = 'needs_replacement'
      AND session.operational_state = 'operational'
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

COMMIT;
