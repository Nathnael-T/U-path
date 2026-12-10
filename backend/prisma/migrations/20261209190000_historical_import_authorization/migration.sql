BEGIN;

DO $block$
BEGIN
  IF pg_catalog.to_regprocedure('public.gen_random_bytes(integer)') IS NULL
     OR pg_catalog.to_regprocedure('public.digest(bytea,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.pgp_pub_encrypt(text,bytea)') IS NULL
     OR pg_catalog.to_regprocedure('public.dearmor(text)') IS NULL THEN
    RAISE EXCEPTION
      'Historical import authorization requires pgcrypto functions gen_random_bytes(integer), digest(bytea,text), dearmor(text), and pgp_pub_encrypt(text,bytea) in public. A trusted database administrator must provision pgcrypto in public before this migration.';
  END IF;
END;
$block$;

CREATE TABLE public.historical_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system text NOT NULL,
  source_dataset text NOT NULL,
  source_snapshot_id text NOT NULL,
  source_snapshot_checksum text NOT NULL,
  transformation_version text NOT NULL,
  target_database_identity text NOT NULL DEFAULT pg_catalog.current_database(),
  target_instance_identity text,
  requested_by_session_role text NOT NULL,
  requester_application_identity_status text NOT NULL DEFAULT 'not_mapped',
  requested_by uuid REFERENCES public.app_users(id) ON DELETE RESTRICT,
  created_by_session_role text NOT NULL,
  approved_by uuid REFERENCES public.app_users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  expires_at timestamptz,
  revoked_by uuid REFERENCES public.app_users(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  started_at timestamptz,
  completed_by uuid REFERENCES public.app_users(id) ON DELETE RESTRICT,
  completed_at timestamptz,
  marker_nonce_digest text,
  nonce_encrypted_handoff bytea,
  nonce_issued_at timestamptz,
  status text NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT historical_import_runs_requester_status_check
    CHECK (requester_application_identity_status IN ('not_mapped', 'mapped')),
  CONSTRAINT historical_import_runs_requester_provenance_check
    CHECK (
      (requester_application_identity_status = 'not_mapped' AND requested_by IS NULL)
      OR (requester_application_identity_status = 'mapped' AND requested_by IS NOT NULL)
    ),
  CONSTRAINT historical_import_runs_creator_check
    CHECK (
      created_by_session_role = 'upath_migration_owner'
      AND requested_by_session_role = 'upath_migration_owner'
    ),
  CONSTRAINT historical_import_runs_snapshot_checksum_check
    CHECK (source_snapshot_checksum ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT historical_import_runs_nonce_digest_check
    CHECK (marker_nonce_digest IS NULL OR marker_nonce_digest ~ '^[0-9A-Fa-f]{64}$'),
  CONSTRAINT historical_import_runs_status_check
    CHECK (status IN ('draft', 'approved', 'running', 'completed', 'expired', 'revoked')),
  CONSTRAINT historical_import_runs_approval_check
    CHECK (
      (approved_by IS NULL AND approved_at IS NULL)
      OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
    ),
  CONSTRAINT historical_import_runs_expiry_check
    CHECK (expires_at IS NULL OR expires_at <= approved_at + interval '24 hours'),
  CONSTRAINT historical_import_runs_revocation_check
    CHECK (
      (revoked_by IS NULL AND revoked_at IS NULL)
      OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL)
    ),
  CONSTRAINT historical_import_runs_completion_check
    CHECK (
      (completed_by IS NULL AND completed_at IS NULL)
      OR (completed_by IS NOT NULL AND completed_at IS NOT NULL)
    ),
  CONSTRAINT historical_import_runs_lifecycle_check
    CHECK (
      status = 'draft'
      OR (
        status IN ('approved', 'running', 'completed', 'expired', 'revoked')
        AND approved_by IS NOT NULL
        AND approved_at IS NOT NULL
        AND expires_at IS NOT NULL
        AND expires_at > approved_at
        AND expires_at <= approved_at + interval '24 hours'
        AND marker_nonce_digest IS NOT NULL
        AND nonce_encrypted_handoff IS NOT NULL
        AND nonce_issued_at IS NOT NULL
        AND target_instance_identity IS NOT NULL
        AND target_database_identity IS NOT NULL
      )
    ),
  CONSTRAINT historical_import_runs_running_check
    CHECK (status <> 'running' OR started_at IS NOT NULL),
  CONSTRAINT historical_import_runs_completed_check
    CHECK (
      status <> 'completed'
      OR (completed_by IS NOT NULL AND completed_at IS NOT NULL)
    ),
  CONSTRAINT historical_import_runs_revoked_check
    CHECK (
      status <> 'revoked'
      OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX historical_import_runs_source_snapshot_idx
  ON public.historical_import_runs (
    source_system,
    source_dataset,
    source_snapshot_id
  );

CREATE UNIQUE INDEX historical_import_runs_nonce_digest_idx
  ON public.historical_import_runs (marker_nonce_digest)
  WHERE marker_nonce_digest IS NOT NULL;

CREATE INDEX historical_import_runs_status_expiry_idx
  ON public.historical_import_runs (status, expires_at);

CREATE TABLE public.historical_import_target_instances (
  target_instance_identity text PRIMARY KEY,
  target_database_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  provisioned_by_session_role text NOT NULL,
  provisioned_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT historical_import_target_instances_identity_check
    CHECK (pg_catalog.length(target_instance_identity) BETWEEN 16 AND 256),
  CONSTRAINT historical_import_target_instances_session_role_check
    CHECK (provisioned_by_session_role = 'upath_migration_owner')
);

CREATE TABLE public.historical_import_reviewer_mappings (
  reviewer_session_role text PRIMARY KEY,
  application_admin_user_id uuid NOT NULL
    REFERENCES public.app_users(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  mapped_by_session_role text NOT NULL,
  mapped_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT historical_import_reviewer_role_check
    CHECK (reviewer_session_role = 'upath_import_reviewer'),
  CONSTRAINT historical_import_reviewer_session_role_check
    CHECK (mapped_by_session_role = 'upath_migration_owner')
);

CREATE UNIQUE INDEX historical_import_reviewer_admin_idx
  ON public.historical_import_reviewer_mappings (application_admin_user_id)
  WHERE active;

CREATE TABLE public.historical_import_importer_public_keys (
  importer_session_role text PRIMARY KEY,
  public_key_armor text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  registered_by_session_role text NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  revoked_at timestamptz,
  CONSTRAINT historical_import_importer_key_role_check
    CHECK (importer_session_role = 'upath_historical_importer'),
  CONSTRAINT historical_import_importer_key_owner_check
    CHECK (registered_by_session_role = 'upath_migration_owner'),
  CONSTRAINT historical_import_importer_key_public_key_check
    CHECK (pg_catalog.length(public_key_armor) >= 100)
);

CREATE OR REPLACE FUNCTION public.register_historical_import_importer_public_key(
  p_public_key_armor text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  existing_row public.historical_import_importer_public_keys%ROWTYPE;
  public_key_bytes bytea;
BEGIN
  IF session_user <> 'upath_migration_owner' THEN
    RAISE EXCEPTION 'Only the migration owner may register the importer public key.';
  END IF;
  IF p_public_key_armor IS NULL OR pg_catalog.length(p_public_key_armor) < 100 THEN
    RETURN false;
  END IF;
  IF pg_catalog.position('-----BEGIN PGP PUBLIC KEY BLOCK-----' in p_public_key_armor) <> 1
     OR pg_catalog.position('-----END PGP PUBLIC KEY BLOCK-----' in p_public_key_armor) = 0 THEN
    RETURN false;
  END IF;

  BEGIN
    public_key_bytes := public.dearmor(p_public_key_armor);
  EXCEPTION
    WHEN others THEN
      RETURN false;
  END;
  IF public_key_bytes IS NULL OR pg_catalog.octet_length(public_key_bytes) = 0 THEN
    RETURN false;
  END IF;
  IF pg_catalog.position('-----BEGIN PGP PUBLIC KEY BLOCK-----' in p_public_key_armor) <> 1
     OR pg_catalog.position('-----END PGP PUBLIC KEY BLOCK-----' in p_public_key_armor) = 0 THEN
    RETURN false;
  END IF;

  SELECT * INTO existing_row
  FROM public.historical_import_importer_public_keys AS key_row
  WHERE key_row.importer_session_role = 'upath_historical_importer';

  IF FOUND THEN
    IF existing_row.public_key_armor = p_public_key_armor THEN
      RETURN existing_row.active AND existing_row.revoked_at IS NULL;
    END IF;

    UPDATE public.historical_import_importer_public_keys AS key_row
    SET public_key_armor = p_public_key_armor,
        active = true,
        registered_by_session_role = session_user,
        registered_at = pg_catalog.now(),
        revoked_at = NULL
    WHERE key_row.importer_session_role = 'upath_historical_importer';

    UPDATE public.historical_import_runs AS run
    SET status = 'expired',
        nonce_encrypted_handoff = NULL,
        expires_at = CASE
          WHEN pg_catalog.now() < approved_at + interval '24 hours'
          THEN pg_catalog.now()
          ELSE approved_at + interval '24 hours'
        END,
        updated_at = pg_catalog.now()
    WHERE run.status IN ('approved', 'running');

    RETURN true;
  END IF;

  INSERT INTO public.historical_import_importer_public_keys (
    importer_session_role,
    public_key_armor,
    active,
    registered_by_session_role
  )
  VALUES (
    'upath_historical_importer',
    p_public_key_armor,
    true,
    session_user
  );

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_historical_import_importer_public_key()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF session_user <> 'upath_migration_owner' THEN
    RAISE EXCEPTION 'Only the migration owner may revoke the importer public key.';
  END IF;

  UPDATE public.historical_import_importer_public_keys AS key_row
  SET active = false,
      revoked_at = pg_catalog.now()
  WHERE key_row.importer_session_role = 'upath_historical_importer'
    AND key_row.active;

  UPDATE public.historical_import_runs AS run
  SET status = 'expired',
      nonce_encrypted_handoff = NULL,
      expires_at = CASE
        WHEN pg_catalog.now() < approved_at + interval '24 hours'
        THEN pg_catalog.now()
        ELSE approved_at + interval '24 hours'
      END,
      updated_at = pg_catalog.now()
  WHERE run.status IN ('approved', 'running');

  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_historical_import_run_draft(
  p_source_system text,
  p_source_dataset text,
  p_source_snapshot_id text,
  p_source_snapshot_checksum text,
  p_transformation_version text,
  p_target_instance_identity text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  run_id uuid;
BEGIN
  IF session_user <> 'upath_migration_owner' THEN
    RAISE EXCEPTION 'Only the migration owner may create a historical import draft.';
  END IF;
  IF pg_catalog.length(coalesce(p_source_system, '')) = 0
     OR pg_catalog.length(coalesce(p_source_dataset, '')) = 0
     OR pg_catalog.length(coalesce(p_source_snapshot_id, '')) = 0
     OR pg_catalog.length(coalesce(p_transformation_version, '')) = 0
     OR p_source_snapshot_checksum !~ '^[0-9A-Fa-f]{64}$'
     OR p_target_instance_identity IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.historical_import_target_instances AS target
       WHERE target.target_instance_identity = p_target_instance_identity
         AND target.active
         AND target.target_database_name = pg_catalog.current_database()
     ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.historical_import_runs (
    source_system,
    source_dataset,
    source_snapshot_id,
    source_snapshot_checksum,
    transformation_version,
    target_database_identity,
    target_instance_identity,
    requested_by_session_role,
    requester_application_identity_status,
    requested_by,
    created_by_session_role,
    status
  )
  VALUES (
    p_source_system,
    p_source_dataset,
    p_source_snapshot_id,
    p_source_snapshot_checksum,
    p_transformation_version,
    pg_catalog.current_database(),
    p_target_instance_identity,
    session_user,
    'not_mapped',
    NULL,
    session_user,
    'draft'
  )
  RETURNING id INTO run_id;

  RETURN run_id;
EXCEPTION
  WHEN unique_violation THEN
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.approve_historical_import_run(
  p_run_id uuid,
  p_expires_at timestamptz,
  p_target_instance_identity text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  run_row public.historical_import_runs%ROWTYPE;
  mapping_row public.historical_import_reviewer_mappings%ROWTYPE;
  key_row public.historical_import_importer_public_keys%ROWTYPE;
  approved_at timestamptz := pg_catalog.now();
  nonce text;
  nonce_digest text;
  encrypted_handoff bytea;
BEGIN
  IF session_user <> 'upath_import_reviewer' THEN
    RAISE EXCEPTION 'Only the independent import reviewer may approve a historical import run.';
  END IF;

  SELECT * INTO mapping_row
  FROM public.historical_import_reviewer_mappings AS mapping
  WHERE mapping.reviewer_session_role = 'upath_import_reviewer'
    AND mapping.active;

  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1
       FROM public.user_roles AS role_row
       WHERE role_row.user_id = mapping_row.application_admin_user_id
         AND role_row.role = 'admin'::public.app_role
     ) THEN
    RAISE EXCEPTION 'The reviewer login is not mapped to an authorized administrator.';
  END IF;

  SELECT * INTO run_row
  FROM public.historical_import_runs AS run
  WHERE run.id = p_run_id
  FOR UPDATE;

  IF NOT FOUND
     OR run_row.status <> 'draft'
     OR run_row.target_instance_identity IS DISTINCT FROM p_target_instance_identity
     OR p_expires_at IS NULL
     OR p_expires_at <= approved_at
     OR p_expires_at > approved_at + interval '24 hours'
     OR p_target_instance_identity IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.historical_import_target_instances AS target
       WHERE target.target_instance_identity = p_target_instance_identity
         AND target.active
         AND target.target_database_name = pg_catalog.current_database()
     )
     OR (
       run_row.requester_application_identity_status = 'mapped'
       AND run_row.requested_by = mapping_row.application_admin_user_id
     ) THEN
    RETURN false;
  END IF;

  SELECT * INTO key_row
  FROM public.historical_import_importer_public_keys AS key_record
  WHERE key_record.importer_session_role = 'upath_historical_importer'
    AND key_record.active
    AND key_record.revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active importer public key is registered.';
  END IF;

  nonce := pg_catalog.encode(public.gen_random_bytes(32), 'hex');
  nonce_digest := pg_catalog.encode(
    public.digest(pg_catalog.convert_to(nonce, 'UTF8'), 'sha256'),
    'hex'
  );
  encrypted_handoff := public.pgp_pub_encrypt(
    nonce,
    public.dearmor(key_row.public_key_armor)
  );

  UPDATE public.historical_import_runs AS run
  SET status = 'approved',
      approved_by = mapping_row.application_admin_user_id,
      approved_at = approved_at,
      expires_at = p_expires_at,
      marker_nonce_digest = nonce_digest,
      nonce_encrypted_handoff = encrypted_handoff,
      nonce_issued_at = approved_at,
      target_database_identity = pg_catalog.current_database(),
      target_instance_identity = p_target_instance_identity,
      updated_at = approved_at
  WHERE run.id = p_run_id
    AND run.status = 'draft';

  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_historical_import_nonce_handoff(p_run_id uuid)
RETURNS bytea
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $function$
DECLARE
  run_row public.historical_import_runs%ROWTYPE;
BEGIN
  IF session_user <> 'upath_historical_importer' THEN
    RAISE EXCEPTION 'Only the dedicated historical importer login may retrieve the nonce handoff.';
  END IF;

  SELECT * INTO run_row
  FROM public.historical_import_runs AS run
  WHERE run.id = p_run_id;

  IF NOT FOUND
     OR run_row.status NOT IN ('approved', 'running')
     OR run_row.revoked_at IS NOT NULL
     OR run_row.completed_at IS NOT NULL
     OR run_row.expires_at IS NULL
     OR run_row.expires_at <= pg_catalog.now()
     OR run_row.nonce_encrypted_handoff IS NULL
     OR run_row.target_instance_identity IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.historical_import_target_instances AS target
       WHERE target.target_instance_identity = run_row.target_instance_identity
         AND target.active
         AND target.target_database_name = pg_catalog.current_database()
     )
     OR run_row.target_database_identity <> pg_catalog.current_database() THEN
    RETURN NULL;
  END IF;

  RETURN run_row.nonce_encrypted_handoff;
END;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_historical_import_run(p_run_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  mapping_row public.historical_import_reviewer_mappings%ROWTYPE;
BEGIN
  IF session_user <> 'upath_import_reviewer' THEN
    RAISE EXCEPTION 'Only the independent import reviewer may revoke a historical import run.';
  END IF;

  SELECT * INTO mapping_row
  FROM public.historical_import_reviewer_mappings AS mapping
  WHERE mapping.reviewer_session_role = 'upath_import_reviewer'
    AND mapping.active;

  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1
       FROM public.user_roles AS role_row
       WHERE role_row.user_id = mapping_row.application_admin_user_id
         AND role_row.role = 'admin'::public.app_role
     ) THEN
    RAISE EXCEPTION 'The reviewer login is not mapped to an authorized administrator.';
  END IF;

  UPDATE public.historical_import_runs AS run
  SET status = 'revoked',
      revoked_by = mapping_row.application_admin_user_id,
      revoked_at = pg_catalog.now(),
      nonce_encrypted_handoff = NULL,
      updated_at = pg_catalog.now()
  WHERE run.id = p_run_id
    AND run.status IN ('approved', 'running');

  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_historical_import_run(p_run_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  mapping_row public.historical_import_reviewer_mappings%ROWTYPE;
BEGIN
  IF session_user <> 'upath_import_reviewer' THEN
    RAISE EXCEPTION 'Only the independent import reviewer may complete a historical import run.';
  END IF;

  SELECT * INTO mapping_row
  FROM public.historical_import_reviewer_mappings AS mapping
  WHERE mapping.reviewer_session_role = 'upath_import_reviewer'
    AND mapping.active;

  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1
       FROM public.user_roles AS role_row
       WHERE role_row.user_id = mapping_row.application_admin_user_id
         AND role_row.role = 'admin'::public.app_role
     ) THEN
    RAISE EXCEPTION 'The reviewer login is not mapped to an authorized administrator.';
  END IF;

  UPDATE public.historical_import_runs AS run
  SET status = 'completed',
      completed_by = mapping_row.application_admin_user_id,
      completed_at = pg_catalog.now(),
      nonce_encrypted_handoff = NULL,
      updated_at = pg_catalog.now()
  WHERE run.id = p_run_id
    AND run.status = 'running';

  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.begin_historical_import_run(
  p_run_id uuid,
  p_nonce text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  run_row public.historical_import_runs%ROWTYPE;
  nonce_digest text;
BEGIN
  IF session_user <> 'upath_historical_importer' THEN
    RAISE EXCEPTION 'Only the dedicated historical importer login may begin an import run.';
  END IF;

  IF p_nonce IS NULL OR pg_catalog.length(p_nonce) <> 64 THEN
    RETURN false;
  END IF;

  nonce_digest := pg_catalog.encode(
    public.digest(pg_catalog.convert_to(p_nonce, 'UTF8'), 'sha256'),
    'hex'
  );

  SELECT * INTO run_row
  FROM public.historical_import_runs AS run
  WHERE run.id = p_run_id
  FOR UPDATE;

  IF NOT FOUND
     OR run_row.status NOT IN ('approved', 'running')
     OR run_row.marker_nonce_digest IS NULL
     OR run_row.marker_nonce_digest <> nonce_digest
     OR run_row.approved_by IS NULL
     OR run_row.approved_at IS NULL
     OR run_row.revoked_at IS NOT NULL
     OR run_row.completed_at IS NOT NULL
     OR run_row.expires_at IS NULL
     OR run_row.expires_at <= pg_catalog.now()
     OR run_row.nonce_encrypted_handoff IS NULL
     OR run_row.target_instance_identity IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.historical_import_target_instances AS target
       WHERE target.target_instance_identity = run_row.target_instance_identity
         AND target.active
         AND target.target_database_name = pg_catalog.current_database()
     )
     OR run_row.target_database_identity <> pg_catalog.current_database() THEN
    RETURN false;
  END IF;

  UPDATE public.historical_import_runs AS run
  SET status = 'running',
      started_at = coalesce(run.started_at, pg_catalog.now()),
      updated_at = pg_catalog.now()
  WHERE run.id = p_run_id
    AND run.status IN ('approved', 'running');

  PERFORM pg_catalog.set_config('upath.import_run_id', p_run_id::text, true);
  PERFORM pg_catalog.set_config('upath.import_authorized', 'on', true);

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_historical_import_authorized(p_run_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $function$
DECLARE
  run_row public.historical_import_runs%ROWTYPE;
BEGIN
  IF session_user <> 'upath_historical_importer' THEN
    RETURN false;
  END IF;
  IF pg_catalog.current_setting('upath.import_authorized', true) IS DISTINCT FROM 'on'
     OR pg_catalog.current_setting('upath.import_run_id', true) IS DISTINCT FROM p_run_id::text THEN
    RETURN false;
  END IF;

  SELECT * INTO run_row
  FROM public.historical_import_runs AS run
  WHERE run.id = p_run_id;

  IF NOT FOUND
     OR run_row.status <> 'running'
     OR run_row.revoked_at IS NOT NULL
     OR run_row.completed_at IS NOT NULL
     OR run_row.expires_at IS NULL
     OR run_row.expires_at <= pg_catalog.now()
     OR run_row.nonce_encrypted_handoff IS NULL
     OR run_row.target_instance_identity IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.historical_import_target_instances AS target
       WHERE target.target_instance_identity = run_row.target_instance_identity
         AND target.active
         AND target.target_database_name = pg_catalog.current_database()
     )
     OR run_row.target_database_identity <> pg_catalog.current_database() THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.register_historical_import_target_instance(
  p_target_instance_identity text,
  p_target_database_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  existing_row public.historical_import_target_instances%ROWTYPE;
BEGIN
  IF session_user <> 'upath_migration_owner' THEN
    RAISE EXCEPTION 'Only the migration owner may provision a target instance identity.';
  END IF;
  IF p_target_instance_identity IS NULL
     OR pg_catalog.length(p_target_instance_identity) < 16
     OR pg_catalog.length(p_target_instance_identity) > 256
     OR p_target_database_name IS DISTINCT FROM pg_catalog.current_database() THEN
    RETURN false;
  END IF;

  SELECT * INTO existing_row
  FROM public.historical_import_target_instances AS target
  WHERE target.target_instance_identity = p_target_instance_identity;

  IF FOUND THEN
    RETURN existing_row.target_database_name = p_target_database_name
      AND existing_row.active;
  END IF;

  INSERT INTO public.historical_import_target_instances (
    target_instance_identity,
    target_database_name,
    active,
    provisioned_by_session_role
  )
  VALUES (
    p_target_instance_identity,
    p_target_database_name,
    true,
    session_user
  );

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.register_historical_import_reviewer(
  p_application_admin_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  existing_row public.historical_import_reviewer_mappings%ROWTYPE;
BEGIN
  IF session_user <> 'upath_migration_owner' THEN
    RAISE EXCEPTION 'Only the migration owner may provision the reviewer mapping.';
  END IF;
  IF p_application_admin_user_id IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.user_roles AS role_row
       WHERE role_row.user_id = p_application_admin_user_id
         AND role_row.role = 'admin'::public.app_role
     ) THEN
    RETURN false;
  END IF;

  SELECT * INTO existing_row
  FROM public.historical_import_reviewer_mappings AS mapping
  WHERE mapping.reviewer_session_role = 'upath_import_reviewer';

  IF FOUND THEN
    RETURN existing_row.application_admin_user_id = p_application_admin_user_id
      AND existing_row.active;
  END IF;

  INSERT INTO public.historical_import_reviewer_mappings (
    reviewer_session_role,
    application_admin_user_id,
    active,
    mapped_by_session_role
  )
  VALUES (
    'upath_import_reviewer',
    p_application_admin_user_id,
    true,
    session_user
  );

  RETURN true;
END;
$function$;

REVOKE ALL ON TABLE public.historical_import_runs FROM PUBLIC;
REVOKE ALL ON TABLE public.historical_import_target_instances FROM PUBLIC;
REVOKE ALL ON TABLE public.historical_import_reviewer_mappings FROM PUBLIC;
REVOKE ALL ON TABLE public.historical_import_importer_public_keys FROM PUBLIC;

REVOKE ALL ON FUNCTION public.register_historical_import_importer_public_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_historical_import_importer_public_key() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_historical_import_run(uuid, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_historical_import_nonce_handoff(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_historical_import_run(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_historical_import_run(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.begin_historical_import_run(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_historical_import_authorized(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_historical_import_target_instance(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_historical_import_reviewer(uuid) FROM PUBLIC;

COMMIT;
