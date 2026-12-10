BEGIN;

ALTER TABLE public.historical_import_runs
  ADD COLUMN IF NOT EXISTS source_database_identity text,
  ADD COLUMN IF NOT EXISTS batch_size integer,
  ADD COLUMN IF NOT EXISTS batch_checkpoint text,
  ADD COLUMN IF NOT EXISTS failure_summary jsonb;

DO $block$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conname = 'historical_import_runs_batch_size_check'
      AND constraint_row.conrelid = 'public.historical_import_runs'::regclass
  ) THEN
    ALTER TABLE public.historical_import_runs
      ADD CONSTRAINT historical_import_runs_batch_size_check
        CHECK (batch_size IS NULL OR batch_size BETWEEN 1 AND 1000);
  END IF;
END;
$block$;

CREATE TABLE public.import_staging_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.historical_import_runs(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  source_database_identity text NOT NULL,
  source_table text NOT NULL,
  source_record_id text NOT NULL,
  source_record_version text NOT NULL DEFAULT '1',
  entity_type text NOT NULL,
  source_payload jsonb NOT NULL,
  source_checksum text NOT NULL,
  deterministic_checksum text NOT NULL,
  parent_entity_type text,
  parent_source_record_id text,
  batch_id text,
  batch_sequence integer,
  validation_status text NOT NULL DEFAULT 'pending',
  sanitized_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  target_entity_type text,
  target_identity text,
  target_checksum text,
  proposed_operational_state text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT import_staging_rows_source_checksum_check
    CHECK (source_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_staging_rows_deterministic_checksum_check
    CHECK (deterministic_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_staging_rows_target_checksum_check
    CHECK (target_checksum IS NULL OR target_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_staging_rows_validation_status_check
    CHECK (validation_status IN (
      'pending',
      'validated',
      'invalid',
      'quarantined',
      'ready',
      'imported',
      'verified',
      'conflict'
    )),
  CONSTRAINT import_staging_rows_operational_state_check
    CHECK (
      proposed_operational_state IS NULL
      OR proposed_operational_state IN ('historical', 'unclassified')
    ),
  CONSTRAINT import_staging_rows_batch_check
    CHECK (
      (batch_id IS NULL AND batch_sequence IS NULL)
      OR (batch_id IS NOT NULL AND batch_sequence IS NOT NULL AND batch_sequence >= 0)
    )
);

CREATE UNIQUE INDEX import_staging_rows_source_identity_idx
  ON public.import_staging_rows (
    source_database_identity,
    source_table,
    source_record_id,
    source_record_version
  );

CREATE INDEX import_staging_rows_run_status_idx
  ON public.import_staging_rows (run_id, validation_status, batch_id, batch_sequence);

CREATE INDEX import_staging_rows_parent_idx
  ON public.import_staging_rows (
    run_id,
    parent_entity_type,
    parent_source_record_id
  );

CREATE TABLE public.import_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.historical_import_runs(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  staging_row_id uuid NOT NULL REFERENCES public.import_staging_rows(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  source_database_identity text NOT NULL,
  source_table text NOT NULL,
  entity_type text NOT NULL,
  source_record_id text NOT NULL,
  source_checksum text NOT NULL,
  target_table text NOT NULL,
  target_identity text,
  target_checksum text,
  status text NOT NULL DEFAULT 'claimed',
  attempt_count integer NOT NULL DEFAULT 1,
  batch_id text,
  imported_at timestamptz,
  verified_at timestamptz,
  sanitized_error jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT import_ledger_source_checksum_check
    CHECK (source_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_ledger_target_checksum_check
    CHECK (target_checksum IS NULL OR target_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_ledger_attempt_check
    CHECK (attempt_count >= 1),
  CONSTRAINT import_ledger_status_check
    CHECK (status IN ('claimed', 'imported', 'verified', 'conflict', 'failed', 'quarantined')),
  CONSTRAINT import_ledger_verified_check
    CHECK (
      status <> 'verified'
      OR (verified_at IS NOT NULL AND target_identity IS NOT NULL AND target_checksum IS NOT NULL)
    )
);

CREATE UNIQUE INDEX import_ledger_staging_row_idx
  ON public.import_ledger (staging_row_id);

CREATE UNIQUE INDEX import_ledger_source_identity_idx
  ON public.import_ledger (
    source_database_identity,
    source_table,
    source_record_id
  );

CREATE UNIQUE INDEX import_ledger_target_identity_idx
  ON public.import_ledger (target_table, target_identity)
  WHERE target_identity IS NOT NULL;

CREATE INDEX import_ledger_status_idx
  ON public.import_ledger (run_id, status, batch_id);

CREATE TABLE public.import_quarantine (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.historical_import_runs(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  staging_row_id uuid NOT NULL REFERENCES public.import_staging_rows(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  source_table text NOT NULL,
  source_record_id text NOT NULL,
  source_checksum text NOT NULL,
  reason_code text NOT NULL,
  sanitized_detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  resolved_by_session_role text,
  resolved_by_application_user_id uuid REFERENCES public.app_users(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT import_quarantine_source_checksum_check
    CHECK (source_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_quarantine_status_check
    CHECK (status IN ('pending', 'resolved', 'rejected')),
  CONSTRAINT import_quarantine_resolution_check
    CHECK (
      status = 'pending'
      OR (
        resolved_by_session_role IS NOT NULL
        AND resolved_at IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX import_quarantine_staging_row_idx
  ON public.import_quarantine (staging_row_id);

CREATE INDEX import_quarantine_run_status_idx
  ON public.import_quarantine (run_id, status, created_at);

CREATE TABLE public.import_operational_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.historical_import_runs(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  staging_row_id uuid NOT NULL REFERENCES public.import_staging_rows(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  target_session_id uuid REFERENCES public.consultation_sessions(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  requested_by_session_role text NOT NULL,
  requested_by_application_user_id uuid REFERENCES public.app_users(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  reviewer_session_role text,
  reviewed_by_application_user_id uuid REFERENCES public.app_users(id)
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  status text NOT NULL DEFAULT 'pending',
  release_checksum text,
  requested_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  approved_at timestamptz,
  revoked_at timestamptz,
  activated_at timestamptz,
  audit_detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT import_operational_releases_status_check
    CHECK (status IN ('pending', 'approved', 'revoked', 'activated', 'rejected')),
  CONSTRAINT import_operational_releases_release_checksum_check
    CHECK (release_checksum IS NULL OR release_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT import_operational_releases_review_check
    CHECK (
      (status = 'pending' AND approved_at IS NULL AND activated_at IS NULL)
      OR (
        status IN ('approved', 'activated', 'revoked', 'rejected')
        AND reviewer_session_role IS NOT NULL
        AND reviewed_by_application_user_id IS NOT NULL
        AND reviewed_by_application_user_id IS DISTINCT FROM requested_by_application_user_id
      )
    ),
  CONSTRAINT import_operational_releases_session_check
    CHECK (
      status NOT IN ('approved', 'activated')
      OR target_session_id IS NOT NULL
    )
);

CREATE UNIQUE INDEX import_operational_releases_staging_row_idx
  ON public.import_operational_releases (staging_row_id);

CREATE INDEX import_operational_releases_run_status_idx
  ON public.import_operational_releases (run_id, status, requested_at);

CREATE OR REPLACE FUNCTION public.enforce_historical_import_operational_release()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  session_state public.consultation_session_operational_state;
BEGIN
  IF NEW.status IN ('approved', 'activated') THEN
    IF NEW.target_session_id IS NULL THEN
      RAISE EXCEPTION 'An operational import release requires a target session.';
    END IF;
    SELECT session.operational_state
    INTO session_state
    FROM public.consultation_sessions AS session
    WHERE session.id = NEW.target_session_id;
    IF NOT FOUND
       OR session_state = 'operational'::public.consultation_session_operational_state THEN
      RAISE EXCEPTION 'Historical import release target must remain historical or unclassified.';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER import_operational_releases_validate_state
BEFORE INSERT OR UPDATE OF target_session_id, status
ON public.import_operational_releases
FOR EACH ROW
EXECUTE FUNCTION public.enforce_historical_import_operational_release();

CREATE OR REPLACE FUNCTION public.claim_historical_import_ledger(
  p_run_id uuid,
  p_staging_row_id uuid,
  p_target_table text,
  p_target_identity text,
  p_target_checksum text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  staging_row public.import_staging_rows%ROWTYPE;
  ledger_row public.import_ledger%ROWTYPE;
  claimed_status text;
BEGIN
  IF NOT public.is_historical_import_authorized(p_run_id) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;

  IF p_target_checksum IS NULL
     OR p_target_checksum !~ '^[0-9A-Fa-f]{64}$'
     OR pg_catalog.length(coalesce(p_target_table, '')) = 0 THEN
    RETURN 'conflict';
  END IF;

  SELECT * INTO staging_row
  FROM public.import_staging_rows AS row
  WHERE row.id = p_staging_row_id
    AND row.run_id = p_run_id
  FOR UPDATE;

  IF NOT FOUND
     OR staging_row.validation_status NOT IN ('validated', 'ready') THEN
    RETURN 'conflict';
  END IF;

  SELECT * INTO ledger_row
  FROM public.import_ledger AS ledger
  WHERE ledger.source_database_identity = staging_row.source_database_identity
    AND ledger.source_table = staging_row.source_table
    AND ledger.source_record_id = staging_row.source_record_id
  FOR UPDATE;

  IF FOUND THEN
    IF ledger_row.source_checksum <> staging_row.deterministic_checksum THEN
      UPDATE public.import_ledger AS ledger
      SET status = 'conflict',
          sanitized_error = jsonb_build_object(
            'reason_code', 'SOURCE_CHECKSUM_CHANGED',
            'source_database_identity', staging_row.source_database_identity,
            'source_table', staging_row.source_table,
            'source_record_id', staging_row.source_record_id
          ),
          updated_at = pg_catalog.now()
      WHERE ledger.id = ledger_row.id;
      RETURN 'conflict';
    END IF;

    IF ledger_row.status = 'verified'
       AND ledger_row.target_table = p_target_table
       AND ledger_row.target_identity IS NOT DISTINCT FROM p_target_identity
       AND ledger_row.target_checksum IS NOT DISTINCT FROM p_target_checksum THEN
      UPDATE public.import_staging_rows AS row
      SET validation_status = 'verified',
          target_entity_type = p_target_table,
          target_identity = p_target_identity,
          target_checksum = p_target_checksum,
          updated_at = pg_catalog.now()
      WHERE row.id = p_staging_row_id;
      RETURN 'verified';
    END IF;

    IF ledger_row.status IN ('claimed', 'imported')
       AND ledger_row.target_table = p_target_table
       AND ledger_row.target_identity IS NOT DISTINCT FROM p_target_identity
       AND ledger_row.target_checksum IS NOT DISTINCT FROM p_target_checksum THEN
      RETURN ledger_row.status;
    END IF;

    UPDATE public.import_ledger AS ledger
    SET status = 'conflict',
        sanitized_error = jsonb_build_object(
          'reason_code', 'TARGET_STATE_CONFLICT',
          'source_database_identity', staging_row.source_database_identity,
          'source_table', staging_row.source_table,
          'source_record_id', staging_row.source_record_id
        ),
        updated_at = pg_catalog.now()
    WHERE ledger.id = ledger_row.id;
    RETURN 'conflict';
  END IF;

  SELECT * INTO ledger_row
  FROM public.import_ledger AS ledger
  WHERE ledger.run_id = p_run_id
    AND ledger.staging_row_id = p_staging_row_id
  FOR UPDATE;

  IF FOUND THEN
    IF ledger_row.source_checksum = staging_row.deterministic_checksum
       AND ledger_row.target_table = p_target_table
       AND ledger_row.target_identity IS NOT DISTINCT FROM p_target_identity
       AND ledger_row.target_checksum IS NOT DISTINCT FROM p_target_checksum
       AND ledger_row.status IN ('claimed', 'imported', 'verified') THEN
      RETURN ledger_row.status;
    END IF;

    UPDATE public.import_ledger AS ledger
    SET status = 'conflict',
        sanitized_error = jsonb_build_object(
          'reason_code', 'TARGET_STATE_CHANGED',
          'staging_row_id', p_staging_row_id
        ),
        updated_at = pg_catalog.now()
    WHERE ledger.id = ledger_row.id;
    RETURN 'conflict';
  END IF;

  INSERT INTO public.import_ledger (
    run_id,
    staging_row_id,
    source_database_identity,
    source_table,
    entity_type,
    source_record_id,
    source_checksum,
    target_table,
    target_identity,
    target_checksum,
    status,
    attempt_count,
    batch_id
  )
  VALUES (
    p_run_id,
    p_staging_row_id,
    staging_row.source_database_identity,
    staging_row.source_table,
    staging_row.entity_type,
    staging_row.source_record_id,
    staging_row.deterministic_checksum,
    p_target_table,
    p_target_identity,
    p_target_checksum,
    'claimed',
    1,
    staging_row.batch_id
  )
  ON CONFLICT (staging_row_id) DO NOTHING;

  SELECT status
  INTO claimed_status
  FROM public.import_ledger AS ledger
  WHERE ledger.run_id = p_run_id
    AND ledger.staging_row_id = p_staging_row_id;

  RETURN coalesce(claimed_status, 'conflict');
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_historical_import_ledger(
  p_run_id uuid,
  p_staging_row_id uuid,
  p_target_checksum text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  ledger_row public.import_ledger%ROWTYPE;
BEGIN
  IF NOT public.is_historical_import_authorized(p_run_id) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;
  IF p_target_checksum IS NULL
     OR p_target_checksum !~ '^[0-9A-Fa-f]{64}$' THEN
    RETURN 'conflict';
  END IF;

  SELECT * INTO ledger_row
  FROM public.import_ledger AS ledger
  WHERE ledger.run_id = p_run_id
    AND ledger.staging_row_id = p_staging_row_id
  FOR UPDATE;

  IF NOT FOUND
     OR ledger_row.status NOT IN ('claimed', 'imported')
     OR ledger_row.target_checksum IS DISTINCT FROM p_target_checksum THEN
    RETURN 'conflict';
  END IF;

  UPDATE public.import_ledger AS ledger
  SET status = 'verified',
      target_checksum = p_target_checksum,
      verified_at = pg_catalog.now(),
      imported_at = coalesce(ledger.imported_at, pg_catalog.now()),
      updated_at = pg_catalog.now()
  WHERE ledger.id = ledger_row.id;

  UPDATE public.import_staging_rows AS staging
  SET validation_status = 'verified',
      target_checksum = p_target_checksum,
      updated_at = pg_catalog.now()
  WHERE staging.id = p_staging_row_id
    AND staging.run_id = p_run_id;

  RETURN 'verified';
END;
$function$;

REVOKE ALL ON TABLE public.import_staging_rows FROM PUBLIC;
REVOKE ALL ON TABLE public.import_ledger FROM PUBLIC;
REVOKE ALL ON TABLE public.import_quarantine FROM PUBLIC;
REVOKE ALL ON TABLE public.import_operational_releases FROM PUBLIC;

REVOKE ALL ON FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_historical_import_ledger(uuid, uuid, text) FROM PUBLIC;

COMMIT;
