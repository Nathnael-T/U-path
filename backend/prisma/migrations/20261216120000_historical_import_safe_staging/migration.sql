-- Forward-only repair for Stage 8.4. Do not edit the historical 20261210100000
-- migration: deployed databases may already have recorded its original checksum.
BEGIN;

CREATE OR REPLACE FUNCTION public.stage_historical_import_row(p_row jsonb)
RETURNS TABLE(id uuid, inserted boolean, conflict boolean, reason_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  run_key uuid := (p_row->>'runId')::uuid;
  row_id uuid;
  old_row public.import_staging_rows%ROWTYPE;
BEGIN
  IF NOT public.is_historical_import_authorized(run_key) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;
  IF coalesce(p_row->>'sourceDatabaseIdentity', '') = ''
     OR coalesce(p_row->>'sourceTable', '') = ''
     OR coalesce(p_row->>'sourceRecordId', '') = ''
     OR coalesce(p_row->>'sourceChecksum', '') !~ '^[0-9A-Fa-f]{64}$'
     OR coalesce(p_row->>'deterministicChecksum', '') !~ '^[0-9A-Fa-f]{64}$' THEN
    RAISE EXCEPTION 'Historical source identity or checksum is invalid.';
  END IF;
  IF coalesce(p_row->>'validationStatus', 'invalid') NOT IN ('ready', 'invalid')
     OR (p_row->>'validationStatus' = 'ready'
       AND (coalesce(p_row->>'targetEntityType', '') = ''
         OR coalesce(p_row->>'targetIdentity', '') = ''
         OR coalesce(p_row->>'targetChecksum', '') !~ '^[0-9A-Fa-f]{64}$')) THEN
    RAISE EXCEPTION 'Staging state or target identity is not eligible for insertion.';
  END IF;

  -- Serialize all authorized staging attempts for this source identity even
  -- when the supplied snapshot/version label differs between import runs.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(E'\x1f', p_row->>'sourceDatabaseIdentity', p_row->>'sourceTable', p_row->>'sourceRecordId'), 0
  ));
  SELECT * INTO old_row FROM public.import_staging_rows AS s
  WHERE s.source_database_identity = p_row->>'sourceDatabaseIdentity'
    AND s.source_table = p_row->>'sourceTable'
    AND s.source_record_id = p_row->>'sourceRecordId'
  ORDER BY s.created_at LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF old_row.source_checksum IS DISTINCT FROM p_row->>'sourceChecksum'
       OR old_row.deterministic_checksum IS DISTINCT FROM p_row->>'deterministicChecksum'
       OR old_row.target_entity_type IS DISTINCT FROM p_row->>'targetEntityType'
       OR old_row.target_identity IS DISTINCT FROM p_row->>'targetIdentity'
       OR old_row.target_checksum IS DISTINCT FROM p_row->>'targetChecksum' THEN
      INSERT INTO public.import_quarantine (
        run_id, staging_row_id, source_table, source_record_id, source_checksum,
        reason_code, sanitized_detail, status
      ) VALUES (
        run_key, old_row.id, p_row->>'sourceTable', p_row->>'sourceRecordId', p_row->>'sourceChecksum',
        CASE WHEN old_row.source_checksum IS DISTINCT FROM p_row->>'sourceChecksum'
          THEN 'SOURCE_CHECKSUM_CHANGED' ELSE 'STAGED_TRANSFORMATION_CONFLICT' END,
        jsonb_build_object('existing_checksum', old_row.source_checksum,
          'submitted_checksum', p_row->>'sourceChecksum',
          'existing_transformed_checksum', old_row.deterministic_checksum,
          'submitted_transformed_checksum', p_row->>'deterministicChecksum'), 'pending'
      ) ON CONFLICT (staging_row_id) DO NOTHING;
      RETURN QUERY SELECT old_row.id, false, true, 'STAGING_CHECKSUM_CONFLICT';
      RETURN;
    END IF;
    RETURN QUERY SELECT old_row.id, false, false, 'CROSS_RUN_ALREADY_STAGED';
    RETURN;
  END IF;

  INSERT INTO public.import_staging_rows (
    run_id, source_database_identity, source_table, source_record_id,
    source_record_version, entity_type, source_payload, source_checksum,
    deterministic_checksum, parent_entity_type, parent_source_record_id,
    batch_id, batch_sequence, validation_status, sanitized_errors,
    target_entity_type, target_identity, target_checksum, proposed_operational_state
  ) VALUES (
    run_key, p_row->>'sourceDatabaseIdentity', p_row->>'sourceTable', p_row->>'sourceRecordId',
    coalesce(p_row->>'sourceRecordVersion', '1'), p_row->>'entityType', coalesce(p_row->'sourcePayload', '{}'::jsonb),
    p_row->>'sourceChecksum', p_row->>'deterministicChecksum', p_row->>'parentEntityType',
    p_row->>'parentSourceRecordId', p_row->>'batchId', nullif(p_row->>'batchSequence', '')::integer,
    coalesce(p_row->>'validationStatus', 'invalid'), coalesce(p_row->'sanitizedErrors', '[]'::jsonb),
    p_row->>'targetEntityType', p_row->>'targetIdentity', p_row->>'targetChecksum', p_row->>'proposedOperationalState'
  ) ON CONFLICT (source_database_identity, source_table, source_record_id, source_record_version)
    DO NOTHING RETURNING import_staging_rows.id INTO row_id;

  IF row_id IS NOT NULL THEN
    RETURN QUERY SELECT row_id, true, false, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO old_row FROM public.import_staging_rows AS s
  WHERE s.source_database_identity = p_row->>'sourceDatabaseIdentity'
    AND s.source_table = p_row->>'sourceTable'
    AND s.source_record_id = p_row->>'sourceRecordId'
  ORDER BY s.created_at LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, false, true, 'STAGING_IDENTITY_CONFLICT';
    RETURN;
  END IF;
  IF old_row.source_checksum IS DISTINCT FROM p_row->>'sourceChecksum'
     OR old_row.deterministic_checksum IS DISTINCT FROM p_row->>'deterministicChecksum'
     OR old_row.target_entity_type IS DISTINCT FROM p_row->>'targetEntityType'
     OR old_row.target_identity IS DISTINCT FROM p_row->>'targetIdentity'
     OR old_row.target_checksum IS DISTINCT FROM p_row->>'targetChecksum' THEN
    INSERT INTO public.import_quarantine (
      run_id, staging_row_id, source_table, source_record_id, source_checksum,
      reason_code, sanitized_detail, status
    ) VALUES (
      run_key, old_row.id, p_row->>'sourceTable', p_row->>'sourceRecordId', p_row->>'sourceChecksum',
      CASE WHEN old_row.source_checksum IS DISTINCT FROM p_row->>'sourceChecksum'
        THEN 'SOURCE_CHECKSUM_CHANGED' ELSE 'STAGED_TRANSFORMATION_CONFLICT' END,
      jsonb_build_object('existing_checksum', old_row.source_checksum,
        'submitted_checksum', p_row->>'sourceChecksum',
        'existing_transformed_checksum', old_row.deterministic_checksum,
        'submitted_transformed_checksum', p_row->>'deterministicChecksum'), 'pending'
    ) ON CONFLICT (staging_row_id) DO NOTHING;
    RETURN QUERY SELECT old_row.id, false, true, 'STAGING_CHECKSUM_CONFLICT';
    RETURN;
  END IF;
  RETURN QUERY SELECT old_row.id, false, false, 'CROSS_RUN_ALREADY_STAGED';
