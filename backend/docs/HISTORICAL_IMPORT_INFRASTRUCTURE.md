# Historical import infrastructure

This stage provides schema and testable importer interfaces; it does not execute an import.
No source database connection or real target insertion is configured.

## Objects

- `historical_import_runs`: approved run lifecycle and target/source snapshot identity.
- `import_staging_rows`: immutable source payload, deterministic checksum, parent dependency,
  batch position, validation state, and proposed non-operational classification.
- `import_ledger`: exact source-to-target identity and target checksum evidence.
- `import_quarantine`: invalid or conflicting records with sanitized reason and audit resolution.
- `import_operational_releases`: explicit future approval queue for later operational activation.

## Run lifecycle

1. A migration-owner identity creates a draft.
2. A reviewer approves a 24-hour run and receives a protected encrypted nonce handoff.
3. The importer retrieves ciphertext, decrypts outside PostgreSQL, and begins the run.
4. Staging rows are validated parent-first.
5. A ledger row is claimed once for an exact staging/source/target identity.
6. Imported target state is checksummed and verified.
7. Conflicts or failures go to quarantine.
8. A reviewer separately approves or rejects operational release.

## Idempotency and recovery

Staging identity is unique by run, source table, source record ID, and source record version.
The ledger is unique by staging row and source identity, and optionally target identity.
The claim helper refuses mismatched target state instead of upserting.
Repeated processing verifies an existing ledger/target checksum and does not insert again.
An interrupted batch resumes from staging batch order and ledger verification.

## Stable source identity

The stable identity is `(source_database_identity, source_table, source_record_id)`.
Run ID, source snapshot/version, and source record version remain separate metadata.

When the same source record appears in a new run:

- A matching source checksum and verified target state recognizes the existing import and
  does not insert it again.
- A changed source checksum is quarantined as `SOURCE_CHECKSUM_CHANGED`; the old target
  and old ledger identity are not overwritten.
- A claimed or imported incomplete attempt resumes through ledger verification.
- Two source records cannot claim the same target table/identity.

Target checksum mismatches against an existing target are quarantined as conflicts.

## Historical isolation

All staged consultation sessions must propose `historical` or `unclassified`.
The target writer interface rejects any proposed `operational` state.
The infrastructure does not create reminder jobs, conflict records, scheduling changes,
notifications, or active availability changes.

## Source and target prerequisites

The implementation does not contain source credentials or an external source adapter.
The target writer must be approved and implemented in a later execution stage.
The existing schedule and reminder triggers remain unchanged.

## Supabase export preparation checklist

No real Supabase export is present in this repository. The following is the approved
offline preparation procedure; it does not require or authorize connecting to Supabase.

### Required source tables

Export the supported source tables listed above. Supabase Auth and application tables
must be exported without secret-bearing fields:

- `auth.users`: source identity, normalized email, email verification, account timestamps,
  disabled/banned state, and encrypted password metadata only as approved for migration.
  Password verifier details must not be printed or placed in a report.
- `profiles`
- `user_roles`
- `consultant_applications`
- `consultant_application_subjects`
- `consultant_invitations`
- `consultant_profiles`
- `consultant_subjects`
- `consultant_working_hours`
- `consultant_schedule_periods`
- `consultant_schedule_change_requests`
- `consultant_schedule_history`
- `consultation_requests`
- `consultation_request_subjects`
- `consultation_sessions`
- `consultation_session_events`
- `consultation_messages`
- `consultation_subjects`
- `consultation_schedule_conflicts`
- `consultation_schedule_conflict_preferences`
- `consultation_cancellation_requests`
- `in_app_notifications`
- `practice_question_keys`
- `practice_question_content`
- `practice_attempts`
- `essay_examples`
- `opportunities`
- `opportunity_applications`
- `opportunity_bookmarks`

Storage objects are not represented in the JSONL target mapping unless a separately
approved field mapping exists. Do not export storage service credentials or signed URLs.

### Required manifest fields

Every export must include:

- A stable source database identity, not only a database name.
- A unique snapshot ID.
- Export timestamp.
- Format version `1`.
- Each declared table name.
- JSONL filename.
- Exact record count.
- Source snapshot checksum, if the export system provides it.

### JSONL export rules

- One UTF-8 JSON object per line.
- No JSON arrays, CSV headers, or trailing comma after the final object.
- One file per supported source table.
- Preserve source record IDs and foreign-key IDs.
- Export timestamps as ISO-8601 with timezone offset or Z.
- Export JSON/JSONB fields as JSON objects or arrays.
- Record counts must match the number of parsed JSON objects.

