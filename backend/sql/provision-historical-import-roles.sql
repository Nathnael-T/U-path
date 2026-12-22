-- Run transactionally only by an approved PostgreSQL database administrator
-- after the historical-import migrations. This script creates roles and grants; it
-- does not create passwords or database credentials.
-- API_DATABASE_URL, WORKER_DATABASE_URL, and migration/import credentials must
-- be provisioned separately by the deployment administrator.

BEGIN;

-- A non-superuser CREATEROLE creator receives a bootstrap-granted ADMIN
-- membership with SET disabled. Require ADMIN authority so this transaction
-- can add a separate self-granted SET membership and revoke exactly that
-- grant at the end, leaving the creator membership non-inheriting/SET-disabled.
DO $block$
DECLARE
  caller_role pg_catalog.pg_roles%ROWTYPE;
  guard_role_oid oid;
BEGIN
  SELECT * INTO caller_role
  FROM pg_catalog.pg_roles
  WHERE rolname = session_user;
  IF NOT FOUND OR (NOT caller_role.rolsuper AND NOT caller_role.rolcreaterole) THEN
    RAISE EXCEPTION 'Role provisioning requires a superuser or CREATEROLE administrator.';
  END IF;

  SELECT oid INTO guard_role_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'upath_authorization_guard';

  IF NOT caller_role.rolsuper AND guard_role_oid IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_auth_members AS membership
      WHERE membership.roleid = guard_role_oid
        AND membership.member = caller_role.oid
        AND membership.admin_option
    ) THEN
      RAISE EXCEPTION
        'Cannot safely use upath_authorization_guard: current administrator lacks ADMIN OPTION to add and later revoke its explicit SET membership.';
    END IF;

    -- Do not alter a pre-existing membership granted by this administrator.
    -- GRANT could change its SET/INHERIT options and the final REVOKE would
    -- remove it, so require the administrator to resolve it explicitly first.
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_auth_members AS membership
      WHERE membership.roleid = guard_role_oid
        AND membership.member = caller_role.oid
        AND membership.grantor = caller_role.oid
    ) THEN
      RAISE EXCEPTION
        'Cannot safely use upath_authorization_guard: an explicit membership granted by the current administrator already exists; inspect and remove it before provisioning.';
    END IF;
  END IF;
END;
$block$;

-- Verify revocation authority for every forbidden direct edge among the six
-- UPath roles before creating or changing any role. All six identities are
-- mutually isolated; no cross-membership is permitted.
DO $block$
DECLARE
  caller_oid oid := (SELECT role_row.oid FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = session_user);
  caller_is_superuser boolean := (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = session_user);
  unsupported_memberships text;
BEGIN
  SELECT pg_catalog.string_agg(
           pg_catalog.format('%I granted to %I by %I', granted.rolname, member.rolname, grantor.rolname),
           ', ' ORDER BY granted.rolname, member.rolname
         )
  INTO unsupported_memberships
  FROM pg_catalog.pg_auth_members AS membership
  JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
  JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
  JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = membership.grantor
  WHERE member.rolname IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND granted.rolname IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND member.oid <> granted.oid
    AND NOT caller_is_superuser
    AND membership.grantor <> caller_oid
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_auth_members AS caller_membership
      WHERE caller_membership.member = caller_oid
        AND caller_membership.roleid = granted.oid
        AND caller_membership.admin_option
    );

  IF unsupported_memberships IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot safely revoke forbidden UPath role membership(s): %. Have the recorded grantor or a role administrator revoke them, then rerun.',
      unsupported_memberships;
  END IF;
END;
$block$;

-- Confirm every protected object exists and that the current administrator
-- can act as its current owner. The authorization guard is allowed as a
-- current owner only because the earlier preflight proved a temporary SET
-- membership can be granted and removed by this administrator.
DO $block$
DECLARE
  object_spec record;
  current_owner oid;
  app_table_name text;
  database_owner oid;
  extension_schema text;
  extension_schema_oid oid;
  extension_schema_owner oid;
  extension_function_owner oid;
  caller_oid oid := (SELECT role_row.oid FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = session_user);
  guard_oid oid := (SELECT role_row.oid FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = 'upath_authorization_guard');
  public_owner oid;
