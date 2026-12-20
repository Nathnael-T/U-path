# Backend readiness

## Status summary

### Current implementation status (offline/static checks only)

The latest full backend test run (`npm test`, Phase 9.23) passed 111 tests with 0 failures. These are application-level tests; repository/database behavior is mocked where applicable. The result does not verify PostgreSQL migrations, triggers, constraints, transaction locks, or concurrency.

- Backend modules are wired under `/api`: authentication, profiles, learning, practice, essays, opportunities/applications/bookmarks, consultant recruitment/invitations, consultations, and health.
- The runtime uses the Prisma 7 PostgreSQL adapter and backend-owned authentication. A source scan found no Supabase imports or `auth.*` references in `backend/src`, `backend/prisma`, or `backend/sql`.
- API requests use Zod validation, shared pagination, and the common error handler. Public learning/essay/opportunity reads are intentional; protected resources use authenticated identity and role/ownership checks.
- Browser CORS now advertises the implemented methods (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`). Unsafe requests still require the configured Origin and CSRF header.
- In production, Express trusts one reverse-proxy hop for `request.ip`; consultant-application IP fingerprints and standard rate limits rely on the Render service being reachable through exactly that proxy topology. Authentication/answer-reveal limits are process-local; consultant-application limits are persisted.
- Offline tests and Prisma schema validation/generation have been run without a database connection. These checks do not prove that the migrations execute successfully on PostgreSQL.

### Checked-in database initialization

`prisma/schema.prisma` is the schema definition. The checked-in migrations, in timestamp order, cover baseline/supplemental consultation features, staged schedule activation, effective booking restrictions, conflict lifecycle, historical-session isolation, activation locking, import authorization, and import infrastructure. Apply the complete migration history rather than a partial migration subset. Each migration is transaction-wrapped and none is claimed to have been applied to a database. The schema contains 32 models and 14 enums. Its mapped tables are:

`app_users`, `auth_sessions`, `profiles`, `user_roles`, `practice_question_keys`, `practice_attempts`, `practice_question_content`, `essay_examples`, `opportunities`, `opportunity_applications`, `opportunity_bookmarks`, `consultant_applications`, `consultant_application_subjects`, `consultant_application_rate_limits`, `consultant_invitations`, `consultation_requests`, `consultation_request_subjects`, `consultation_sessions`, `consultation_session_events`, `consultation_messages`, `consultation_subjects`, `consultant_profiles`, `consultant_subjects`, `consultant_working_hours`, `consultant_schedule_periods`, `consultant_schedule_change_requests`, `consultant_schedule_history`, `consultation_booking_settings`, `consultation_schedule_conflicts`, `consultation_schedule_conflict_preferences`, `consultation_cancellation_requests`, and `in_app_notifications`.

The mapped PostgreSQL enums are:

`app_role`, `practice_subject`, `opportunity_publication_status`, `opportunity_application_status`, `consultation_request_status`, `opportunity_type`, `opportunity_location_scope`, `opportunity_work_arrangement`, `opportunity_compensation_type`, `opportunity_field_of_interest`, `editorial_content_status`, `consultant_application_status`, `consultant_invitation_status`, and `consultation_session_status`.

The API runtime Prisma adapter uses `API_DATABASE_URL`; the reminder worker uses `WORKER_DATABASE_URL`. For a dedicated UPath Supabase PostgreSQL testing/demo project, use distinct API and worker PostgreSQL LOGIN roles and Supavisor session-pooler URLs for pooled IPv4 connections. Use the project's direct connection for `DIRECT_DATABASE_URL` from an IPv6-capable host (or with the Supabase IPv4 add-on). Configure TLS with certificate and hostname verification (`sslmode=verify-full` and the provider root certificate if needed); do not disable certificate verification. Prisma migration commands read only `DIRECT_DATABASE_URL` from `prisma.config.ts`. Legacy `DATABASE_URL` references are not production runtime credentials. Confirm role privileges and the complete checked-in migration history before any approved initialization. Do not use `prisma db push` as a substitute for the migration history. Do not manually apply `sql/consultations-target-schema.sql` in addition to the migrations: its supplemental DDL is already integrated into the second migration. The schema requires PostgreSQL 14 or newer; select a currently supported Supabase version. Never apply these migrations to the existing hosted Supabase project.

After confirming the intended target database is initialized, run the seed explicitly with `npx prisma db seed` from `backend/`. Prisma's `prisma.config.ts` configures this command to run `node prisma/seed.js`; migration execution does not automatically invoke the seed. The seed initializes the eight consultation subject catalog rows and singleton booking settings only. It preserves existing rows on reruns and does not create an administrator. Create the initial administrator separately and interactively with `npm run admin:create`, after verifying the same intended database. Neither command should be run against an unintended database.

The earlier Phase 9 preparation audit stated there was no checked-in migration or seed implementation at that point. That statement is historical and has been superseded by the checked-in migration history and explicit seed command described above. No migrations or seeds are claimed to have been executed.

Before application startup, provision the intended PostgreSQL database and separate API and worker database roles with only required privileges. No RLS policy is represented by Prisma; authorization is enforced in Express, so database credentials must remain server-side. Configure `API_DATABASE_URL`, `WORKER_DATABASE_URL`, the allowed `FRONTEND_ORIGIN`, and a strong `SESSION_SECRET` in the deployment environment; never expose secrets to clients.

Historical-import authorization also requires trusted provisioning of `pgcrypto` functions in `public`: `gen_random_bytes(integer)`, `digest(bytea,text)`, `dearmor(text)`, and `pgp_pub_encrypt(text,bytea)`. The migration fails if they are unavailable; it does not install or relocate pgcrypto. Supabase's extension tooling commonly uses the `extensions` schema, so the new project's DBA must verify the required functions are available in `public` before applying the authorization migration. Approval encrypts the nonce for the registered importer public key and stores no plaintext nonce or private key.

The Prisma datasource and supplemental SQL use PostgreSQL-native `uuid`, `text`, `date`, `time`, `timestamptz`, `jsonb`, and `interval` types/functions. No `CREATE EXTENSION` statement or Prisma extension requirement is declared. UUID defaults use built-in `gen_random_uuid()`. The latest checked-in migration requires PostgreSQL 14 or newer for `range_agg` and multirange support; PostgreSQL 14 support ended on Supabase in July 2026, so confirm the new project's current supported server version.

Prisma does not represent the following supplemental behavior, which must be preserved outside the Prisma schema:

- Stored generated column `consultation_sessions.duration_minutes`, derived from `ends_at` and `starts_at`.
- Named CHECK constraints:
  - Sessions: `consultation_sessions_ends_at_check`, `consultation_sessions_duration_minutes_check`, `consultation_sessions_time_zone_check`, `consultation_sessions_meeting_url_check`, `consultation_sessions_location_check`, `consultation_sessions_meeting_url_https_check`.
  - Requests/profiles/schedules: `consultation_requests_workflow_status_check`, `consultation_requests_contact_detail_check`, `consultant_profiles_schedule_revision_check`, `consultant_working_hours_iso_weekday_check`, `consultant_working_hours_time_zone_check`, `consultant_working_hours_range_check`.
  - Schedule changes/history: `consultant_schedule_change_requests_revision_check`, `consultant_schedule_change_requests_status_check`, `consultant_schedule_change_requests_review_check`, `consultant_schedule_change_requests_rejection_check`, `consultant_schedule_change_requests_schedule_check`, `consultant_schedule_history_action_check`.
  - Settings/conflicts/cancellations/events/notifications: `consultation_booking_settings_singleton_check`, `consultation_booking_settings_window_check`, `consultation_booking_settings_notice_check`, `consultation_booking_settings_break_check`, `consultation_schedule_conflicts_status_check`, `consultation_cancellation_requests_reason_check`, `consultation_cancellation_requests_status_check`, `consultation_cancellation_requests_decision_check`, `consultation_session_events_event_type_check`, `in_app_notifications_event_type_check`, `in_app_notifications_payload_check`.
- Partial indexes: unique `consultant_schedule_one_pending_legacy_idx` (pending legacy schedule request per consultant); unique `consultant_schedule_one_pending_period_idx` (pending schedule request per consultant/week); unique `consultation_cancellation_one_pending_idx` (pending cancellation per session); `consultation_sessions_consultant_start_idx` (scheduled sessions by consultant/start); `consultation_sessions_pending_offer_expiry_idx` (pending replacement offers by expiry); `in_app_notifications_recipient_unread_idx` (unread notifications by recipient/time).
- Trigger functions and triggers:
  - `enforce_consultation_message_participant()` / `consultation_messages_check_participant` checks that the message sender is the request-owning student or assigned active consultant.
  - `enforce_consultation_working_hours()` / `consultant_working_hours_validate` and `enforce_consultation_session_schedule()` / `consultation_sessions_validate_schedule` enforce scheduling invariants.
  - `set_consultation_session_updated_at()` / `consultation_sessions_set_updated_at` maintains session update timestamps.
  - `sync_consultation_session_request_state()` / `consultation_session_sync_request`, `sync_consultation_conflict_request_state()` / `consultation_conflict_sync_request`, and `sync_consultation_cancellation_request_state()` / `consultation_cancellation_sync_request` maintain request workflow state.
- Helper functions `consultation_schedule_is_valid(p_schedule jsonb)`, `consultation_schedule_uses_time_zone(...)`, `consultation_slot_is_valid(...)`, and `refresh_consultation_request_state(p_request_id uuid)` support schedule validation and workflow synchronization. These are `public` functions and set an empty search path; review their exact target-schema dependencies and privileges during database initialization.

Consultant periods are ISO Monday-to-Monday calendar weeks. A period-specific schedule overrides the recurring weekly template for that week; periods not yet created continue to use the template for compatibility. Student placement is FIFO by original session creation time with conflict ID as the tie-breaker, and requires explicit student willingness and an availability window covering the offered slot. Offers expire after 48 hours; expiration is enforced when the student responds or another offer is attempted. The booking horizon remains separately configurable, with database-enforced floors of 720 minutes' notice and a 15-minute break.

The application also uses PostgreSQL transaction advisory locks for operations that can conflict over a consultant's schedule. Locking and transactional behavior is in the repository code; retain it alongside the supplemental constraints/triggers.

### Required during later frontend integration

- Integrate only against the standalone API mounted under `/api`; do not use Supabase client/database calls.
- Send the HTTP-only session cookie automatically for authenticated requests. Unsafe browser requests must send the exact configured `Origin` and `X-CSRF-Protection: 1`; CORS credentials are enabled only for the configured origin.
- Use the server's JSON response shapes and pagination envelope `{ data, pagination }`. Some controllers wrap the result under resource keys such as `requests`, `history`, or `attempts`.
- Account for server-derived identity and permissions: callers cannot submit another user's identity; answer keys are withheld from ordinary learning reads; admins can inspect consultation histories but cannot act as student or consultant.
- Participant messages are distinct from consultation lifecycle events. The message API permits only the owning student or assigned active consultant to send; admin history access is read-only.
- Public content reads for question text, published essays, and published opportunities do not require a session. SAT answer reveal requires an authenticated student and is rate-limited; the current frontend submits a selected choice for immediate feedback and records a completed attempt after the full set. Answer reveal is not tied to an already persisted attempt, so a student can still inspect keys through repeated permitted checks. This is not a bulk key endpoint, and public question-list selection excludes key fields.
- `/api/health` is liveness-only. `/api/health/ready` performs a `SELECT 1` database connectivity check and returns only a generic unavailable status on failure. This static review did not make a live readiness request and cannot establish database availability.
- Frontend/backend route families were statically reviewed for the Stage 5 readiness audit. This does not establish runtime compatibility or production cookie behavior.

### Deferred features and limitations

- Email verification and password reset.
- Session expiration/cleanup job.
- Distributed production rate limiting; current authentication limiter is process-local, while consultant-application submission limiting is persisted in PostgreSQL.
- Notification delivery outside the in-app notification records.
- No live database integration test, database initialization, seed, migration, or cutover was performed.

## Historical source cutover boundary

The backend runtime and target Prisma schema do not call Supabase or Supabase
Auth functions. Supabase project code and migrations are no longer retained in
this repository. Any later source-data cutover must use an independently
approved mapping to `app_users`; no production source data should be migrated
without that plan.

### Data migration still requires approval

No source database was accessed and no importer is implemented. An approved strategy and source-to-target mapping are required for user identities and profiles, roles, and user-owned records; SAT question content, answer keys, and localized questions/options/explanations; essay examples and translations; opportunities and applications; bookmarks and practice attempts; and consultation requests, schedules, sessions, notifications, and historical lifecycle records. Preserve UUIDs where feasible and map all foreign keys and ownership references to target `app_users`. Existing password hashes may not be compatible with the target Argon2id verifier; verify offline from approved metadata and plan reset/rehashing rather than assuming hash portability. Counts, duplicates, publication states, authored translations, and the actual live source contents remain unverified. Do not assume the target database is empty.

## Fresh-target operator sequence

Use the detailed procedure in [the backend README](../README.md#fresh-empty-postgresql-target) only for a fresh, empty PostgreSQL database. The required order is:

1. Configure `API_DATABASE_URL`, `WORKER_DATABASE_URL`, `DIRECT_DATABASE_URL`, `FRONTEND_ORIGIN`, and `SESSION_SECRET` in the deployment environment or a local untracked `.env` file; do not expose credentials. For the API and worker use distinct Supavisor session-pooler logins/URLs when pooled IPv4 connections are needed. Use a direct URL for `DIRECT_DATABASE_URL` from an IPv6-capable migration host or with the project's IPv4 add-on. Require SSL certificate and hostname verification.
2. Verify the database target is the new dedicated testing/demo project and the PostgreSQL server version is currently supported (the schema requires 14 or later). Confirm the migration role can apply the required DDL, the API and worker have only their reviewed privileges, and the required `pgcrypto` functions are visible in `public`.
3. Do not share runtime credentials or use `DATABASE_URL` as a production fallback. From `backend/`, apply the complete checked-in migration history in timestamp order with `npx prisma migrate deploy`; Prisma 7 reads the migration URL from `prisma.config.ts`. Never substitute `prisma db push` or apply these target migrations to the existing hosted Supabase project.
4. From `backend/`, explicitly seed with `npx prisma db seed`.
5. Use pgAdmin or approved read-only tooling to verify the eight consultation subject IDs (`college-planning`, `college-research`, `common-app`, `essays`, `financial-aid`, `sat-reading-writing`, `sat-math`, `opportunities`) and the singleton booking settings (30-day window, 12-hour notice, 15-minute break).
6. Create the initial administrator with `npm run admin:create` from `backend/`.
7. Start the API with `npm start`; check `GET /api/health` for HTTP liveness and `GET /api/health/ready` for a database connectivity result. Start the worker separately and confirm its startup log reports `database-ready`; it exits nonzero with a sanitized error name/code if `SELECT 1` fails. Do not claim service database readiness until both checks succeed against the intended database.

The migration command does not run the seed. Do not run `prisma db push` or apply `sql/consultations-target-schema.sql` separately. This sequence initializes only the new dedicated project; it is not a cutover from the existing hosted Supabase project. None of these operations is claimed to have been executed against PostgreSQL.

## Implemented scheduling behavior versus pending policy approval

The behaviors below are present in code and described above, but are **not approved product decisions**:

- FIFO replacement-placement priority (original session creation time, conflict ID tie-breaker).
- 48-hour replacement-offer expiry, currently enforced lazily when the student responds or another offer is attempted.
- Shared calendar timezone. Availability dates currently use each consultant's timezone and are unioned as local date strings; no finalized shared-calendar contract exists.
- Concurrent pending schedule-change policy. The current constraints allow one pending legacy request per consultant and one pending request per consultant/week, so different weeks can have pending requests simultaneously.
- Whether a schedule can be published while related conflicts remain unresolved. Current approval publishes the schedule and creates conflicts for affected future sessions.

The Phase 9.23 full test result is 111 passed, 0 failed. It does not replace PostgreSQL integration testing. Frontend integration and Supabase user/content data migration remain separate future work requiring their own review and approval.