### Password and account decisions

Do not assume Supabase password hashes are portable to the target Argon2id verifier.
The migration report must quarantine or defer accounts when compatibility is unresolved.
Approved account decisions include:

- Preserve user UUID and email mapping.
- Verify normalized-email uniqueness.
- Verify password/verifier compatibility offline.
- Force password reset or re-authentication where compatibility cannot be proven.
- Never place password hashes or secrets in reports or logs.

## File-based Supabase snapshot dry run

The dry-run command is:

```sh
npm run historical-import:dry-run -- <snapshot-directory> <output-directory>
```

The snapshot directory must contain `manifest.json` and one JSONL file for each declared
supported table. The manifest shape is:

```json
{
  "sourceDatabaseIdentity": "stable-source-database-identity",
  "snapshotId": "approved-snapshot-id",
  "exportedAt": "2025-01-01T00:00:00Z",
  "formatVersion": "1",
  "tables": [
    {
      "name": "app_users",
      "file": "app_users.jsonl",
      "recordCount": 123
    }
  ]
}
```

Do not substitute a database name alone for `sourceDatabaseIdentity`. It must identify the
actual source database/export lineage. JSONL files contain one JSON object per line. No
credentials or private source data belong in the manifest or report.

Supported table names are the documented transformer keys, including users, profiles,
consultation, consultant, opportunity, practice, essay, and notification source tables.
Unsupported table names make the manifest invalid. Missing files and record-count mismatches
are quarantined or block eligibility.

The command writes:

- `snapshot-dry-run.json`: machine-readable report.
- `snapshot-dry-run.md`: readable summary.

Neither report claims data was imported. It reports validation and eligibility only.

## Entity mapping coverage

Supported entity transformers include:

- `app_user`, `profile`, `student_profile`, `user_role`
- `consultant_profile`, `consultant_subject`, `consultant_application`,
  `consultant_application_subject`, `consultant_invitation`
- `consultation_request`, `consultation_request_subject`, `consultation_session`,
  `consultation_session_event`, `consultation_message`, `consultation_subject`,
  `consultation_schedule_conflict`, `consultation_cancellation_request`
- `consultant_working_hours`, `consultant_schedule_period`,
  `consultant_schedule_change`, `consultant_schedule_history`
- `in_app_notification`
- `practice_question`, `practice_attempt`
- `essay`
- `opportunity`, `opportunity_application`, `opportunity_bookmark`

## Explicit unsupported fields

- Individual practice-answer records have no target model in the current Prisma schema.
  They are transformed as `PRACTICE_ANSWER_TARGET_NOT_SUPPORTED` and quarantined.
- Legacy password compatibility is not assumed; source password hashes require verified
  target/argon2 compatibility analysis before an account may be activated.
- Legacy source fields not represented by a target column are not invented or silently dropped.
  They remain in source payload for quarantine/approved mapping review.
- Historical sessions always propose `historical` and may propose `unclassified` only where
  source evidence is insufficient. They never propose `operational`.

## Stage 8.4 transformations and validation

This stage implements deterministic transformation and validation only. No historical source
data has been imported.

### Implemented entity coverage

- Users, roles, and profiles: `app_users`, `user_roles`, and `profiles`.
- Consultant subjects, applications, application subjects, profiles, and invitations.
- Consultation requests, request subjects, sessions, session events, messages, and subjects.
- Consultant working hours, schedule periods, schedule change requests, and schedule history.
- Consultation schedule conflicts and conflict preferences.
- In-app notifications.
- SAT question keys, question content, and attempt aggregates.
- Essay examples.
- Opportunities, opportunity bookmarks, and opportunity applications.
- Consultation cancellation requests.

All mapped source IDs are preserved. Composite IDs are represented in the staging identity as
the ordered source key fields; JSON is retained as JSON, explicit nulls remain null, timestamp
values require ISO-8601 offsets and up to six fractional digits, and the original offset and
microseconds are retained for PostgreSQL to interpret. Calendar dates remain dates.
Enum values map through explicit allowlists. IANA time zones and local schedule times are
validated. Optional fields are omitted only when absent in the source; no source value is
fabricated to satisfy a target field.

### Unsupported or incomplete entities

- Individual `practice_answers`: there is no target table; the current target stores attempt
  aggregates only. These records are explicitly quarantined.
- A standalone `consultant_schedule_exceptions` source entity: no mapping exists. Weekly
  exceptions represented by `consultant_schedule_change_requests.scope = weekly_exception` are
  supported as schedule changes; they are not silently remapped from a different source shape.