BEGIN
  SELECT namespace_row.nspowner INTO public_owner
  FROM pg_catalog.pg_namespace AS namespace_row
  WHERE namespace_row.nspname = 'public';

  IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
     AND NOT pg_catalog.pg_has_role(caller_oid, public_owner, 'USAGE')
     AND (
       NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace_row,
            pg_catalog.aclexplode(
              COALESCE(namespace_row.nspacl, pg_catalog.acldefault('n', namespace_row.nspowner))
            ) AS privilege_row
       WHERE namespace_row.nspname = 'public'
         AND privilege_row.grantee = caller_oid
         AND privilege_row.privilege_type = 'CREATE'
         AND privilege_row.is_grantable
       )
       OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace_row,
            pg_catalog.aclexplode(
              COALESCE(namespace_row.nspacl, pg_catalog.acldefault('n', namespace_row.nspowner))
            ) AS privilege_row
       WHERE namespace_row.nspname = 'public'
         AND privilege_row.grantee = caller_oid
         AND privilege_row.privilege_type = 'USAGE'
         AND privilege_row.is_grantable
       )
     ) THEN
    RAISE EXCEPTION
      'Cannot provision public schema access: administrator cannot grant temporary CREATE and runtime/guard USAGE on schema public.';
  END IF;

  SELECT database_row.datdba INTO database_owner
  FROM pg_catalog.pg_database AS database_row
  WHERE database_row.datname = pg_catalog.current_database();
  IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
     AND NOT pg_catalog.pg_has_role(caller_oid, database_owner, 'USAGE') THEN
    RAISE EXCEPTION
      'Cannot grant CONNECT on this database: administrator is neither database owner nor superuser.';
  END IF;

  SELECT namespace_row.nspname, namespace_row.oid, namespace_row.nspowner
  INTO extension_schema, extension_schema_oid, extension_schema_owner
  FROM pg_catalog.pg_extension AS extension_row
  JOIN pg_catalog.pg_namespace AS namespace_row
    ON namespace_row.oid = extension_row.extnamespace
  WHERE extension_row.extname = 'pgcrypto';
  IF extension_schema IS NULL THEN
    RAISE EXCEPTION 'Required extension pgcrypto is missing.';
  END IF;

  IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
     AND NOT pg_catalog.pg_has_role(caller_oid, extension_schema_owner, 'USAGE')
     AND NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_namespace AS namespace_row,
            pg_catalog.aclexplode(
              COALESCE(namespace_row.nspacl, pg_catalog.acldefault('n', namespace_row.nspowner))
            ) AS privilege_row
       WHERE namespace_row.oid = extension_schema_oid
         AND privilege_row.grantee = caller_oid
         AND privilege_row.privilege_type = 'USAGE'
         AND privilege_row.is_grantable
     ) THEN
    RAISE EXCEPTION
      'Cannot grant the authorization guard USAGE on pgcrypto schema %: administrator lacks schema ownership or grantable USAGE authority.',
      extension_schema;
  END IF;

  -- The guard will call these exact functions through SECURITY INVOKER
  -- wrappers (or directly when pgcrypto is in public). Confirm every
  -- signature exists and that the administrator can grant its EXECUTE ACL.
  FOR object_spec IN
    SELECT function_name, argument_types
    FROM (VALUES
      ('gen_random_bytes', 'integer'),
      ('digest', 'bytea, text'),
      ('pgp_pub_encrypt', 'text, bytea'),
      ('dearmor', 'text')
    ) AS required_functions(function_name, argument_types)
  LOOP
    SELECT procedure_row.proowner
    INTO extension_function_owner
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid = pg_catalog.to_regprocedure(
      pg_catalog.format('%I.%I(%s)', extension_schema, object_spec.function_name, object_spec.argument_types)
    );

    IF extension_function_owner IS NULL THEN
      RAISE EXCEPTION 'Required pgcrypto function %.%(%) is missing.',
        extension_schema, object_spec.function_name, object_spec.argument_types;
    END IF;

    IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
       AND extension_function_owner <> caller_oid
       AND NOT pg_catalog.pg_has_role(caller_oid, extension_function_owner, 'USAGE') THEN
      RAISE EXCEPTION
        'Cannot grant EXECUTE on pgcrypto function %.%(%): administrator lacks ownership authority for owner role %.',
        extension_schema, object_spec.function_name, object_spec.argument_types,
        (SELECT role_row.rolname FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = extension_function_owner);
    END IF;
  END LOOP;

  FOR object_spec IN
    SELECT 'table'::text AS object_kind, object_name
    FROM (VALUES
      ('public.historical_import_runs'), ('public.historical_import_target_instances'),
      ('public.historical_import_reviewer_mappings'), ('public.historical_import_importer_public_keys'),
      ('public.import_staging_rows'), ('public.import_ledger'),
      ('public.import_quarantine'), ('public.import_operational_releases')
    ) AS expected(object_name)
    UNION ALL
    SELECT 'function'::text AS object_kind, object_name
    FROM (VALUES
      ('public.create_historical_import_run_draft(text,text,text,text,text,text)'),
      ('public.approve_historical_import_run(uuid,timestamptz,text)'),
      ('public.get_historical_import_nonce_handoff(uuid)'),
      ('public.revoke_historical_import_run(uuid)'),
      ('public.complete_historical_import_run(uuid)'),
      ('public.begin_historical_import_run(uuid,text)'),
      ('public.is_historical_import_authorized(uuid)'),
      ('public.register_historical_import_target_instance(text,text)'),
      ('public.register_historical_import_reviewer(uuid)'),
      ('public.register_historical_import_importer_public_key(text)'),
      ('public.revoke_historical_import_importer_public_key()'),
      ('public.claim_historical_import_ledger(uuid,uuid,text,text,text)'),
      ('public.verify_historical_import_ledger(uuid,uuid,text)'),
      ('public.stage_historical_import_row(jsonb)'),
      ('public.quarantine_historical_import_row(jsonb)'),
      ('public.list_historical_import_ready_rows(uuid,text,integer)'),
      ('public.find_historical_import_ledger(uuid,text,text,text)'),
      ('public.enforce_historical_import_operational_release()')
    ) AS expected(object_name)
  LOOP
    IF object_spec.object_kind = 'table' THEN
      SELECT relation_row.relowner INTO current_owner
      FROM pg_catalog.pg_class AS relation_row
      WHERE relation_row.oid = pg_catalog.to_regclass(object_spec.object_name)
        AND relation_row.relkind IN ('r', 'p');
    ELSE
      SELECT procedure_row.proowner INTO current_owner
      FROM pg_catalog.pg_proc AS procedure_row
      WHERE procedure_row.oid = pg_catalog.to_regprocedure(object_spec.object_name);
    END IF;

    IF current_owner IS NULL THEN
      RAISE EXCEPTION 'Required protected % % is missing.', object_spec.object_kind, object_spec.object_name;
    END IF;

    IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
       AND current_owner <> caller_oid
       AND current_owner IS DISTINCT FROM guard_oid
       AND NOT pg_catalog.pg_has_role(caller_oid, current_owner, 'USAGE') THEN
      RAISE EXCEPTION
        'Cannot transfer protected % %: current administrator lacks ownership authority for owner role %.',
        object_spec.object_kind, object_spec.object_name,
        (SELECT role_row.rolname FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = current_owner);
    END IF;
  END LOOP;

  -- All application table grants below require ownership authority. Verify
  -- the exact table set now rather than relying on a late GRANT failure.
  FOREACH app_table_name IN ARRAY ARRAY[
    'app_users', 'profiles', 'user_roles', 'auth_sessions',
    'practice_question_keys', 'practice_question_content', 'practice_attempts',
    'opportunities', 'opportunity_applications', 'opportunity_bookmarks',
    'essay_examples', 'consultant_applications', 'consultant_application_rate_limits',
    'consultant_invitations', 'consultation_requests', 'consultation_sessions',
    'consultation_session_events', 'consultation_messages', 'consultation_subjects',
    'consultant_profiles', 'consultant_subjects', 'consultant_working_hours',
    'consultant_schedule_periods', 'consultant_schedule_change_requests',
    'consultant_schedule_history', 'consultation_booking_settings',
    'consultation_request_subjects', 'consultation_schedule_conflicts',
    'consultation_schedule_conflict_preferences', 'in_app_notifications',
    'consultation_cancellation_requests', 'consultant_application_subjects',
    'consultation_reminder_jobs'
  ] LOOP
    SELECT relation_row.relowner INTO current_owner
    FROM pg_catalog.pg_class AS relation_row
    WHERE relation_row.oid = pg_catalog.to_regclass(pg_catalog.format('public.%I', app_table_name))
      AND relation_row.relkind IN ('r', 'p');
    IF current_owner IS NULL THEN
      RAISE EXCEPTION 'Required application table public.% is missing.', app_table_name;
    END IF;
    IF NOT (SELECT role_row.rolsuper FROM pg_catalog.pg_roles AS role_row WHERE role_row.oid = caller_oid)
       AND current_owner <> caller_oid
       AND NOT pg_catalog.pg_has_role(caller_oid, current_owner, 'USAGE') THEN
      RAISE EXCEPTION
        'Cannot grant runtime privileges on public.%: administrator lacks table ownership authority.',
        app_table_name;
    END IF;
  END LOOP;
