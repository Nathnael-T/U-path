# Backend readiness

## Status summary

### Implemented and verified

- Backend modules are wired under `/api`: authentication, profiles, learning, practice, essays, opportunities/applications/bookmarks, consultant recruitment/invitations, consultations, and health.
- The runtime uses the Prisma 7 PostgreSQL adapter and backend-owned authentication. A source scan found no Supabase imports or `auth.*` references in `backend/src`, `backend/prisma`, or `backend/sql`.
- API requests use Zod validation, shared pagination, and the common error handler. Public learning/essay/opportunity reads are intentional; protected resources use authenticated identity and role/ownership checks.
- Browser CORS now advertises the implemented methods (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`). Unsafe requests still require the configured Origin and CSRF header.
- Offline tests and Prisma schema validation/generation have been run without a database connection. See the completion report for the exact command results.

### Required during new database initialization

`prisma/schema.prisma` is the schema definition; this repository currently has no checked-in Prisma migration directory or baseline migration. The Prisma schema contains 30 models and 14 enums. Its mapped tables are:

`app_users`, `auth_sessions`, `profiles`, `user_roles`, `practice_question_keys`, `practice_attempts`, `practice_question_content`, `essay_examples`, `opportunities`, `opportunity_applications`, `opportunity_bookmarks`, `consultant_applications`, `consultant_application_subjects`, `consultant_application_rate_limits`, `consultant_invitations`, `consultation_requests`, `consultation_request_subjects`, `consultation_sessions`, `consultation_session_events`, `consultation_messages`, `consultation_subjects`, `consultant_profiles`, `consultant_subjects`, `consultant_working_hours`, `consultant_schedule_change_requests`, `consultant_schedule_history`, `consultation_booking_settings`, `consultation_schedule_conflicts`, `consultation_cancellation_requests`, and `in_app_notifications`.

The mapped PostgreSQL enums are:

`app_role`, `practice_subject`, `opportunity_publication_status`, `opportunity_application_status`, `consultation_request_status`, `opportunity_type`, `opportunity_location_scope`, `opportunity_work_arrangement`, `opportunity_compensation_type`, `opportunity_field_of_interest`, `editorial_content_status`, `consultant_application_status`, `consultant_invitation_status`, and `consultation_session_status`.

Before application startup against a new database:

1. Provision an empty PostgreSQL database and a dedicated backend database role with only the required application privileges. No RLS policy is represented by Prisma; authorization is enforced in Express, so the database credential must remain server-side.
2. Create and review a first-install schema baseline from the checked-in Prisma schema. Do not treat `prisma validate` or `prisma generate` as schema installation. No migration was generated or applied during this phase.
3. Apply the baseline before `sql/consultations-target-schema.sql`. The supplemental file references tables, columns, enum values, and relations from the baseline, including `consultation_messages`, `user_roles`, `app_role`, and consultation tables.
4. Apply the supplemental SQL exactly once to a clean matching schema, after reviewing its whole-file contents and the intended PostgreSQL version. It contains non-idempotent `ALTER TABLE ... ADD` statements and is not a repeatable migration.
5. Initialize required singleton/configuration/catalog rows using a separately approved seed plan. No seed data or initialization records were created in this phase.
6. Configure `DATABASE_URL`, the allowed `FRONTEND_ORIGIN`, and a strong `SESSION_SECRET` in the deployment environment. Never expose the database URL or session secret to clients.

The Prisma datasource and supplemental SQL use PostgreSQL-native `uuid`, `text`, `date`, `time`, `timestamptz`, `jsonb`, and `interval` types/functions. No `CREATE EXTENSION` statement or Prisma extension requirement is declared. UUID defaults use `gen_random_uuid()`; confirm that the selected PostgreSQL version provides this built-in function (PostgreSQL 13 or later).

Prisma does not represent the following supplemental behavior, which must be preserved outside the Prisma schema:

- Stored generated column `consultation_sessions.duration_minutes`, derived from `ends_at` and `starts_at`.
- Named CHECK constraints:
  - Sessions: `consultation_sessions_ends_at_check`, `consultation_sessions_duration_minutes_check`, `consultation_sessions_time_zone_check`, `consultation_sessions_meeting_url_check`, `consultation_sessions_location_check`, `consultation_sessions_meeting_url_https_check`.
  - Requests/profiles/schedules: `consultation_requests_workflow_status_check`, `consultation_requests_contact_detail_check`, `consultant_profiles_schedule_revision_check`, `consultant_working_hours_iso_weekday_check`, `consultant_working_hours_time_zone_check`, `consultant_working_hours_range_check`.
  - Schedule changes/history: `consultant_schedule_change_requests_revision_check`, `consultant_schedule_change_requests_status_check`, `consultant_schedule_change_requests_review_check`, `consultant_schedule_change_requests_rejection_check`, `consultant_schedule_change_requests_schedule_check`, `consultant_schedule_history_action_check`.
  - Settings/conflicts/cancellations/events/notifications: `consultation_booking_settings_singleton_check`, `consultation_booking_settings_window_check`, `consultation_booking_settings_notice_check`, `consultation_booking_settings_break_check`, `consultation_schedule_conflicts_status_check`, `consultation_cancellation_requests_reason_check`, `consultation_cancellation_requests_status_check`, `consultation_cancellation_requests_decision_check`, `consultation_session_events_event_type_check`, `in_app_notifications_event_type_check`, `in_app_notifications_payload_check`.
- Partial indexes: unique `consultant_schedule_one_pending_idx` (pending schedule request per consultant); unique `consultation_cancellation_one_pending_idx` (pending cancellation per session); `consultation_sessions_consultant_start_idx` (scheduled sessions by consultant/start); `in_app_notifications_recipient_unread_idx` (unread notifications by recipient/time).
- Trigger functions and triggers:
  - `enforce_consultation_message_participant()` / `consultation_messages_check_participant` checks that the message sender is the request-owning student or assigned active consultant.
  - `enforce_consultation_working_hours()` / `consultant_working_hours_validate` and `enforce_consultation_session_schedule()` / `consultation_sessions_validate_schedule` enforce scheduling invariants.
  - `set_consultation_session_updated_at()` / `consultation_sessions_set_updated_at` maintains session update timestamps.
  - `sync_consultation_session_request_state()` / `consultation_session_sync_request`, `sync_consultation_conflict_request_state()` / `consultation_conflict_sync_request`, and `sync_consultation_cancellation_request_state()` / `consultation_cancellation_sync_request` maintain request workflow state.
- Helper functions `consultation_schedule_is_valid(p_schedule jsonb)`, `consultation_slot_is_valid(...)`, and `refresh_consultation_request_state(p_request_id uuid)` support schedule validation and workflow synchronization. These are `public` functions and set an empty search path; review their exact target-schema dependencies and privileges during database initialization.

The application also uses PostgreSQL transaction advisory locks for operations that can conflict over a consultant's schedule. Locking and transactional behavior is in the repository code; retain it alongside the supplemental constraints/triggers.

### Required during later frontend integration

- Integrate only against the standalone API mounted under `/api`; do not use Supabase client/database calls.
- Send the HTTP-only session cookie automatically for authenticated requests. Unsafe browser requests must send the exact configured `Origin` and `X-CSRF-Protection: 1`; CORS credentials are enabled only for the configured origin.
- Use the server's JSON response shapes and pagination envelope `{ data, pagination }`. Some controllers wrap the result under resource keys such as `requests`, `history`, or `attempts`.
- Account for server-derived identity and permissions: callers cannot submit another user's identity; answer keys are withheld from ordinary learning reads; admins can inspect consultation histories but cannot act as student or consultant.
- Participant messages are distinct from consultation lifecycle events. The message API permits only the owning student or assigned active consultant to send; admin history access is read-only.
- Public content reads (learning questions/answers, published essays, and published opportunities) intentionally do not require a session. All client-visible routes and their contracts still need a separate frontend integration review; frontend code was not inspected in this phase.

### Deferred features and limitations

- Email verification and password reset.
- Session expiration/cleanup job.
- Distributed production rate limiting; current authentication limiter is process-local, while consultant-application submission limiting is persisted in PostgreSQL.
- Notification delivery outside the in-app notification records.
- No live database integration test, database initialization, seed, migration, or cutover was performed.

## Supabase cutover boundary

The backend runtime and target Prisma schema do not call Supabase or Supabase Auth functions. Historical Supabase migrations remain reference material and include Supabase-managed objects such as `auth.users`/`auth.uid()`. They are not a deployable target-database initialization script. Any later cutover or content/data preservation plan must explicitly replace those legacy dependencies and map ownership references to `app_users`; no production Supabase data should be migrated without a separately approved plan.
