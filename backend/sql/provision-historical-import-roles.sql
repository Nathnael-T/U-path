-- Run transactionally only by an approved Neon/PostgreSQL database administrator
-- after the 20261209190000 migration. This script creates roles and grants; it
-- does not create passwords or database credentials.
-- API_DATABASE_URL, WORKER_DATABASE_URL, and migration/import credentials must
-- be provisioned separately by the deployment administrator.

BEGIN;

DO $block$
DECLARE
  unsafe_count integer;
  direct_count integer;
BEGIN
  WITH RECURSIVE inheritance(member_name, inherited_name, path) AS (
    SELECT member.rolname,
           inherited.rolname,
           ARRAY[member.rolname, inherited.rolname]
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
    JOIN pg_catalog.pg_roles AS inherited ON inherited.oid = membership.roleid

    UNION ALL

    SELECT inheritance.member_name,
           inherited.rolname,
           inheritance.path || inherited.rolname
    FROM inheritance
    JOIN pg_catalog.pg_roles AS parent_role
      ON parent_role.rolname = inheritance.inherited_name
    JOIN pg_catalog.pg_auth_members AS membership
      ON membership.member = parent_role.oid
    JOIN pg_catalog.pg_roles AS inherited
      ON inherited.oid = membership.roleid
    WHERE NOT inherited.rolname = ANY(inheritance.path)
  )
  SELECT count(*)
  INTO unsafe_count
  FROM inheritance
  WHERE
    pg_catalog.cardinality(path) > 2
    AND (
    (member_name IN ('upath_api', 'upath_worker')
      AND inherited_name IN ('upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_historical_importer'
      AND inherited_name IN ('upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_import_reviewer'
      AND inherited_name IN ('upath_historical_importer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_migration_owner'
      AND inherited_name IN ('upath_api', 'upath_worker', 'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'))
    OR (member_name = 'upath_authorization_guard'
      AND inherited_name IN ('upath_api', 'upath_worker', 'upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner'))
    );

  IF unsafe_count > 0 THEN
    RAISE EXCEPTION
      'Preflight failed: forbidden indirect role inheritance already exists (% path(s)); no role mutations applied.',
      unsafe_count;
  END IF;

  SELECT count(*)
  INTO direct_count
  FROM pg_catalog.pg_auth_members AS membership
  JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
  JOIN pg_catalog.pg_roles AS inherited ON inherited.oid = membership.roleid
  WHERE
    (member.rolname IN ('upath_api', 'upath_worker')
      AND inherited.rolname IN ('upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member.rolname = 'upath_historical_importer'
      AND inherited.rolname IN ('upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member.rolname = 'upath_import_reviewer'
      AND inherited.rolname IN ('upath_historical_importer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member.rolname IN ('upath_api', 'upath_worker')
      AND inherited.rolname = 'upath_migration_owner')
    OR (member.rolname = 'upath_authorization_guard'
      AND inherited.rolname IN ('upath_api', 'upath_worker', 'upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner'));

  IF direct_count > 0 THEN
    RAISE NOTICE
      'Preflight found % forbidden direct membership path(s); explicit revocation follows.',
      direct_count;
  END IF;
END;
$block$;

DO $block$
DECLARE
  caller_role record;
  unsafe_attribute_count integer;
BEGIN
  SELECT role_row.*
  INTO caller_role
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname = session_user;

  IF NOT FOUND
     OR (NOT caller_role.rolsuper AND NOT caller_role.rolcreaterole) THEN
    RAISE EXCEPTION
      'Historical import provisioning requires a superuser or CREATEROLE database administrator.';
  END IF;

  SELECT count(*)
  INTO unsafe_attribute_count
  FROM pg_catalog.pg_roles AS role_row
  WHERE role_row.rolname IN (
    'upath_migration_owner',
    'upath_api',
    'upath_worker',
    'upath_historical_importer',
    'upath_import_reviewer',
    'upath_authorization_guard'
  )
  AND (
    role_row.rolsuper
    OR role_row.rolcreatedb
    OR role_row.rolcreaterole
    OR role_row.rolinherit
  );

  IF unsafe_attribute_count > 0 THEN
    RAISE NOTICE
      'Normalizing % existing historical-import role(s) with unsafe attributes.',
      unsafe_attribute_count;
  END IF;
END;
$block$;

DO $block$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'upath_migration_owner',
    'upath_api',
    'upath_worker',
    'upath_historical_importer',
    'upath_import_reviewer',
    'upath_authorization_guard'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles AS role_row
      WHERE role_row.rolname = role_name
    ) THEN
      IF role_name = 'upath_authorization_guard' THEN
        EXECUTE pg_catalog.format(
          'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          role_name
        );
      ELSE
        EXECUTE pg_catalog.format(
          'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          role_name
        );
      END IF;
    ELSE
      IF role_name = 'upath_authorization_guard' THEN
        EXECUTE pg_catalog.format(
          'ALTER ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          role_name
        );
      ELSE
        EXECUTE pg_catalog.format(
          'ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          role_name
        );
      END IF;
    END IF;
  END LOOP;
END;
$block$;

ALTER ROLE upath_migration_owner SET search_path = '';
ALTER ROLE upath_api SET search_path = public;
ALTER ROLE upath_worker SET search_path = public;
ALTER ROLE upath_historical_importer SET search_path = public;
ALTER ROLE upath_import_reviewer SET search_path = public;
ALTER ROLE upath_authorization_guard SET search_path = '';

-- Explicitly remove every forbidden direct cross-membership.
REVOKE upath_historical_importer FROM upath_api;
REVOKE upath_import_reviewer FROM upath_api;
REVOKE upath_migration_owner FROM upath_api;

REVOKE upath_historical_importer FROM upath_worker;
REVOKE upath_import_reviewer FROM upath_worker;
REVOKE upath_migration_owner FROM upath_worker;

REVOKE upath_import_reviewer FROM upath_historical_importer;
REVOKE upath_migration_owner FROM upath_historical_importer;

REVOKE upath_historical_importer FROM upath_import_reviewer;
REVOKE upath_migration_owner FROM upath_import_reviewer;
REVOKE upath_authorization_guard FROM upath_api;
REVOKE upath_authorization_guard FROM upath_worker;
REVOKE upath_authorization_guard FROM upath_historical_importer;
REVOKE upath_authorization_guard FROM upath_import_reviewer;
REVOKE upath_authorization_guard FROM upath_migration_owner;

REVOKE upath_api FROM upath_historical_importer;
REVOKE upath_worker FROM upath_historical_importer;
REVOKE upath_api FROM upath_import_reviewer;
REVOKE upath_worker FROM upath_import_reviewer;

DO $block$
DECLARE
  unsafe_count integer;
BEGIN
  WITH RECURSIVE inheritance(member_name, inherited_name, path) AS (
    SELECT member.rolname,
           inherited.rolname,
           ARRAY[member.rolname, inherited.rolname]
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
    JOIN pg_catalog.pg_roles AS inherited ON inherited.oid = membership.roleid

    UNION ALL

    SELECT inheritance.member_name,
           inherited.rolname,
           inheritance.path || inherited.rolname
    FROM inheritance
    JOIN pg_catalog.pg_roles AS parent_role
      ON parent_role.rolname = inheritance.inherited_name
    JOIN pg_catalog.pg_auth_members AS membership
      ON membership.member = parent_role.oid
    JOIN pg_catalog.pg_roles AS inherited
      ON inherited.oid = membership.roleid
    WHERE NOT inherited.rolname = ANY(inheritance.path)
  )
  SELECT count(*)
  INTO unsafe_count
  FROM inheritance
  WHERE
    (member_name IN ('upath_api', 'upath_worker')
      AND inherited_name IN ('upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_historical_importer'
      AND inherited_name IN ('upath_import_reviewer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_import_reviewer'
      AND inherited_name IN ('upath_historical_importer', 'upath_migration_owner', 'upath_authorization_guard'))
    OR (member_name = 'upath_migration_owner'
      AND inherited_name IN ('upath_api', 'upath_worker', 'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'))
    OR (member_name = 'upath_authorization_guard'
      AND inherited_name IN ('upath_api', 'upath_worker', 'upath_historical_importer', 'upath_import_reviewer', 'upath_migration_owner'));

  IF unsafe_count > 0 THEN
    RAISE EXCEPTION
      'Unsafe historical import role inheritance remains after direct membership cleanup: % path(s).',
      unsafe_count;
  END IF;
END;
$block$;

-- Execute only after migration 20261209190000.
ALTER TABLE public.historical_import_runs OWNER TO upath_authorization_guard;
ALTER TABLE public.historical_import_target_instances OWNER TO upath_authorization_guard;
ALTER TABLE public.historical_import_reviewer_mappings OWNER TO upath_authorization_guard;
ALTER TABLE public.historical_import_importer_public_keys OWNER TO upath_authorization_guard;
ALTER TABLE public.import_staging_rows OWNER TO upath_authorization_guard;
ALTER TABLE public.import_ledger OWNER TO upath_authorization_guard;
ALTER TABLE public.import_quarantine OWNER TO upath_authorization_guard;
ALTER TABLE public.import_operational_releases OWNER TO upath_authorization_guard;

ALTER FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.approve_historical_import_run(uuid, timestamptz, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.get_historical_import_nonce_handoff(uuid) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.revoke_historical_import_run(uuid) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.complete_historical_import_run(uuid) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.begin_historical_import_run(uuid, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.is_historical_import_authorized(uuid) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.register_historical_import_target_instance(text, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.register_historical_import_reviewer(uuid) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.register_historical_import_importer_public_key(text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.revoke_historical_import_importer_public_key() OWNER TO upath_authorization_guard;
ALTER FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.verify_historical_import_ledger(uuid, uuid, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.enforce_historical_import_operational_release() OWNER TO upath_authorization_guard;

GRANT SELECT ON TABLE public.user_roles TO upath_migration_owner;

REVOKE ALL ON TABLE public.historical_import_runs FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.historical_import_target_instances FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.historical_import_reviewer_mappings FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.historical_import_importer_public_keys FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.import_staging_rows FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.import_ledger FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.import_quarantine FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
REVOKE ALL ON TABLE public.import_operational_releases FROM PUBLIC, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;

GRANT USAGE ON SCHEMA public TO upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;

GRANT EXECUTE ON FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text)
  TO upath_migration_owner;
GRANT EXECUTE ON FUNCTION public.begin_historical_import_run(uuid, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.verify_historical_import_ledger(uuid, uuid, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.is_historical_import_authorized(uuid)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.get_historical_import_nonce_handoff(uuid)
  TO upath_historical_importer;

GRANT EXECUTE ON FUNCTION public.register_historical_import_importer_public_key(text)
  TO upath_migration_owner;
GRANT EXECUTE ON FUNCTION public.revoke_historical_import_importer_public_key()
  TO upath_migration_owner;

GRANT EXECUTE ON FUNCTION public.register_historical_import_target_instance(text, text)
  TO upath_migration_owner;
GRANT EXECUTE ON FUNCTION public.register_historical_import_reviewer(uuid)
  TO upath_migration_owner;

GRANT EXECUTE ON FUNCTION public.approve_historical_import_run(uuid, timestamptz, text)
  TO upath_import_reviewer;
GRANT EXECUTE ON FUNCTION public.revoke_historical_import_run(uuid)
  TO upath_import_reviewer;
GRANT EXECUTE ON FUNCTION public.complete_historical_import_run(uuid)
  TO upath_import_reviewer;

COMMIT;