END;
$block$;

-- Existing UPath roles must not inherit privileges from or confer privileges
-- to unrelated roles. The current administrator's creator membership in a
-- UPath role is permitted; all other external membership edges fail closed.
DO $block$
DECLARE
  caller_oid oid := (SELECT role_row.oid FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = session_user);
  unexpected_memberships text;
BEGIN
  SELECT pg_catalog.string_agg(
           pg_catalog.format('%I granted to %I by %I', granted.rolname, member.rolname, grantor.rolname),
           ', ' ORDER BY granted.rolname, member.rolname, grantor.rolname
         )
  INTO unexpected_memberships
  FROM pg_catalog.pg_auth_members AS membership
  JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
  JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
  JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = membership.grantor
  WHERE (
      member.rolname IN (
        'upath_migration_owner', 'upath_api', 'upath_worker',
        'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
      )
      OR granted.rolname IN (
        'upath_migration_owner', 'upath_api', 'upath_worker',
        'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
      )
    )
    AND NOT (
      member.rolname IN (
        'upath_migration_owner', 'upath_api', 'upath_worker',
        'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
      )
      AND granted.rolname IN (
        'upath_migration_owner', 'upath_api', 'upath_worker',
        'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
      )
    )
    AND NOT (member.oid = caller_oid AND granted.rolname IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    ));

  IF unexpected_memberships IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot provision isolated UPath roles while external role membership edges exist: %. Have an administrator review and remove only the unintended UPath edge(s), then rerun.',
      unexpected_memberships;
  END IF;
