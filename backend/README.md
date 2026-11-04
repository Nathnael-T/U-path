# U-Path backend foundation

This is a standalone Express 5 API package. It uses JavaScript ES modules, Prisma 7, and PostgreSQL.

## Installation

From this directory, install the dependencies:

```sh
npm install
```

## Configuration

Copy `.env.example` to `.env` and configure all required values. `DATABASE_URL`, `FRONTEND_ORIGIN`, and a `SESSION_SECRET` of at least 32 characters are required at startup. Generate the secret with a cryptographically secure random generator; do not commit it. The session cookie is HTTP-only, scoped to `/api`, and secure in production. Unsafe requests require the configured Origin and `X-CSRF-Protection: 1`.

Registration creates a student role only. Login issues an opaque random cookie token; PostgreSQL stores only its HMAC-SHA256 digest. Sessions have a fixed maximum lifetime and an inactivity timeout. Activity timestamps are updated no more often than the configured touch interval, without extending the absolute expiry.

The application-owned `app_users` and `auth_sessions` models are target-schema additions. `user_roles.user_id` now targets `app_users` in the Prisma target schema, but existing SQL still references Supabase `auth.users`. A future, separately reviewed SQL migration must replace that foreign key and the other `auth.users` foreign keys and `auth.uid()` defaults before the new authentication schema can be used against a migrated database. No cutover is performed here.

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
| Learning | `POST /api/learning/questions/:questionId/answer` | Public, matching the legacy answer-reveal RPC; body is `{ "choice": "A"\|"B"\|"C"\|"D", "locale"?: string }`. Returns correctness, correct option, and localized explanation; omitted or unsupported locales fall back to English as in SQL. |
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

Email delivery is **not implemented**. The invitation preparation endpoint only returns a token to the authorized administrator; it does not send an email. Do not mark an invitation sent until an approved email-delivery integration has delivered the token to the application email. The token possession plus account-email match is the acceptance proof; a separate email-verification workflow remains unimplemented.

Before deploying this module, a reviewed target-schema migration is required. There is no checked-in Prisma migration baseline yet, and no database migration was run. In addition to the already documented `auth.users` to `app_users` cutover, that migration must:

- Add the unique `token_hash` column to `consultant_invitations`, with no plaintext-token column.
- Replace legacy `auth.users` foreign keys for applicant, reviewer, inviter, and consultant-profile user references with the corresponding `app_users` references while preserving delete actions. Keep `consultant_invitations.invited_user_id` without a foreign key unless that source behavior is deliberately redesigned.
- Replace the legacy invitation check that requires `invited_user_id` for every `sent` row. This flow creates/sends the invitation before the user account exists; allow `sent` with `invited_user_id IS NULL`, while still requiring `sent_at`, and require a non-null invited user for `accepted`. Preserve the existing accepted-at/status consistency check.
- Preserve the application rate-limit table/checks and all legacy consultant-application and subject constraints/triggers. The repository uses parameterized SQL for the atomic rate-limit upsert and per-normalized-email advisory transaction lock.
- Enforce account-email canonicalization in PostgreSQL with a check equivalent to `normalized_email = lower(btrim(email))`, in addition to the unique constraint on `app_users.normalized_email`; application-level normalization alone is insufficient.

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
| `POST /api/consultations/bookings` | Student; creates a request and `awaiting_consultant` session atomically. Initial booking durations are 15, 30, 45, 60, 90, or 120 minutes, with starts on a 15-minute boundary. |
| `GET /api/consultations/requests`, `GET /api/consultations/requests/:id` | Authenticated owner/assigned active consultant/admin; paginated list and authorized request detail. |
| `PATCH /api/consultations/requests/:id/subjects` | Admin; replaces a request's subject classification. |
| `GET /api/consultations/sessions`, `GET /api/consultations/sessions/:id`, `GET /api/consultations/sessions/:id/events` | Authenticated student owner, assigned active consultant, or admin. |
| `POST /api/consultations/sessions/:id/consultant-decision` | Assigned active consultant; accepts, declines, or proposes a new start/end/time-zone. |
| `POST /api/consultations/sessions/:id/reschedule-response` | Student request owner; accepts a proposal or rejects it with explicit replacement start/end/time-zone. Replacement durations preserve the source's whole-minute slot behavior and do not use the initial-booking duration allowlist. |
| `POST /api/consultations/sessions/:id/cancellations`, `GET /api/consultations/sessions/:id/cancellations` | Appointment participants; only scheduled sessions can receive cancellation requests. |
| `POST /api/consultations/cancellations/:id/decision` | The other appointment participant; approval cancels the session, rejection leaves it scheduled. |
| `POST /api/consultations/sessions/:id/complete` | Assigned active consultant; only after the scheduled end. |
| `GET /api/consultations/consultant/schedule` | Assigned active consultant's own approved working hours and subject eligibility. |
| `POST /api/consultations/consultant/schedule-change-requests` | Active consultant; submits a complete proposed schedule for administrative review. Working hours change only after approval. |
| `GET /api/consultations/consultant/schedule-conflicts`, `POST /api/consultations/consultant/schedule-conflicts/:id/resolve` | Assigned active consultant; lists conflicts and proposes a replacement slot without moving/cancelling the affected session. |
| `GET /api/consultations/notifications`, `PATCH /api/consultations/notifications/:id/read` | Authenticated; notifications are recipient-scoped. |
| `GET /api/consultations/admin/schedule-change-requests`, `POST /api/consultations/admin/schedule-change-requests/:id/decision` | Admin; reviews schedule changes, detects stale base revisions, records history, and creates conflicts for future sessions outside the approved hours. |
| `PATCH /api/consultations/admin/booking-settings` | Admin; updates the singleton booking limits. |
| `GET /api/consultations/admin/consultants/:consultantId/schedule`, `PUT /api/consultations/admin/consultants/:consultantId/subjects` | Admin; reads a consultant schedule and assigns consultation subjects. |
| `GET /api/consultations/admin/schedule-conflicts` | Admin; paginated conflict list. |