END;
$function$;

CREATE OR REPLACE FUNCTION public.quarantine_historical_import_row(p_row jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE run_key uuid := (p_row->>'runId')::uuid;
BEGIN
  IF NOT public.is_historical_import_authorized(run_key) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;
  INSERT INTO public.import_quarantine (
    run_id, staging_row_id, source_table, source_record_id, source_checksum,
    reason_code, sanitized_detail, status
  ) SELECT run_key, s.id, s.source_table, s.source_record_id, s.source_checksum,
      coalesce(p_row->>'reasonCode', 'VALIDATION_FAILED'),
      coalesce(p_row->'sanitizedDetail', '{}'::jsonb), 'pending'
    FROM public.import_staging_rows AS s
    WHERE s.id = (p_row->>'id')::uuid AND s.run_id = run_key
      AND s.validation_status NOT IN ('verified', 'imported')
    ON CONFLICT (staging_row_id) DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.import_staging_rows AS s
    SET validation_status = 'quarantined',
        sanitized_errors = coalesce(p_row->'sanitizedErrors', '[]'::jsonb),
        updated_at = pg_catalog.now()
    WHERE s.id = (p_row->>'id')::uuid AND s.run_id = run_key;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_historical_import_ready_rows(p_run_id uuid, p_batch_id text, p_limit integer)
RETURNS SETOF public.import_staging_rows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.is_historical_import_authorized(p_run_id) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;
  RETURN QUERY SELECT s.* FROM public.import_staging_rows AS s
    WHERE s.run_id = p_run_id AND s.batch_id = p_batch_id
      AND s.validation_status = 'ready'
      AND s.target_entity_type IS NOT NULL AND s.target_identity IS NOT NULL AND s.target_checksum IS NOT NULL
    ORDER BY s.batch_sequence, s.source_record_id
    LIMIT greatest(0, least(coalesce(p_limit, 0), 500));
END;
$function$;

CREATE OR REPLACE FUNCTION public.find_historical_import_ledger(
  p_run_id uuid, p_source_database_identity text, p_source_table text, p_source_record_id text
)
RETURNS TABLE(run_id uuid, source_database_identity text, source_table text, source_record_id text,
  source_checksum text, target_table text, target_identity text, target_checksum text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.is_historical_import_authorized(p_run_id) THEN
    RAISE EXCEPTION 'The historical import run is not authorized.';
  END IF;
  RETURN QUERY SELECT l.run_id, l.source_database_identity, l.source_table, l.source_record_id,
    l.source_checksum, l.target_table, l.target_identity, l.target_checksum, l.status
    FROM public.import_ledger AS l
    WHERE l.source_database_identity = p_source_database_identity
      AND l.source_table = p_source_table AND l.source_record_id = p_source_record_id
    ORDER BY l.created_at DESC LIMIT 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.stage_historical_import_row(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.quarantine_historical_import_row(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_historical_import_ready_rows(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_historical_import_ledger(uuid, text, text, text) FROM PUBLIC;
COMMIT;