END;
$block$;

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
  WHERE pg_catalog.cardinality(path) > 2
    AND member_name IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND inherited_name IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND member_name <> inherited_name;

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
  WHERE member.rolname IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND inherited.rolname IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND member.oid <> inherited.oid;

  IF direct_count > 0 THEN
    RAISE NOTICE
      'Preflight found % forbidden direct membership path(s); explicit revocation follows.',
      direct_count;
  END IF;
END;
$block$;

DO $block$
DECLARE
  expected_role record;
  existing_role pg_catalog.pg_roles%ROWTYPE;
BEGIN
  FOR expected_role IN
    SELECT *
    FROM (VALUES
      ('upath_migration_owner', true, ''),
      ('upath_api', true, 'public'),
      ('upath_worker', true, 'public'),
      ('upath_historical_importer', true, 'public'),
      ('upath_import_reviewer', true, 'public'),
      ('upath_authorization_guard', false, '')
    ) AS expected(name, can_login, expected_search_path)
  LOOP
    SELECT * INTO existing_role
    FROM pg_catalog.pg_roles
    WHERE rolname = expected_role.name;
    IF FOUND AND (
      existing_role.rolcanlogin IS DISTINCT FROM expected_role.can_login
      OR existing_role.rolsuper
      OR existing_role.rolcreatedb
      OR existing_role.rolcreaterole
      OR existing_role.rolinherit
      OR existing_role.rolreplication
      OR existing_role.rolbypassrls
      OR COALESCE(pg_catalog.array_length(existing_role.rolconfig, 1), 0) <> 1
      OR NOT COALESCE(
        existing_role.rolconfig @> ARRAY[
          CASE
            WHEN expected_role.expected_search_path = '' THEN 'search_path=""'
            ELSE pg_catalog.format('search_path=%s', expected_role.expected_search_path)
          END
        ]::text[],
        false
      )
    ) THEN
      RAISE EXCEPTION
        'Existing role % does not match the expected UPath role attributes/configuration. No role normalization was attempted.',
        expected_role.name;
    END IF;
  END LOOP;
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
        EXECUTE pg_catalog.format('ALTER ROLE %I SET search_path = %L', role_name, '');
      ELSE
        EXECUTE pg_catalog.format(
          'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',
          role_name
        );
        IF role_name = 'upath_migration_owner' THEN
          EXECUTE pg_catalog.format('ALTER ROLE %I SET search_path = %L', role_name, '');
        ELSE
          EXECUTE pg_catalog.format('ALTER ROLE %I SET search_path = %L', role_name, 'public');
        END IF;
      END IF;
    END IF;
  END LOOP;
