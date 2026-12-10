import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const migration = readFileSync(
  new URL('../prisma/migrations/20261209190000_historical_import_authorization/migration.sql', import.meta.url),
  'utf8',
)
const roles = readFileSync(
  new URL('../sql/provision-historical-import-roles.sql', import.meta.url),
  'utf8',
)

test('import authorization uses session_user and transaction-local markers', () => {
  assert.match(migration, /session_user <> 'upath_historical_importer'/)
  assert.doesNotMatch(migration, /current_user/)
  assert.match(migration, /set_config\('upath\.import_run_id'.*true\)/)
  assert.match(migration, /set_config\('upath\.import_authorized'.*true\)/)
})

test('nonce is cryptographically issued, encrypted, digested, and replay-protected', () => {
  assert.match(migration, /public\.gen_random_bytes\(32\)/)
  assert.match(migration, /public\.digest/)
  assert.match(migration, /public\.pgp_pub_encrypt/)
  assert.match(migration, /public\.dearmor/)
  assert.match(migration, /marker_nonce_digest/)
  assert.match(migration, /nonce_encrypted_handoff/)
  assert.match(migration, /CREATE UNIQUE INDEX historical_import_runs_nonce_digest_idx/)
  assert.doesNotMatch(migration, /pg_catalog\.md5/)
})

test('plaintext nonce is not returned and only importer retrieves ciphertext', () => {
  assert.match(migration, /RETURNS boolean/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_historical_import_nonce_handoff/)
  assert.match(migration, /RETURNS bytea/)
  assert.match(migration, /session_user <> 'upath_historical_importer'/)
  assert.match(roles, /GRANT EXECUTE ON FUNCTION public\.get_historical_import_nonce_handoff\(uuid\)[\s\S]*TO upath_historical_importer/)
  assert.doesNotMatch(roles, /get_historical_import_nonce_handoff\(uuid\)[\s\S]*TO upath_api/)
  assert.doesNotMatch(roles, /get_historical_import_nonce_handoff\(uuid\)[\s\S]*TO upath_worker/)
  assert.doesNotMatch(roles, /get_historical_import_nonce_handoff\(uuid\)[\s\S]*TO upath_import_reviewer/)
})

test('importer public key registration and revocation are migration-owner-only', () => {
  assert.match(migration, /historical_import_importer_public_keys/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.register_historical_import_importer_public_key/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.revoke_historical_import_importer_public_key/)
  assert.match(migration, /session_user <> 'upath_migration_owner'/)
  assert.match(roles, /register_historical_import_importer_public_key\(text\)[\s\S]*TO upath_migration_owner/)
  assert.match(roles, /revoke_historical_import_importer_public_key\(\)[\s\S]*TO upath_migration_owner/)
  assert.doesNotMatch(migration, /private_key/)
  assert.match(migration, /BEGIN PGP PUBLIC KEY BLOCK/)
  assert.match(migration, /END PGP PUBLIC KEY BLOCK/)
})

test('approval is atomic and bounded to 24 hours', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.approve_historical_import_run/)
  assert.match(migration, /p_expires_at > approved_at/)
  assert.match(migration, /p_expires_at > approved_at \+ interval '24 hours'/)
  assert.match(migration, /expires_at <= approved_at \+ interval '24 hours'/)
  assert.match(migration, /marker_nonce_digest = nonce_digest/)
  assert.match(migration, /target_instance_identity = p_target_instance_identity/)
})

test('draft creation requires migration owner identity and validates the snapshot', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.create_historical_import_run_draft/)
  assert.match(migration, /session_user <> 'upath_migration_owner'/)
  assert.match(migration, /created_by_session_role/)
  assert.match(migration, /source_snapshot_checksum/)
  assert.match(migration, /transformation_version/)
})

test('draft requester provenance is explicit and reviewer separation is role-based', () => {
  assert.match(migration, /requested_by_session_role text NOT NULL/)
  assert.match(migration, /requested_by_session_role = 'upath_migration_owner'/)
  assert.match(migration, /requester_application_identity_status = 'not_mapped'/)
  assert.match(migration, /run_row\.requester_application_identity_status = 'mapped'/)
  assert.match(roles, /ALTER TABLE public\.historical_import_runs OWNER TO upath_authorization_guard/)
  assert.match(roles, /ALTER FUNCTION public\.approve_historical_import_run.*OWNER TO upath_authorization_guard/)
})

