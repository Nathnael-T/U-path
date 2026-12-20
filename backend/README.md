# U-Path backend foundation

This is a standalone Express 5 API package. It uses JavaScript ES modules, Prisma 7, PostgreSQL, and Node.js 24.

## Installation

From this directory, install the dependencies:

```sh
npm install
```

## Configuration

Runtime PostgreSQL credentials are process-specific: the API requires `API_DATABASE_URL`, the reminder worker requires `WORKER_DATABASE_URL`, and Prisma migration commands require `DIRECT_DATABASE_URL`. Do not configure `DATABASE_URL` as a production runtime fallback. Legacy scripts or tooling that still reference `DATABASE_URL` are not supported as runtime API/worker deployment credentials. Also configure `FRONTEND_ORIGIN` (origin without a path) and `SESSION_SECRET` (at least 32 characters) through the deployment environment or a private, untracked local environment file. Generate the secret with a cryptographically secure random generator; do not commit it. Keep credentials private and never expose them in logs, chat, source control, or client configuration. The session cookie is HTTP-only, scoped to `/api`, and secure in production. Unsafe requests require the configured Origin and `X-CSRF-Protection: 1`.

For a dedicated UPath testing/demo Supabase PostgreSQL project, copy each connection string from that project's **Connect** panel. Use the Supavisor **session pooler** connection for `API_DATABASE_URL` and `WORKER_DATABASE_URL` when these long-running services need pooled IPv4 access; create separate PostgreSQL LOGIN roles for API and worker and use the role-specific pooler username shown by Supabase. Use the project's **direct** connection for `DIRECT_DATABASE_URL` from an IPv6-capable network (or a project with Supabase's IPv4 add-on). Do not use the transaction pooler for these services without separately addressing transaction-pooling limitations. Require TLS with certificate and hostname verification (`sslmode=verify-full`); install/configure the provider CA when Node does not trust it. Never use `rejectUnauthorized: false`.

`backend/.env.example` intentionally leaves all database URL values blank. In local development, fill them from the new project's Connect panel or a local PostgreSQL service in the untracked `backend/.env`; never place database URLs in root/Vite environment variables.

Do not use Supabase's default `postgres` login for all three variables. `backend/sql/provision-historical-import-roles.sql` creates the app and protected import role identities but does not set passwords or grant the API/worker all application-table privileges. A database administrator must provision distinct credentials and least-privilege schema/table/function grants for API, worker, and migration use. Keep API and worker out of importer/reviewer memberships. The migration identity needs the DDL/ownership rights required by the checked-in migrations; do not grant those rights to runtime roles. Apply the importer-role provisioning only after reviewing its `CREATEROLE` requirement and ownership changes against the new project's managed `postgres` role.

The migration chain uses PostgreSQL-native types, enums, JSONB, range/multirange operations, functions, generated columns, triggers, indexes, advisory locks, and `SKIP LOCKED`; it declares no `CREATE EXTENSION`. It requires PostgreSQL 14 or newer. The historical-import authorization migration separately checks for `pgcrypto` functions in `public` (`gen_random_bytes`, `digest`, `dearmor`, and `pgp_pub_encrypt`). Supabase commonly installs extensions into `extensions`, so verify that these functions are available in `public` before migrations; the checked-in guard intentionally fails if they are not. If the project's managed-role policy cannot provide them in `public` before the authorization migration, the current fresh-install chain is blocked and needs a separately approved schema/migration strategy; do not bypass the guard or rewrite prior migration history.

The backend requires Node.js 24 (`engines.node` and `.node-version`); the locked Prisma packages require Node.js 20.19+, 22.12+, or 24+. Node.js 24 is selected for the deployed backend.

In production the Express app trusts exactly one reverse-proxy hop for client IP resolution. This matches the expected Render proxy path; rate-limit IP keys rely on that topology. Do not expose the app through a different number of proxy hops without reviewing the trust setting. Authentication rate limits are process-local; consultant-application limits are persisted in PostgreSQL.

The consultation reminder worker also accepts `SMTP_HOST`, `SMTP_PORT` (default `587`), `SMTP_SECURE` (`true` or `false`, default `false`), `SMTP_FROM`, and optionally `SMTP_USER` plus `SMTP_PASSWORD` together. SMTP settings are optional so the worker can still expire offers without a mail provider. If SMTP is missing or invalid, email jobs record a retryable failure and use bounded backoff; after the attempt limit or offer deadline they become terminal `skipped` jobs with `last_error` populated. Configure these values only in the deployment's secret/environment settings.

Worker concurrency and pool controls are non-secret settings:

- `REMINDER_WORKER_BATCH_SIZE` (default `10`, range `1`–`100`) limits jobs claimed per polling cycle.
- `REMINDER_WORKER_MAX_CONCURRENT_TRANSACTIONS` (default `1`, range `1`–`10`) limits interactive reminder transactions, including SMTP delivery. The safe default is deliberately serial.
- `REMINDER_WORKER_DATABASE_POOL_MAX` (default `5`, range `1`–`100`) supplies a `max` option to `@prisma/adapter-pg` for this worker process. Its actual propagation to `pg.Pool` has not been verified from an installed adapter source in this repository and requires runtime/package-source verification. It is separate from the HTTP API process pool. In deployments that deliberately increase concurrency, raise this pool setting together with the connection-provider's connection limit.

Invalid worker settings fail startup rather than silently using unsafe concurrency.

## Historical import authorization foundation

The migration `20261209190000_historical_import_authorization` adds `historical_import_runs` and
transaction-local import authorization helpers. It does not create or grant database roles.
Apply it only through the migration owner identity.

The separate provisioning script `backend/sql/provision-historical-import-roles.sql` is a
manual DBA/operations prerequisite. It creates no passwords and must not be called by API or
worker startup. Run it only against the new, dedicated testing/demo Supabase PostgreSQL project
after migration and importer credentials are independently approved. Never run it against the
existing hosted Supabase project.

The historical-import migration also requires `pgcrypto` functions in the `public` schema:
`gen_random_bytes(integer)`, `digest(bytea,text)`, `dearmor(text)`, and
`pgp_pub_encrypt(text,bytea)`.
The migration does not install or relocate pgcrypto. A trusted database administrator must
verify or provision it in `public` before applying the migration. If the functions are absent,
the migration fails before creating authorization objects.

| Identity | Credential purpose | Required isolation |
|---|---|---|
| `upath_migration_owner` | Checked-in migration execution and function/table ownership | Separate LOGIN; no API or worker use |
| `upath_api` | HTTP API runtime | Separate `API_DATABASE_URL` LOGIN; not member of importer or reviewer roles |
| `upath_worker` | Reminder/worker runtime | Separate `WORKER_DATABASE_URL` LOGIN; not member of importer or reviewer roles |
| `upath_historical_importer` | Direct historical-import connection | Separate direct LOGIN; `NOINHERIT`; no reviewer or migration-owner membership |
| `upath_import_reviewer` | Independent approval, revoke, and completion helper calls | Separate reviewer LOGIN; no importer or API/worker membership |
| `upath_authorization_guard` | Ownership role for protected authorization tables and definer guards | NOINHERIT; no runtime login or role membership |

`upath_authorization_guard` is a NOINHERIT ownership role for the protected authorization tables
and SECURITY DEFINER authorization transitions. API, worker, importer, reviewer, and migration
execution identities must not be members of this role. The migration owner may invoke only the
narrow draft and registration helpers and cannot rewrite authorization rows directly.

Drafts record `requested_by_session_role` as `upath_migration_owner`, and application requester
identity is marked `not_mapped` until a protected mapping is implemented. This is database-login
separation, not proof of two human operators sharing credentials. A dedicated migration-owner
login and dedicated reviewer login must be operated by separate people; PostgreSQL role checks
cannot prove human identity if credentials are shared.

API and worker identities must never share the same PostgreSQL LOGIN. API and worker pooled
connection credentials do not receive importer or reviewer helper privileges. The importer
workflow must use a direct connection or a session-mode pooler, never transaction pooling, so
custom transaction-local marker GUC values and batch state remain tied to the actual import transaction.

Configure runtime credentials separately:

- API startup requires `API_DATABASE_URL`.
- Worker startup requires `WORKER_DATABASE_URL`.
- Migrations continue to require `DIRECT_DATABASE_URL`.
- No runtime startup code falls back to `DATABASE_URL`.

Before approval, the migration owner provisions a stable target-instance identity with
`register_historical_import_target_instance(identity, current_database())`.
The identity must come from approved metadata for the new Supabase project and database and must
not be the source or application-assigned UUID. The same database name in another project is not
sufficient; authorization requires both database name and target-instance identity.

Before review operations, the migration owner provisions
`register_historical_import_reviewer(application_admin_user_id)`. The fixed
`upath_import_reviewer` session identity is then associated with that application administrator
through the protected mapping. Approval, revoke, and completion helpers receive no arbitrary
application-actor UUID. API, worker, and importer identities receive no direct table privileges
for the run, target-instance, or reviewer-mapping records.

The reviewer-only approval helper generates a 32-byte cryptographically random nonce with
`pgcrypto.gen_random_bytes(32)`, stores only its SHA-256 digest, and encrypts the original
nonce with the active importer public key using `pgp_pub_encrypt`. It never returns the
plaintext nonce. The migration owner registers or replaces the importer public key through
`register_historical_import_importer_public_key(publicKeyArmor)`;
`revoke_historical_import_importer_public_key()` disables it. Only the importer session may
call `get_historical_import_nonce_handoff(run_id)` to retrieve ciphertext. The importer
decrypts it outside PostgreSQL and supplies the resulting nonce to
`begin_historical_import_run(run_id, nonce)`. The private key remains outside PostgreSQL,
and the deployment administrator must define its secure storage and rotation process.

A nonce digest is unique across runs and remains valid until the 24-hour maximum approval
lifetime, revocation, completion, target/expiry invalidation, or public-key rotation. Public-key
rotation expires existing approved/running authorizations rather than trying to re-encrypt or
reuse an old handoff. Ciphertext retrieval does not rotate or consume the authorization, so
separate resumable transactions may use the same approved run until invalidation.

The importer calls `begin_historical_import_run(run_id, nonce)`. The function checks
`session_user`, approved/revoked/completed/expiry state, target database identity, and
the SHA-256 digest against the approved nonce digest. It sets transaction-local GUC markers with
`set_config(..., true)`. `is_historical_import_authorized(run_id)` is read-only and checks the
original importer session identity plus the marker and live run state. Marker GUC state is not
session-persistent, and rollback/commit removes it.

`approve_historical_import_run`, `revoke_historical_import_run`, and
`complete_historical_import_run` require `session_user = 'upath_import_reviewer'` and an
administrator application actor. The importer has no execute grant for these functions.
Staging, ledger, quarantine, and release infrastructure is implemented, but no import execution,
operational release, or scheduling-validation bypass is implemented.

Stage 8.3 infrastructure now adds staging, ledger, quarantine, and operational-release
tracking tables plus a testable source/transform/target coordinator. It does not execute an
import or change session scheduling behavior. See
[HISTORICAL_IMPORT_INFRASTRUCTURE.md](./docs/HISTORICAL_IMPORT_INFRASTRUCTURE.md).

The effective claim limit is always the smaller of batch size and concurrent reminder transactions. With the default concurrency of one, the worker claims one job, so no claimed lease can wait behind another claimed job. The lease clock begins when the claim update sets `claimed_at`; queued or not-yet-claimed jobs do not receive a separate renewal.

Only a resolved Nodemailer result whose `accepted` array explicitly contains the intended recipient is **confirmed sent**. An explicit permanent envelope-recipient rejection or a known pre-acceptance SMTP configuration/authentication failure is **confirmed not sent**. Authentication and HELO failures are retryable rather than permanent. Missing or malformed `accepted` data, recipient absence from `accepted` without an explicit rejection, empty accepted/rejected lists, connection/socket loss, timeouts, and ambiguous Nodemailer errors are **unknown**. A 5xx response code or another SMTP code alone does not make an ambiguous outcome permanent. Unknown outcomes remain retryable only until the existing attempt/deadline limits. Retrying an unknown SMTP outcome can duplicate delivery. The stable Message-ID identifies the reminder consistently but does not itself guarantee provider deduplication or exactly-once delivery.

The worker pool maximum forwarding is explicit in application source, but actual `@prisma/adapter-pg` propagation to `pg.Pool` and its installed runtime behavior still require package-source/runtime verification. The API process does not use the worker-only `REMINDER_WORKER_DATABASE_POOL_MAX` setting.

## Consultation reminder background worker

Run reminders and offer expiry as a separate process from the HTTP API. For a Render Background Worker, set the Root Directory to `backend` and the Start Command to:

```sh
npm run worker:consultation-reminders
```

The worker requires `WORKER_DATABASE_URL`; it does not require the API-only `FRONTEND_ORIGIN` or `SESSION_SECRET`. SMTP remains optional. The worker uses the Prisma PostgreSQL adapter. It polls in configurable batches (default 10), claims due work with PostgreSQL `FOR UPDATE SKIP LOCKED`, and leases claims for 120 seconds. Reminder transactions are serialized by default while SMTP is in progress so a batch cannot consume the worker pool. Retries use exponential backoff with jitter, start at 30 seconds, cap at 6 hours, and stop after 8 attempts or the offer deadline. It rechecks the offer status and snapshotted deadline before sending or inserting a reminder. Offer expiry is processed independently of reminder-job timing, uses the consultant advisory lock shared with acceptance, and atomically declines the offer, releases its reserved slot, closes the related conflict/source appointment, and records the existing `offer_expired` resolution.

At startup, the worker performs a read-only `SELECT 1`. In local or Render logs, `outcome: "database-ready"` confirms its configured connection works; `outcome: "database-unavailable"` reports only an error name/code and causes startup to exit nonzero. The API connectivity check is `GET /api/health/ready`.

In-app reminders use a unique event key and are idempotent across retries. SMTP cannot guarantee exactly-once delivery if the process crashes after the mail server accepts a message but before the job completion is recorded. The worker therefore uses a stable `Message-ID`; SMTP may still deliver a duplicate after that crash window. Jobs retain their attempt count and sanitized last error, and terminal delivery failures use the existing `skipped` status. Monitor worker logs and investigate skipped email jobs when SMTP configuration or provider availability is restored. The API server does not start a reminder worker.

## Database initialization

The checked-in Prisma migration history is the starting schema. Apply all migrations in timestamp order:

1. `20261108124751_init`
2. `20261108142300_consultation_database_features`
3. `20261108180000_weekly_schedule_placement`
4. `20261120000000_staged_schedule_activation`
5. `20261121120000_effective_schedule_booking_restrictions`
6. `20261206200000_schedule_conflict_lifecycle`
7. `20261208090000_historical_session_operational_isolation`
8. `20261208100000_operational_conflict_activation`
9. `20261209190000_historical_import_authorization`
10. `20261210100000_historical_import_infrastructure`

The supplemental consultation DDL is already integrated into the second migration. Do not manually apply `sql/consultations-target-schema.sql` in addition to this migration history. The current migration chain requires PostgreSQL 14 or newer.

### Fresh, empty PostgreSQL target

The following sequence is only for a new, empty PostgreSQL database, including the new dedicated Supabase testing/demo project. It is not a cutover procedure. Do not point these target migrations at the existing hosted Supabase project. Supabase identity, user data, educational content, and other source records require a separately approved data-preserving cutover plan.

1. **Configure the backend environment.** In `backend/`, provide `API_DATABASE_URL` for API runtime, `WORKER_DATABASE_URL` for worker runtime, `DIRECT_DATABASE_URL` for migration tooling, `FRONTEND_ORIGIN`, and a `SESSION_SECRET` of at least 32 characters through the deployment environment or a private, untracked local environment file. Generate the secret with a cryptographically secure random generator. Keep credentials private; do not paste them into logs, chat, source control, or client configuration.
2. **Verify the target.** Through the PostgreSQL provider console or approved DBA tooling, confirm that the connection target is the intended new, empty database and that its PostgreSQL server version is 14 or later. Confirm that the role used for migrations can apply the required DDL, and provision a runtime backend role with only the privileges it needs. Do not print or share connection credentials.
3. **Apply the checked-in migrations.** From `backend/`, run the Prisma 7 deployment command:

   ```sh
   npx prisma migrate deploy
   ```

   Prisma reads `prisma.config.ts` for `prisma/schema.prisma`, `prisma/migrations`, and `DIRECT_DATABASE_URL`. This applies the checked-in migrations in timestamp order. Legacy `DATABASE_URL` is not a supported runtime API/worker credential. Do not run `prisma db push` as a substitute for the checked-in migrations, and do not manually apply `sql/consultations-target-schema.sql`; its supplemental DDL is already included in the migration history. Migration execution does not run the seed. Never apply these migrations to the existing hosted Supabase project.
4. **Seed reference data explicitly.** From `backend/`, run:

   ```sh
   npx prisma db seed
   ```

   `prisma.config.ts` maps this command to `node prisma/seed.js`. The seed inserts the eight consultation subjects and singleton booking settings, preserving existing rows on reruns; it does not create an administrator or import educational content.
5. **Verify the seed (required operator check).** In pgAdmin or approved read-only PostgreSQL tooling, verify all eight expected subject IDs (`college-planning`, `college-research`, `common-app`, `essays`, `financial-aid`, `sat-reading-writing`, `sat-math`, `opportunities`) and the singleton settings row. For example, run these read-only checks in the intended target:

   ```sql
   SELECT id, active, sort_order
   FROM public.consultation_subjects
   ORDER BY sort_order, id;

   SELECT singleton, booking_window_days, minimum_notice, break_minutes
   FROM public.consultation_booking_settings;
   ```

   Confirm the singleton values are `true`, 30 days, 12 hours, and 15 minutes. Do not use this verification as a reason to run SQL that changes data.
6. **Create the initial administrator.** From `backend/`, run `npm run admin:create` in an interactive terminal after verifying that the configured target is the initialized database. The CLI prompts for the administrator details and hides password input.
7. **Start and check the API.** Start the backend with `npm start` (or `npm run dev` for local development), then request `GET /api/health` for liveness and `GET /api/health/ready` for a database connectivity check. Readiness is not established until the latter succeeds against the intended database; neither endpoint replaces PostgreSQL migration/integration testing.

The ordered migrations, seed, read-only seed verification, administrator bootstrap, and API health/readiness checks are required for this fresh-target initialization workflow. Checking migration state and reviewing provider logs in the provider's approved console are recommended additional verification. None of these operations is claimed to have been run as part of this documentation update.

### Data migration still requires approval

No source-to-new-target importer or source-data inventory is included. Before any cutover, approve a data-preserving strategy for:

- User identities and profiles; roles and all records owned by those users.
- SAT question content, answer keys, localized questions/options/explanations.
- Essay examples and localized content.
- Opportunities, applications, and bookmarks.
- Practice attempts and their question/user references.
- Consultation requests, subjects, schedules, sessions, notifications, and historical lifecycle records.

Preserve UUIDs where feasible and explicitly map every foreign key to the target `app_users` identity. The target uses application-owned authentication and Argon2id password verification; compatibility of existing Supabase password hashes is unverified and may require password reset/rehashing rather than copying hashes. Do not assume the target database is empty or that static frontend content matches hosted records. Reconcile IDs, ownership, publication state, and all required locales before enabling writes.

SAT answer reveal preserves the current student workflow: the student submits a selected choice and receives immediate feedback; the completed attempt is persisted only after the full question set. Reveal therefore requires an authenticated student and is limited to 120 requests per IP per 15 minutes, but does not require a previously persisted attempt. This is not a complete anti-cheating guarantee; rate limiting is process-local and students can still inspect answers through permitted individual checks. Public question list/detail responses must continue to omit answer keys.

Registration creates a student role only. Login issues an opaque random cookie token; PostgreSQL stores only its HMAC-SHA256 digest. Sessions have a fixed maximum lifetime and an inactivity timeout. Activity timestamps are updated no more often than the configured touch interval, without extending the absolute expiry.

## Initial administrator bootstrap

After configuring and verifying that `DIRECT_DATABASE_URL` points to the intended initialized database, run `npm run admin:create` from `backend/` in an interactive terminal. The command prompts for the administrator's display name, email, password, and password confirmation; password input is hidden. It creates only the first administrator and refuses if an administrator or account with that normalized email already exists. It does not create a session. The success event and account ID are written to the operator's terminal output; they are not stored in a persistent application audit log.

After creation, sign in through the normal login page using the account email and password. Later administrator management belongs in the protected admin workspace; this one-time command cannot create additional administrators.

The application-owned `app_users` and `auth_sessions` models are target-schema additions. `user_roles.user_id` targets `app_users` in the Prisma schema, while historical source SQL may reference Supabase `auth.users`. These migrations are for the new, dedicated testing/demo Supabase PostgreSQL project only; never apply them to the existing hosted project. Any data cutover requires a separately reviewed data-preserving migration and identity/ownership mapping. No cutover is performed here.

Email verification, password reset, session cleanup, and a production distributed rate limiter remain future work.

## Phase 4 APIs

All endpoints are mounted under `/api`. Private endpoints require the Phase 3 session cookie. Unsafe requests also require the exact configured `Origin` and `X-CSRF-Protection: 1`. Roles are loaded from the authenticated database session; client-supplied user IDs and role values are never used as identity or authorization.

Paginated list responses use `{ "data": [], "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 } }`. Lists accept `page` (1-based, default `1`) and `limit` (default `20`, maximum `100`). Invalid query parameters or unknown request fields return `400`.

| Area | Endpoint | Access and behavior |
|---|---|---|
| Profile | `GET /api/profiles/me` | Authenticated; returns only the caller's profile. |
| Profile | `PATCH /api/profiles/me` | Authenticated; accepts only `display_name` (string up to 120 PostgreSQL characters, or `null`). |
| Learning | `GET /api/learning/questions` | Public; published questions only; optional `subject=reading-writing\|math` and `locale=en\|am\|fr\|es\|ar`. Correct answers are omitted. |
| Learning | `GET /api/learning/questions/:questionId` | Public; published questions only, localized with English fallback. |
| Learning | `POST /api/learning/questions/:questionId/answer` | Authenticated student; validates the question ID and choice (`A`–`D`) and is limited to 120 requests per IP per 15 minutes. Returns correctness, correct option, and localized explanation; omitted or unsupported locales fall back to English. It does not require a persisted attempt because the frontend records the attempt only after the full set. |
| Learning | `GET /api/learning/admin/questions` | Admin; includes draft/archived records and answer keys. |
| Learning | `POST /api/learning/admin/questions` | Admin; creates content/key together. The complete English, Amharic, French, Spanish, and Arabic content and explanations are required; a blank/missing ID is generated. |
| Learning | `PUT /api/learning/admin/questions/:questionId` | Admin; updates content while preserving the original subject of an existing question. |
| Learning | `POST /api/learning/admin/questions/:questionId/archive` | Admin; archives instead of deleting, as the legacy admin RPC did. |
| Practice | `POST /api/practice/attempts` | Authenticated; body contains `subject` and an answer for every currently published question in that subject. The server validates references and calculates the score; user ID, counts, and score are not accepted from the client. |
| Practice | `GET /api/practice/attempts` | Authenticated; only the caller's attempts (the original RLS policy grants no admin-wide override); optional subject filter. |
| Practice | `GET /api/practice/attempts/:id` | Authenticated; own attempt only. Other users' attempts appear as `404`, including for admins. |
| Essay examples | `GET /api/essays` and `GET /api/essays/:id` | Public; published records only; ordered by `sort_order`, then `created_at`. |
| Essay examples | `GET /api/essays/admin` | Admin; optional publication-status filter; includes non-published content. |
| Essay examples | `POST /api/essays`, `PATCH /api/essays/:id`, `DELETE /api/essays/:id` | Admin; create/update validates the legacy supported-language and publication requirements. |
| Opportunities | `GET /api/opportunities` and `GET /api/opportunities/:id` | Public; published only; metadata filters match the existing enums. Ordered by deadline ascending with null deadlines last. |
| Opportunities | `GET /api/opportunities/admin` | Admin; optional status and metadata filters. |
| Opportunities | `POST /api/opportunities`, `PATCH /api/opportunities/:id` | Admin; validates the migration's text bounds, HTTPS URL prefix, enums, and JSON-array requirements. There is no delete route because the reviewed SQL did not grant/policy opportunity deletion. |
| Applications | `POST /api/opportunities/applications` | Authenticated; creates a single `new` application for a published opportunity. The unique `(opportunity_id, user_id)` constraint prevents duplicates. |
| Applications | `GET /api/opportunities/applications`, `GET /api/opportunities/applications/:id` | Authenticated; own records, or all records for admins. |
| Applications | `PATCH /api/opportunities/applications/:id/status` | Admin; preserves `new → under_review/accepted/rejected`, `under_review → accepted/rejected`, and terminal decisions. Applicants cannot edit or withdraw submissions. |
| Bookmarks | `GET /api/opportunities/bookmarks`, `POST /api/opportunities/bookmarks/:opportunityId`, `DELETE /api/opportunities/bookmarks/:opportunityId` | Authenticated non-admin; caller's own bookmarks only; adding requires a published opportunity and duplicate keys return `409`. |

## Phase 5 consultant recruitment

| Endpoint | Access and behavior |
|---|---|
| `GET /api/consultant-recruitment/subjects` | Public; lists active consultation subjects in catalog order for application selection. |
| `POST /api/consultant-recruitment/applications` | Public, optionally associates the authenticated session user; validates the application, active subject selections, and preferred schedule. It does not accept a client-supplied user ID. |
| `GET /api/consultant-recruitment/applications/:id` | Authenticated applicant; returns only that user's application. |
| `GET /api/consultant-recruitment/admin/applications` and `GET /api/consultant-recruitment/admin/applications/:id` | Admin-only review queue/details. |
| `PATCH /api/consultant-recruitment/admin/applications/:id/review` | Admin-only pending-to-approved/rejected decision; self-review is rejected by applicant ID or normalized email. |
| `POST /api/consultant-recruitment/admin/applications/:id/invitations` | Admin-only preparation for an approved application. Returns the random one-time token once; only its SHA-256 digest is stored. The caller must securely deliver it to the application email and must not log or persist the raw token. |
| `PATCH /api/consultant-recruitment/admin/invitations/:id/sent` | Admin-only confirmation after delivery; starts the one-hour acceptance window. |
| `PATCH /api/consultant-recruitment/admin/invitations/:id/failed` | Admin-only failure/revocation of a preparing or sent invitation. |
| `GET /api/consultant-recruitment/admin/invitations?application_id=...` | Admin-only invitation status; token digests are never returned. |
| `POST /api/consultant-recruitment/invitations/accept` | Authenticated student; requires the one-time token and an account whose normalized email matches the invitation. Role conversion and consultant-profile creation are one transaction. |

Application limits follow the checked-in recruitment migrations: age 18–120; phone number character/digit bounds; essay 1–400 words and at most 12,000 characters; at least one unique active subject; and 1–21 preferred schedule entries, one valid IANA timezone, valid weekday/time intervals, and no same-day overlap. A keyed HMAC of the socket network address is used as the persisted rate-limit fingerprint; forwarded IP headers are not trusted. PostgreSQL atomically limits a fingerprint to five attempts in 24 hours and removes records older than 30 days during a subsequent attempt. The email uniqueness lock and transaction prevent simultaneous pending/approved submissions for a normalized email.

Consultant invitation email delivery is **not implemented**. The invitation preparation endpoint only returns a token to the authorized administrator; the consultation reminder SMTP worker does not send invitation messages. Do not mark an invitation sent until an approved invitation-delivery process has delivered the token to the application email. The token possession plus account-email match is the acceptance proof; a separate email-verification workflow remains unimplemented.

The checked-in target migration history includes the
`consultant_invitations.token_hash` column, its unique index, and custom-auth
foreign-key targets. The former Supabase project code and migrations were
removed from this repository; any source-data cutover remains a separately
approved operation and must not reuse the target migrations as a source-schema
initialization script.

Invitation preparation and acceptance are transactional, and acceptance changes the single `user_roles` role from `student` to `consultant` while creating only `consultant_profiles`; it does not overwrite the separate `profiles` row or infer consultant subject assignments from application preferences. Existing accounts are rejected when an invitation is prepared, matching the source invitation flow.

Public learning and discovery queries do not implement free-text search: the reviewed SQL definitions do not define its matching semantics, and frontend behavior was intentionally not inspected in this phase. Search support therefore remains unverified rather than inventing a new search contract.

The existing SQL still owns checks and triggers that Prisma cannot represent, including updated-at triggers, JSON content validation, opportunity checks, and application-status transitions. The Express layer mirrors the relevant validation and transition rules, while database constraints remain necessary for defense in depth.

## Phase 6 consultation scheduling

The consultation endpoints are mounted under `/api/consultations`. Private reads require the session cookie; unsafe requests also require the configured Origin and CSRF header. Student and consultant ownership is derived from the authenticated session, never from request-body user IDs. The active subject catalog is authenticated read-only; booking settings are admin-only.

| Endpoint | Access and behavior |
|---|---|
| `GET /api/consultations/subjects` | Authenticated; active subject catalog in configured order. |
| `GET /api/consultations/booking-settings` | Admin-only read of the singleton booking window, minimum notice, and break settings. |
| `GET /api/consultations/availability` | Student; requires `subject_ids`, `from`, and `through`; optional `duration_minutes` defaults to 60. The range is limited to 31 days and returned slots reflect active consultant status, subject eligibility, working hours, booking limits, and session/break conflicts. |
| `GET /api/consultations/availability/dates` | Student; same query parameters, supported durations, and 31-day maximum as slot availability. Returns distinct available local dates as `{ "dates": ["YYYY-MM-DD"] }`; see the timezone limitation below. |
| `POST /api/consultations/bookings` | Student; creates a request and `awaiting_consultant` session atomically. Initial booking durations are 15, 30, 45, 60, 90, or 120 minutes, with starts on a 15-minute boundary. |
| `GET /api/consultations/requests`, `GET /api/consultations/requests/:id` | Authenticated owner/assigned active consultant/admin; paginated list and authorized request detail. |
| `PATCH /api/consultations/requests/:id/subjects` | Admin; replaces a request's subject classification. |
| `GET /api/consultations/sessions`, `GET /api/consultations/sessions/:id`, `GET /api/consultations/sessions/:id/events` | Authenticated student owner, assigned active consultant, or admin. |
| `POST /api/consultations/sessions/:id/consultant-decision` | Assigned active consultant; accepts, declines, or proposes a new start/end/time-zone. |
| `POST /api/consultations/sessions/:id/reschedule-response` | Student request owner; accepts a proposal or rejects it with explicit replacement start/end/time-zone. Replacement durations preserve the source's whole-minute slot behavior and do not use the initial-booking duration allowlist. |
| `POST /api/consultations/sessions/:id/cancellations`, `GET /api/consultations/sessions/:id/cancellations` | Appointment participants; only scheduled sessions can receive cancellation requests. |
| `POST /api/consultations/cancellations/:id/decision` | The other appointment participant; approval cancels the session, rejection leaves it scheduled. |
| `POST /api/consultations/sessions/:id/complete` | Assigned active consultant; only after the scheduled end. |
| `GET /api/consultations/consultant/schedule` | Assigned active consultant's recurring working-hours template, upcoming dated schedule periods, and subject eligibility. |
| `POST /api/consultations/consultant/schedule-change-requests` | Active consultant; submits `week_start` (an ISO Monday date) and a complete proposed schedule for that Monday-Sunday period. Working hours change only after approval. |
| `GET /api/consultations/consultant/schedule-conflicts`, `POST /api/consultations/consultant/schedule-conflicts/:id/resolve` | Assigned active consultant; lists affected bookings in FIFO order and may offer a replacement only within the student's opted-in availability. The affected session is not moved or cancelled until the student accepts. |
| `GET /api/consultations/schedule-conflicts/mine`, `PUT /api/consultations/schedule-conflicts/:id/preferences` | Affected student; lists their open schedule conflicts and records explicit willingness plus non-overlapping availability windows. |
| `GET /api/consultations/notifications`, `PATCH /api/consultations/notifications/:id/read` | Authenticated; notifications are recipient-scoped. |
| `GET /api/consultations/admin/schedule-change-requests`, `POST /api/consultations/admin/schedule-change-requests/:id/decision` | Admin; reviews schedule changes, detects stale base revisions, records history, and creates conflicts for future sessions outside the approved hours. |
| `PATCH /api/consultations/admin/booking-settings` | Admin; updates the singleton booking limits. The booking horizon remains independently configurable; minimum notice cannot be reduced below 720 minutes and breaks cannot be reduced below 15 minutes. |
| `GET /api/consultations/admin/consultants/:consultantId/schedule`, `PUT /api/consultations/admin/consultants/:consultantId/subjects` | Admin; reads a consultant schedule and assigns consultation subjects. |
| `GET /api/consultations/admin/schedule-conflicts` | Admin; paginated conflict list. |

Schedule periods use ISO calendar weeks, Monday inclusive through the following Monday exclusive. A dated period overrides the recurring working-hours template only for that week; weeks without a period retain the legacy template behavior. This fallback preserves existing scheduling until consultants submit dated schedules. The 30-day booking horizon remains independent of the seven-day schedule period, and students continue to request availability by date range rather than choosing a week.

The date-summary endpoint accepts `subject_ids` as a comma-separated list of unique, non-empty IDs, offset-bearing ISO timestamps in `from` and `through` (with `through` later than `from`), and optional `duration_minutes` of 15, 30, 45, 60, 90, or 120 (default 60). The requested range may not exceed 31 days. Subject IDs are not validated against the catalog in query validation; unknown IDs can return an empty result. The response is `{ "dates": [...] }` with sorted, distinct `YYYY-MM-DD` strings and no consultant identities. Use `GET /api/consultations/availability` for the chosen date's actual slots and consultant details.

**Timezone limitation:** the date-summary implementation groups each slot using that consultant's own timezone and unions the resulting date strings. There is no configured shared application/calendar timezone, so consultants in different timezones can place the same instant on different local dates. The endpoint does not establish a finalized shared-calendar date or timezone contract; choose and approve one before frontend calendar integration.

### Scheduling policy status — approval pending

The following behaviors exist in the implementation, but implementation is not product approval. Treat each as pending product decision until explicitly approved:

- **FIFO replacement-placement priority:** currently ordered by the original affected session's `created_at`, with conflict ID as tie-breaker; earlier willing students are prioritized only when their stated availability covers the offered slot.
- **48-hour replacement-offer expiry:** currently set when an offer is created and enforced when a student responds or another offer is attempted; no background expiry worker is documented.
- **Shared calendar timezone:** unresolved; date-summary currently unions consultant-local dates as described above.
- **Concurrent pending schedule changes:** the database permits one pending legacy request per consultant and one pending request per consultant/week, so different weeks may have pending requests simultaneously.
- **Schedule publication with unresolved conflicts:** approval currently publishes the schedule and creates conflicts for affected future sessions; it does not require those conflicts to be resolved first.

Do not treat these implemented rules as approved policy. The schedule-period, placement-preference, offer-expiry, and minimum-notice/break-floor DDL is in `20261108180000_weekly_schedule_placement`; no migration is claimed to have been run against a database.

### Test and integration status

The latest full backend test run (`npm test`, Phase 9.23) passed **111 tests, 0 failed**. The suite is application-level and uses mocks for repository/database behavior where applicable. It does not verify PostgreSQL migration execution, trigger/constraint behavior, advisory-lock semantics, or real concurrent transactions against a PostgreSQL server. Frontend integration with these backend routes and any Supabase user/content data cutover remain separate future work.

### Administrator consultation oversight and interaction history

| Endpoint | Access and behavior |
|---|---|
| `GET /api/consultations/admin/requests` | Admin-only, paginated oversight list. Supports `consultant_id`, request `status`, `workflow_status`, `session_status`, request-created range `from`/`through`, and session-start range `session_from`/`session_through` (ISO timestamps with offsets; lower bound inclusive, upper bound exclusive). Includes workflow state, limited student display details, assigned consultant/status and response timestamp, lifecycle events, and pending cancellation requests. |
| `GET /api/consultations/admin/requests/:id` | Admin-only request detail with related sessions, assignments, response timestamps, pending/decided cancellation requests, and lifecycle events. |
| `GET /api/consultations/admin/requests/:id/interaction-history` | Admin-only paginated, chronological timeline of lifecycle events and participant messages. Each record has an explicit `type` (`lifecycle_event` or `message`); lifecycle events are not presented as messages. |
| `POST /api/consultations/sessions/:id/messages` | The request-owning student or assigned active consultant only. The authenticated identity is the sender; callers cannot specify another sender. Content is trimmed and limited to 10,000 characters. Admins cannot send messages or impersonate participants. |

These read-only administrator oversight endpoints cannot make consultant booking decisions. Consultant accept/decline/proposal actions remain on the existing assigned-consultant-only decision route. The history endpoint scopes both event and message records through their session's consultation request; unauthorized roles receive `403`, and an unknown request receives `404`.

The schema has no existing actual-message model: `consultation_session_events` remains lifecycle-only. Prisma defines `consultation_messages` with a session FK, sender FK, text content, creation timestamp, and chronological session index. The write route checks that the authenticated student owns the request or the authenticated consultant is the assigned active consultant; the participant-validation trigger is included in the second checked-in migration. Do not separately apply `sql/consultations-target-schema.sql`. No migration or SQL has been executed against a database. This minimal model adds no attachments, read receipts, or real-time messaging.

All session writes that can affect availability acquire a PostgreSQL transaction advisory lock keyed by consultant UUID (`hashtextextended(consultant_id::text, 321)`) before writes; multi-consultant operations sort IDs before acquiring locks. This covers booking, consultant/student lifecycle decisions, cancellation decisions, schedule approval/conflict creation, subject assignment/classification, and conflict replacement. The application preserves the active session statuses `scheduled`, `awaiting_consultant`, and `awaiting_student`; it never accepts or writes the generated `duration_minutes` value. Rescheduling retains prior session rows and links replacements through `rescheduled_from`.

The repository explicitly refreshes `consultation_requests.workflow_status` from the same precedence as the checked-in trigger (`schedule_conflict`, `awaiting_student`, `awaiting_consultant`, `cancellation_requested`, `confirmed`, `completed`, then terminal cancellation/decline or `legacy`). Accepting a replacement proposed for a schedule conflict resolves the conflict lineage and marks the prior active session `rescheduled`, avoiding two simultaneously active appointments. These behaviors must be covered by database constraints/triggers in the reviewed target-schema migration as well; Prisma validation alone does not install them.

`sql/consultations-target-schema.sql` is the reference source for the original supplemental target-schema DDL: the stored generated `duration_minutes`, source CHECK constraints and partial indexes, schedule/slot validation, session timestamp maintenance, and request-workflow synchronization triggers. That DDL is integrated into the second checked-in Prisma migration. The third migration extends slot validation for dated weekly periods, adds student placement preferences and offer expiry, and enforces the 12-hour/15-minute floors. The SQL file is not an additional deployment step. Prisma deliberately omits the generated column from the model. The checked-in migration history has not been executed against a database.

## Database cutover prerequisites

No database was contacted or changed in Phase 4. The APIs use the Phase 3 target identity (`app_users.id`) and must not be pointed at the existing Supabase schema before a reviewed cutover migration is applied:

- Replace all relevant foreign keys from `auth.users` with `app_users`, including `profiles.id`, `user_roles.user_id`, attempt/application/bookmark owners, and editorial `created_by`/`updated_by` references. Preserve the existing `CASCADE` and `SET NULL` delete actions.
- Define a controlled identity/data backfill before cutover: retain existing user UUIDs and roles, resolve collisions under normalized-email uniqueness, and decide how Supabase password hashes will be reauthenticated or upgraded (the new login currently verifies Argon2id hashes). Do not copy users until that migration plan is approved.
- Replace `auth.uid()` defaults and the auth-user creation trigger with explicit application identity. Registration now creates the corresponding `profiles` row and student role in the same Prisma transaction.
- Recreate/grant service-database privileges for the custom backend. In particular, legacy RLS revoked direct access to answer-key tables and relied on `auth.uid()`/`is_admin()`; Express now enforces those visibility rules. Do not expose a privileged database credential to clients.
- Preserve the SQL triggers/constraints described above, or deliberately replace them with reviewed target-schema SQL before deployment. `@updatedAt` is not a substitute for the legacy database timestamp triggers.
- Preserve unique keys and FK actions, including opportunity application uniqueness, the bookmark composite key, and the question content/key relationship. These are relied on for concurrent duplicate prevention and content integrity.
- Validate the content migration and its five-locale requirements against the existing authored records before enabling writes.

The Prisma relations for profiles, roles, practice attempts, applications, bookmarks, and editorial authors now point at `AppUsers` to describe the intended target schema. The old SQL files are unchanged and still point at Supabase Auth; Prisma validation does not perform that cutover. No migrations, SQL, database resets, or live database requests were run.

## Start the API

Run the development server with automatic restarts:

```sh
npm run dev
```

Run the server normally with:

```sh
npm start
```

## Health check

With the server running, request `GET http://localhost:3001/api/health` (replace `3001` if using another port). A successful response is:

```json
{
  "status": "ok",
  "message": "API is running"
}
```