END;
$block$;

-- Add a distinct, non-inheriting SET grant. The final REVOKE specifies this
-- administrator as grantor, preserving PostgreSQL's creator ADMIN membership.
DO $block$
DECLARE
  caller_name text := session_user;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer >= 160000 THEN
    EXECUTE pg_catalog.format(
      'GRANT upath_authorization_guard TO %I WITH ADMIN FALSE, INHERIT FALSE, SET TRUE',
      caller_name
    );
  ELSE
    EXECUTE pg_catalog.format('GRANT upath_authorization_guard TO %I', caller_name);
  END IF;
END;
$block$;

-- Remove every direct cross-membership in both directions among the six
-- UPath roles. The read-only preflight above has already checked authority.
DO $block$
DECLARE
  member_role text;
  granted_role text;
  upath_roles text[] := ARRAY[
    'upath_migration_owner', 'upath_api', 'upath_worker',
    'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
  ];
BEGIN
  FOREACH member_role IN ARRAY upath_roles LOOP
    FOREACH granted_role IN ARRAY upath_roles LOOP
      IF member_role <> granted_role THEN
        EXECUTE pg_catalog.format('REVOKE %I FROM %I', granted_role, member_role);
      END IF;
    END LOOP;
  END LOOP;
END;
$block$;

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
  WHERE member_name IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND inherited_name IN (
      'upath_migration_owner', 'upath_api', 'upath_worker',
      'upath_historical_importer', 'upath_import_reviewer', 'upath_authorization_guard'
    )
    AND member_name <> inherited_name;

  IF unsafe_count > 0 THEN
    RAISE EXCEPTION
      'Unsafe historical import role inheritance remains after direct membership cleanup: % path(s).',
      unsafe_count;
  END IF;
END;
$block$;

-- Execute after all historical-import migrations have completed. The earlier
-- preflight verifies schema and source-owner authority before any mutation.
GRANT CREATE ON SCHEMA public TO upath_authorization_guard;

SET ROLE upath_authorization_guard;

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
ALTER FUNCTION public.stage_historical_import_row(jsonb) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.quarantine_historical_import_row(jsonb) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.list_historical_import_ready_rows(uuid, text, integer) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.find_historical_import_ledger(uuid, text, text, text) OWNER TO upath_authorization_guard;
ALTER FUNCTION public.enforce_historical_import_operational_release() OWNER TO upath_authorization_guard;

RESET ROLE;

REVOKE CREATE ON SCHEMA public FROM upath_authorization_guard;

GRANT SELECT ON TABLE public.user_roles TO upath_migration_owner;
GRANT SELECT ON TABLE public.user_roles, public.consultation_sessions TO upath_authorization_guard;

-- API runtime access. SELECT is limited to application tables referenced by
-- repositories; writes are granted separately by the repository operations.
-- Historical-import tables are deliberately excluded.
GRANT SELECT ON TABLE
  public.app_users, public.profiles, public.user_roles, public.auth_sessions,
  public.practice_question_keys, public.practice_question_content, public.practice_attempts,
  public.opportunities, public.opportunity_applications, public.opportunity_bookmarks,
  public.essay_examples, public.consultant_applications, public.consultant_application_rate_limits,
  public.consultant_invitations, public.consultation_requests, public.consultation_sessions,
  public.consultation_session_events, public.consultation_messages, public.consultation_subjects,
  public.consultant_profiles, public.consultant_subjects, public.consultant_working_hours,
  public.consultant_schedule_periods, public.consultant_schedule_change_requests,
  public.consultant_schedule_history, public.consultation_booking_settings,
  public.consultation_request_subjects, public.consultation_schedule_conflicts,
  public.consultation_schedule_conflict_preferences,
  public.in_app_notifications, public.consultation_cancellation_requests,
  public.consultant_application_subjects
