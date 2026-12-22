-- Run as the approved PostgreSQL administrator (normally postgres) in one
-- SQL Editor execution. This removes only broad function EXECUTE grants.
-- The transaction rolls back the temporary membership if any statement fails.
BEGIN;

DO $block$
DECLARE
  caller_role pg_catalog.pg_roles%ROWTYPE;
  guard_role_oid oid;
BEGIN
  SELECT * INTO caller_role
  FROM pg_catalog.pg_roles
  WHERE rolname = session_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not resolve the current session role.';
  END IF;

  SELECT oid INTO guard_role_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'upath_authorization_guard';
  IF guard_role_oid IS NULL THEN
    RAISE EXCEPTION 'Required role upath_authorization_guard is missing.';
  END IF;

  IF NOT caller_role.rolsuper AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS membership
    WHERE membership.roleid = guard_role_oid
      AND membership.member = caller_role.oid
      AND membership.admin_option
  ) THEN
    RAISE EXCEPTION
      'Current administrator lacks ADMIN OPTION on upath_authorization_guard; no permissions were changed.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS membership
    WHERE membership.roleid = guard_role_oid
      AND membership.member = caller_role.oid
      AND membership.grantor = caller_role.oid
  ) THEN
    RAISE EXCEPTION
      'A membership granted by the current administrator already exists; inspect it before remediation.';
  END IF;
END;
$block$;

DO $block$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer >= 160000 THEN
    EXECUTE pg_catalog.format(
      'GRANT upath_authorization_guard TO %I WITH ADMIN FALSE, INHERIT FALSE, SET TRUE',
      session_user
    );
  ELSE
    EXECUTE pg_catalog.format('GRANT upath_authorization_guard TO %I', session_user);
  END IF;
END;
$block$;

SET ROLE upath_authorization_guard;

REVOKE EXECUTE ON FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.approve_historical_import_run(uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_historical_import_nonce_handoff(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.revoke_historical_import_run(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.complete_historical_import_run(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.begin_historical_import_run(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.is_historical_import_authorized(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.register_historical_import_target_instance(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.register_historical_import_reviewer(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.register_historical_import_importer_public_key(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.revoke_historical_import_importer_public_key()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.verify_historical_import_ledger(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.stage_historical_import_row(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.quarantine_historical_import_row(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.list_historical_import_ready_rows(uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.find_historical_import_ledger(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.enforce_historical_import_operational_release()
  FROM PUBLIC, anon, authenticated, service_role;

RESET ROLE;

DO $block$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE upath_authorization_guard FROM %I GRANTED BY %I', session_user, session_user
  );
END;
$block$;

COMMIT;