- Generic `events`: only `consultation_session_events` has a target mapping. Other event types
  are unsupported until a specific source and target mapping is defined.
- Password verifier portability is not established. Preserving a verifier does not authorize
  account activation; account compatibility or reset handling requires a separate decision.
- Storage objects and fields without target columns remain unsupported pending an approved
  mapping; they must not be inferred from signed URLs or credentials.

### Validation and quarantine rules

Validation checks required source fields, IDs, enum values and workflow statuses, timestamps,
dates, JSON values, time zones, local-time ranges, email normalization, and consultation-session
time ranges. Schedule windows must use one timezone and are compared as local clock values;
conflict preferences allow at most 32 windows. Parent sets are built only from independently
valid records and recursively pruned when a required parent is invalid or missing. Missing parents,
duplicate IDs, malformed values, and changed source
checksums receive stable reason codes and are quarantined with sanitized details. Passwords,
tokens, and source payloads are not copied into quarantine explanations.

### Idempotency and changed sources

Staging uses stable source database identity, table, record ID, and source record version across
runs. A SECURITY DEFINER database function checks run authorization and performs the insert or
checksum comparison under the staging identity's unique index. Replaying an unchanged staged
source identity returns the existing staging identity and does not insert a second staging row.
A different source or transformed checksum for that identity is reported as
`SOURCE_CHECKSUM_CHANGED` and recorded in quarantine; the previous staging row is not overwritten.
The import ledger continues to enforce stable cross-run source and target identities, reject
changed checksums, and recognize verified identical target state. Snapshot dry-run validation can
also accept a read-only ledger checksum map so an operator can report prior verified imports; no
database connection is implemented by the dry-run.

### Requirements before an actual import

- Obtain an approved, immutable export with complete table/record counts and trusted snapshot
  identity. Confirm all referenced parent tables and unsupported entities are accounted for.
- Resolve password verifier compatibility, missing parents, and any quarantined mapping decisions.
- Independently review and approve source-to-target mapping and target initialization.
- Implement and review a target writer and source reader, then exercise them against an isolated,
  approved target with backups and recovery evidence.
- Regenerate the Prisma client in an authorized stage, and run focused automated and PostgreSQL
  integration tests before any production import.
- Retain the existing import authorization, ledger, quarantine, and operational-session isolation
  protections. Historical sessions must remain non-operational until a separate release approval.

### Retry and migration history limits

The target writer is not implemented. The coordinator therefore requires a writer adapter that
can find a target by deterministic identity and atomically insert-if-absent, then compare the
canonical checksum; without those methods, it returns a structured failure and performs no insert.
Observed target checksum conflicts are quarantined. Transient failures leave a row retryable so a
later attempt can reconcile the target before considering an insert.
The pipeline must not be described as production ready until that adapter and its concurrency
behavior are independently reviewed and tested.

Migration `20261210100000_historical_import_infrastructure` was modified after creation during
Stage 8.4. Do not edit it further in place. Its migration checksum may differ from the checksum
recorded by databases where the original migration was already applied. The new forward migration
`20261216120000_historical_import_safe_staging` adds narrowly scoped authorized staging,
quarantine, listing, and ledger lookup functions. Deployment owners must determine whether the
older migration was applied and reconcile Prisma migration checksums under the established
deployment process. If legacy ledger rows exist, compare source checksum semantics and target
identity/checksum evidence before resuming any run; do not assume those records are compatible or
overwrite them. No database state was inspected as part of this implementation.

Eligibility for later import requires every declared supported source table, no unresolved mapping,
all declared rows parsed and valid, and an empty quarantine. Because practice answers, standalone
schedule exceptions, and generic non-consultation events remain unresolved, current dry runs cannot
claim eligibility for a complete historical import.

## Validation and quarantine reasons

Validation is deterministic and reports:

- `MISSING_REQUIRED_FIELD:<field>`
- `INVALID_UUID:<field>`
- `INVALID_TIMESTAMP:<field>`
- `INVALID_DATE:<field>`
- `INVALID_JSON:<field>`
- `INVALID_SESSION_RANGE`
- `UNKNOWN_ENUM:<field>:<value>`
- `SOURCE_CHECKSUM_CHANGED`
- `CROSS_RUN_SOURCE_CHECKSUM_CHANGED`
- `CROSS_RUN_ALREADY_VERIFIED`
- `UNMAPPED_ENTITY`
- `PRACTICE_ANSWER_TARGET_NOT_SUPPORTED`