TO upath_api;

GRANT INSERT ON TABLE public.app_users TO upath_api;
GRANT INSERT, UPDATE ON TABLE public.profiles, public.user_roles, public.auth_sessions TO upath_api;
GRANT INSERT ON TABLE public.practice_attempts TO upath_api;
GRANT INSERT, UPDATE, DELETE ON TABLE public.consultant_application_rate_limits TO upath_api;
GRANT INSERT, UPDATE ON TABLE public.practice_question_keys, public.practice_question_content TO upath_api;
GRANT INSERT, UPDATE ON TABLE public.opportunities, public.opportunity_applications TO upath_api;
GRANT INSERT, DELETE ON TABLE public.opportunity_bookmarks TO upath_api;
GRANT INSERT, UPDATE, DELETE ON TABLE public.essay_examples TO upath_api;
GRANT INSERT, UPDATE ON TABLE public.consultant_applications, public.consultant_invitations TO upath_api;
GRANT INSERT ON TABLE public.consultant_application_subjects TO upath_api;
GRANT INSERT, UPDATE ON TABLE public.consultation_requests, public.consultation_sessions,
  public.consultant_schedule_change_requests, public.consultation_schedule_conflict_preferences,
  public.in_app_notifications,
  public.consultation_cancellation_requests
TO upath_api;
GRANT INSERT ON TABLE public.consultant_profiles TO upath_api;
GRANT UPDATE ON TABLE public.consultation_schedule_conflicts TO upath_api;
GRANT INSERT ON TABLE public.consultation_session_events, public.consultation_messages,
  public.consultant_schedule_history TO upath_api;
-- Non-SECURITY DEFINER session triggers enqueue and retire reminder jobs.
GRANT INSERT, UPDATE ON TABLE public.consultation_reminder_jobs TO upath_api;
GRANT INSERT, DELETE ON TABLE public.consultant_subjects, public.consultation_request_subjects TO upath_api;

-- Reminder worker access is limited to the tables its raw SQL and expiration
-- repository path read or mutate. It receives no import privileges.
GRANT SELECT ON TABLE public.app_users, public.consultation_requests,
  public.consultation_schedule_conflicts, public.consultation_cancellation_requests
TO upath_worker;
GRANT SELECT, UPDATE ON TABLE public.consultation_sessions, public.consultation_reminder_jobs TO upath_worker;
GRANT UPDATE ON TABLE public.consultation_requests, public.consultation_schedule_conflicts TO upath_worker;
GRANT INSERT ON TABLE public.consultation_session_events, public.in_app_notifications TO upath_worker;

-- These objects are owned by the authorization guard. Execute the privilege
-- changes as that owner, then return to the administrator for application
-- table and wrapper grants.
SET ROLE upath_authorization_guard;
REVOKE ALL ON TABLE public.historical_import_runs FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.historical_import_target_instances FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.historical_import_reviewer_mappings FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.historical_import_importer_public_keys FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.import_staging_rows FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.import_ledger FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.import_quarantine FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON TABLE public.import_operational_releases FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;