### Administrator consultation oversight and interaction history

| Endpoint | Access and behavior |
|---|---|
| `GET /api/consultations/admin/requests` | Admin-only, paginated oversight list. Supports `consultant_id`, request `status`, `workflow_status`, `session_status`, request-created range `from`/`through`, and session-start range `session_from`/`session_through` (ISO timestamps with offsets; lower bound inclusive, upper bound exclusive). Includes workflow state, limited student display details, assigned consultant/status and response timestamp, lifecycle events, and pending cancellation requests. |
| `GET /api/consultations/admin/requests/:id` | Admin-only request detail with related sessions, assignments, response timestamps, pending/decided cancellation requests, and lifecycle events. |
| `GET /api/consultations/admin/requests/:id/interaction-history` | Admin-only paginated, chronological timeline of lifecycle events and participant messages. Each record has an explicit `type` (`lifecycle_event` or `message`); lifecycle events are not presented as messages. |
| `POST /api/consultations/sessions/:id/messages` | The request-owning student or assigned active consultant only. The authenticated identity is the sender; callers cannot specify another sender. Content is trimmed and limited to 10,000 characters. Admins cannot send messages or impersonate participants. |

These read-only administrator oversight endpoints cannot make consultant booking decisions. Consultant accept/decline/proposal actions remain on the existing assigned-consultant-only decision route. The history endpoint scopes both event and message records through their session's consultation request; unauthorized roles receive `403`, and an unknown request receives `404`.

The schema has no existing actual-message model: `consultation_session_events` remains lifecycle-only. Prisma now defines `consultation_messages` with a session FK, sender FK, text content, creation timestamp, and chronological session index. The write route checks that the authenticated student owns the request or the authenticated consultant is the assigned active consultant; `sql/consultations-target-schema.sql` also contains a participant-validation trigger for the target database. Include the model in the Prisma baseline and preserve/apply this supplemental trigger only as part of the separately reviewed target-schema SQL rollout. No SQL or migrations have been applied. This minimal model adds no attachments, read receipts, or real-time messaging.

All session writes that can affect availability acquire a PostgreSQL transaction advisory lock keyed by consultant UUID (`hashtextextended(consultant_id::text, 321)`) before writes; multi-consultant operations sort IDs before acquiring locks. This covers booking, consultant/student lifecycle decisions, cancellation decisions, schedule approval/conflict creation, subject assignment/classification, and conflict replacement. The application preserves the active session statuses `scheduled`, `awaiting_consultant`, and `awaiting_student`; it never accepts or writes the generated `duration_minutes` value. Rescheduling retains prior session rows and links replacements through `rescheduled_from`.

The repository explicitly refreshes `consultation_requests.workflow_status` from the same precedence as the checked-in trigger (`schedule_conflict`, `awaiting_student`, `awaiting_consultant`, `cancellation_requested`, `confirmed`, `completed`, then terminal cancellation/decline or `legacy`). Accepting a replacement proposed for a schedule conflict resolves the conflict lineage and marks the prior active session `rescheduled`, avoiding two simultaneously active appointments. These behaviors must be covered by database constraints/triggers in the reviewed target-schema migration as well; Prisma validation alone does not install them.

`sql/consultations-target-schema.sql` contains the supplemental, one-time DDL for the target schema: the stored generated `duration_minutes`, source CHECK constraints and partial indexes, schedule/slot validation, session timestamp maintenance, and request-workflow synchronization triggers. Prisma deliberately omits the generated column; the supplemental DDL adds it from the preserved start/end timestamps after the baseline tables are created. Apply it only after a separately reviewed Prisma baseline and data-preservation plan. The file has not been executed, and no database was contacted in this phase.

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
