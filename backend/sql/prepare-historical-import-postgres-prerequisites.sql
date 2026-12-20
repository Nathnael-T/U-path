-- Run as the PostgreSQL database administrator before migration
-- 20261209190000_historical_import_authorization.
--
-- pgcrypto remains in its installed schema. If it is outside public, this
-- creates private SECURITY INVOKER compatibility wrappers for the exact
-- public signatures required by the unchanged UPath migration. The wrappers
-- have an empty search_path, call only schema-qualified pgcrypto functions,
-- and are not executable by PUBLIC.

BEGIN;

DO $block$
DECLARE
  extension_schema text;
  function_spec record;
  underlying_oid oid;
  wrapper_call text;
  wrapper_oid oid;
  wrapper_is_definer boolean;
  wrapper_source text;
  wrapper_config text[];
  wrapper_acl aclitem[];
  wrapper_owner oid;
  wrapper_language text;
  wrapper_return_type oid;
  wrapper_returns_set boolean;
  wrapper_is_strict boolean;
  underlying_return_type oid;
BEGIN
  SELECT namespace_row.nspname
  INTO extension_schema
  FROM pg_catalog.pg_extension AS extension_row
  JOIN pg_catalog.pg_namespace AS namespace_row
    ON namespace_row.oid = extension_row.extnamespace
  WHERE extension_row.extname = 'pgcrypto';

  IF extension_schema IS NULL THEN
    RAISE EXCEPTION
      'pgcrypto is not installed. Install it through the database administrator in a reviewed schema, then rerun this prerequisite script.';
  END IF;

  IF extension_schema = 'public' THEN
    FOR function_spec IN
      SELECT *
      FROM (VALUES
        ('gen_random_bytes', 'integer'),
        ('digest', 'bytea, text'),
        ('pgp_pub_encrypt', 'text, bytea'),
        ('dearmor', 'text')
      ) AS required_functions(function_name, argument_types)
    LOOP
      underlying_oid := pg_catalog.to_regprocedure(
        pg_catalog.format('public.%I(%s)', function_spec.function_name, function_spec.argument_types)
      );
      IF underlying_oid IS NULL THEN
        RAISE EXCEPTION 'Required pgcrypto function public.%(%) is missing.',
          function_spec.function_name, function_spec.argument_types;
      END IF;

      SELECT procedure_row.prorettype
      INTO underlying_return_type
      FROM pg_catalog.pg_proc AS procedure_row
      WHERE procedure_row.oid = underlying_oid;
      IF underlying_return_type <> 'pg_catalog.bytea'::pg_catalog.regtype THEN
        RAISE EXCEPTION 'Required pgcrypto function public.%(%) does not return bytea.',
          function_spec.function_name, function_spec.argument_types;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF NOT pg_catalog.has_schema_privilege(session_user, 'public', 'USAGE')
     OR NOT pg_catalog.has_schema_privilege(session_user, 'public', 'CREATE') THEN
    RAISE EXCEPTION
      'Administrator lacks USAGE and/or CREATE on public, which are required to create the private pgcrypto wrappers.';
  END IF;

  FOR function_spec IN
    SELECT *
    FROM (VALUES
      ('gen_random_bytes', 'integer', 'bytea', '$1'),
      ('digest', 'bytea, text', 'bytea', '$1, $2'),
      ('pgp_pub_encrypt', 'text, bytea', 'bytea', '$1, $2'),
      ('dearmor', 'text', 'bytea', '$1')
    ) AS required_functions(function_name, argument_types, return_type, arguments)
  LOOP
    underlying_oid := pg_catalog.to_regprocedure(
      pg_catalog.format('%I.%I(%s)', extension_schema, function_spec.function_name, function_spec.argument_types)
    );
    IF underlying_oid IS NULL THEN
      RAISE EXCEPTION 'Required pgcrypto function %.%(%) is missing.',
        extension_schema, function_spec.function_name, function_spec.argument_types;
    END IF;
    IF NOT pg_catalog.has_schema_privilege(session_user, extension_schema, 'USAGE')
       OR NOT COALESCE(pg_catalog.has_function_privilege(session_user, underlying_oid, 'EXECUTE'), false) THEN
      RAISE EXCEPTION
        'Administrator lacks USAGE/EXECUTE on required pgcrypto target %.%(%).',
        extension_schema, function_spec.function_name, function_spec.argument_types;
    END IF;

    wrapper_call := pg_catalog.format(
      'SELECT %I.%I(%s)', extension_schema, function_spec.function_name, function_spec.arguments
    );
    wrapper_oid := pg_catalog.to_regprocedure(
      pg_catalog.format('public.%I(%s)', function_spec.function_name, function_spec.argument_types)
    );

    IF wrapper_oid IS NULL THEN
      EXECUTE pg_catalog.format(
        'CREATE FUNCTION public.%I(%s) RETURNS %s '
        'LANGUAGE sql STRICT SECURITY INVOKER SET search_path = %L AS %L',
        function_spec.function_name,
        function_spec.argument_types,
        function_spec.return_type,
        '',
        wrapper_call
      );
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC',
        function_spec.function_name,
        function_spec.argument_types
      );
      EXECUTE pg_catalog.format(
        'GRANT EXECUTE ON FUNCTION public.%I(%s) TO postgres',
        function_spec.function_name,
        function_spec.argument_types
      );
    ELSE
      SELECT procedure_row.prosrc,
             procedure_row.prosecdef,
             procedure_row.proconfig,
             procedure_row.proacl,
             procedure_row.proowner,
             language_row.lanname,
             procedure_row.prorettype,
             procedure_row.proretset,
             procedure_row.proisstrict
      INTO wrapper_source, wrapper_is_definer, wrapper_config, wrapper_acl, wrapper_owner,
           wrapper_language, wrapper_return_type, wrapper_returns_set, wrapper_is_strict
      FROM pg_catalog.pg_proc AS procedure_row
      JOIN pg_catalog.pg_language AS language_row ON language_row.oid = procedure_row.prolang
      WHERE procedure_row.oid = wrapper_oid;

      IF wrapper_source <> wrapper_call
         OR wrapper_language <> 'sql'
         OR wrapper_return_type <> 'pg_catalog.bytea'::pg_catalog.regtype
         OR wrapper_returns_set
         OR NOT wrapper_is_strict
         OR wrapper_is_definer
         OR wrapper_config IS NULL
         OR pg_catalog.cardinality(wrapper_config) <> 1
         OR NOT wrapper_config @> ARRAY['search_path=""']::text[]
         OR wrapper_owner <> (SELECT role_row.oid FROM pg_catalog.pg_roles AS role_row WHERE role_row.rolname = 'postgres')
         OR EXISTS (
           SELECT 1
           FROM pg_catalog.aclexplode(
             COALESCE(wrapper_acl, pg_catalog.acldefault('f', wrapper_owner))
           ) AS privilege_row
           WHERE privilege_row.privilege_type = 'EXECUTE'
             AND privilege_row.grantee <> wrapper_owner
         ) THEN
        RAISE EXCEPTION
          'Existing public.%(%) is not the expected private pgcrypto wrapper; inspect it manually and stop.',
          function_spec.function_name, function_spec.argument_types;
      END IF;
    END IF;
  END LOOP;

  IF pg_catalog.to_regprocedure('public.gen_random_bytes(integer)') IS NULL
     OR pg_catalog.to_regprocedure('public.digest(bytea,text)') IS NULL
     OR pg_catalog.to_regprocedure('public.pgp_pub_encrypt(text,bytea)') IS NULL
     OR pg_catalog.to_regprocedure('public.dearmor(text)') IS NULL THEN
    RAISE EXCEPTION 'Could not provision all required pgcrypto compatibility wrappers.';
  END IF;
END;
$block$;

COMMIT;