REVOKE ALL ON FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.approve_historical_import_run(uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.get_historical_import_nonce_handoff(uuid)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.revoke_historical_import_run(uuid)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.complete_historical_import_run(uuid)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.begin_historical_import_run(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.is_historical_import_authorized(uuid)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.register_historical_import_target_instance(text, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.register_historical_import_reviewer(uuid)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.register_historical_import_importer_public_key(text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.revoke_historical_import_importer_public_key()
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.verify_historical_import_ledger(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.stage_historical_import_row(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.quarantine_historical_import_row(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.list_historical_import_ready_rows(uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.find_historical_import_ledger(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
REVOKE ALL ON FUNCTION public.enforce_historical_import_operational_release()
  FROM PUBLIC, anon, authenticated, service_role, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer, upath_migration_owner;
RESET ROLE;

GRANT USAGE ON SCHEMA public TO upath_api, upath_worker, upath_historical_importer, upath_import_reviewer;
GRANT USAGE ON SCHEMA public TO upath_authorization_guard;

DO $block$
BEGIN
  EXECUTE pg_catalog.format(
    'GRANT CONNECT ON DATABASE %I TO upath_migration_owner, upath_api, upath_worker, upath_historical_importer, upath_import_reviewer',
    pg_catalog.current_database()
  );
END;
$block$;

SET ROLE upath_authorization_guard;
GRANT EXECUTE ON FUNCTION public.create_historical_import_run_draft(text, text, text, text, text, text)
  TO upath_migration_owner;
GRANT EXECUTE ON FUNCTION public.begin_historical_import_run(uuid, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.claim_historical_import_ledger(uuid, uuid, text, text, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.verify_historical_import_ledger(uuid, uuid, text)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.stage_historical_import_row(jsonb)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.quarantine_historical_import_row(jsonb)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.list_historical_import_ready_rows(uuid, text, integer)
  TO upath_historical_importer;
GRANT EXECUTE ON FUNCTION public.find_historical_import_ledger(uuid, text, text, text)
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
RESET ROLE;

-- If pgcrypto is installed outside public, the prerequisite script creates
-- private SECURITY INVOKER wrappers. Grant only the guard access to those
-- wrappers and their exact schema-qualified extension targets.
DO $block$
DECLARE
  extension_schema text;
BEGIN
  SELECT namespace_row.nspname
  INTO extension_schema
  FROM pg_catalog.pg_extension AS extension_row
  JOIN pg_catalog.pg_namespace AS namespace_row
    ON namespace_row.oid = extension_row.extnamespace
  WHERE extension_row.extname = 'pgcrypto';

  IF extension_schema IS NULL THEN
    RAISE EXCEPTION 'pgcrypto disappeared after the historical-import prerequisite check.';
  END IF;

  IF extension_schema <> 'public' THEN
    EXECUTE pg_catalog.format(
      'GRANT USAGE ON SCHEMA %I TO upath_authorization_guard', extension_schema
    );
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %I.gen_random_bytes(integer) TO upath_authorization_guard', extension_schema
    );
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %I.digest(bytea, text) TO upath_authorization_guard', extension_schema
    );
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %I.pgp_pub_encrypt(text, bytea) TO upath_authorization_guard', extension_schema
    );
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %I.dearmor(text) TO upath_authorization_guard', extension_schema
    );

    IF NOT pg_catalog.has_schema_privilege('upath_authorization_guard', extension_schema, 'USAGE') THEN
      RAISE EXCEPTION
        'upath_authorization_guard could not receive USAGE on pgcrypto schema %.',
        extension_schema;
    END IF;

    IF NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', pg_catalog.to_regprocedure(pg_catalog.format('%I.gen_random_bytes(integer)', extension_schema)), 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', pg_catalog.to_regprocedure(pg_catalog.format('%I.digest(bytea,text)', extension_schema)), 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', pg_catalog.to_regprocedure(pg_catalog.format('%I.pgp_pub_encrypt(text,bytea)', extension_schema)), 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', pg_catalog.to_regprocedure(pg_catalog.format('%I.dearmor(text)', extension_schema)), 'EXECUTE'), false) THEN
      RAISE EXCEPTION
        'upath_authorization_guard could not receive EXECUTE on one or more required pgcrypto functions in schema %.',
        extension_schema;
    END IF;

    GRANT EXECUTE ON FUNCTION public.gen_random_bytes(integer) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.digest(bytea, text) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.pgp_pub_encrypt(text, bytea) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.dearmor(text) TO upath_authorization_guard;
  ELSE
    GRANT EXECUTE ON FUNCTION public.gen_random_bytes(integer) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.digest(bytea, text) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.pgp_pub_encrypt(text, bytea) TO upath_authorization_guard;
    GRANT EXECUTE ON FUNCTION public.dearmor(text) TO upath_authorization_guard;

    IF NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', 'public.gen_random_bytes(integer)', 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', 'public.digest(bytea,text)', 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', 'public.pgp_pub_encrypt(text,bytea)', 'EXECUTE'), false)
       OR NOT COALESCE(pg_catalog.has_function_privilege('upath_authorization_guard', 'public.dearmor(text)', 'EXECUTE'), false) THEN
      RAISE EXCEPTION
        'upath_authorization_guard could not receive EXECUTE on required pgcrypto functions in public.';
    END IF;
  END IF;
END;
$block$;

-- Revoke the now-self-granted administrator membership only after every
-- ownership and owner-only privilege operation has finished.
DO $block$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE upath_authorization_guard FROM %I GRANTED BY %I', session_user, session_user
  );
END;
$block$;

COMMIT;