test('draft requester provenance is required and reviewer separation is role-based', () => {
  assert.match(migration, /requested_by_session_role text NOT NULL/)
  assert.match(migration, /requested_by_session_role = 'upath_migration_owner'/)
  assert.match(migration, /requester_application_identity_status = 'not_mapped'/)
  assert.match(migration, /run_row\.requester_application_identity_status = 'mapped'/)
  assert.match(roles, /upath_authorization_guard/)
  assert.match(roles, /ALTER TABLE public\.historical_import_runs OWNER TO upath_authorization_guard/)
})

test('importer public key is armor-validated before encryption', () => {
  assert.match(migration, /BEGIN PGP PUBLIC KEY BLOCK/)
  assert.match(migration, /END PGP PUBLIC KEY BLOCK/)
  assert.match(migration, /public\.dearmor/)
  assert.match(migration, /public\.pgp_pub_encrypt/)
})

test('target and reviewer registrations are immutable and actor-provenance safe', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.register_historical_import_target_instance/)
  assert.match(migration, /existing_row\.target_database_name = p_target_database_name/)
  assert.match(migration, /provisioned_by_session_role/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.register_historical_import_reviewer/)
  assert.match(migration, /existing_row\.application_admin_user_id = p_application_admin_user_id/)
  assert.match(migration, /mapped_by_session_role/)
  assert.doesNotMatch(migration, /p_mapped_by/)
  assert.doesNotMatch(migration, /p_provisioned_by/)
})

test('public and runtime tables/functions have narrow access', () => {
  assert.match(migration, /REVOKE ALL ON TABLE public\.historical_import_runs FROM PUBLIC/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.historical_import_target_instances FROM PUBLIC/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.historical_import_reviewer_mappings FROM PUBLIC/)
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.begin_historical_import_run/)
  assert.match(roles, /GRANT EXECUTE ON FUNCTION public\.begin_historical_import_run/)
  assert.match(roles, /TO upath_historical_importer/)
  assert.doesNotMatch(roles, /is_historical_import_authorized\(uuid\)[\s\S]*TO upath_api/)
  assert.doesNotMatch(roles, /is_historical_import_authorized\(uuid\)[\s\S]*TO upath_worker/)
})

test('role provisioning preflights, normalizes, and cleans forbidden memberships', () => {
  assert.match(roles, /ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT/)
  assert.match(roles, /WITH RECURSIVE inheritance/)
  assert.match(roles, /Unsafe historical import role inheritance/)
  assert.match(roles, /REVOKE upath_historical_importer FROM upath_api/)
  assert.match(roles, /REVOKE upath_import_reviewer FROM upath_historical_importer/)
  assert.match(roles, /REVOKE upath_migration_owner FROM upath_import_reviewer/)
  assert.match(roles, /GRANT SELECT ON TABLE public\.user_roles TO upath_migration_owner/)
})

test('reviewer, revocation, completion, and target checks fail closed', () => {
  assert.match(migration, /session_user <> 'upath_import_reviewer'/)
  assert.match(migration, /run_row\.revoked_at IS NOT NULL/)
  assert.match(migration, /run_row\.completed_at IS NOT NULL/)
  assert.match(migration, /run_row\.expires_at <= pg_catalog\.now/)
  assert.match(migration, /target_instance_identity IS NULL/)
  assert.match(migration, /target_database_name = pg_catalog\.current_database/)
})

/*
PostgreSQL integration scenarios not executed here:
- generate nonce and verify it is bound to exactly one run
- verify nonce replay and cross-run reuse fail
- verify approval expiry maximum and rollback atomicity
- verify migration-owner draft creation and self-approval rejection
- verify exact-match target/reviewer registration and mismatch rejection
- verify commit/rollback clears transaction markers
- verify revocation, completion, and expiry immediately deny authorization
- verify SET ROLE cannot satisfy session_user checks
- verify indirect membership preflight and rerun behavior
- verify API/worker cannot execute importer/reviewer helpers or protected tables
- verify API/worker credentials resolve to distinct PostgreSQL roles
*/
