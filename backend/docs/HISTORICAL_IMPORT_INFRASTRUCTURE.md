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
