import assert from 'node:assert/strict'
import test from 'node:test'
import HistoricalImportTransformer from '../src/modules/historical-import/historical-import-transformer.js'
import HistoricalImportValidator from '../src/modules/historical-import/historical-import-validator.js'
import { checksumJson } from '../src/modules/historical-import/historical-import-checksum.js'
import { stableRecordId, SUPPORTED_TABLES } from '../src/modules/historical-import/snapshot-import.js'

const transformer = new HistoricalImportTransformer()
const userId = '00000000-0000-4000-8000-000000000001'
const sessionId = '00000000-0000-4000-8000-000000000002'

test('preserves source identities, explicit nulls, enum values, timestamps, and JSON', async () => {
  const row = await transformer.transform({
    entityType: 'consultant_application',
    sourcePayload: {
      id: sessionId,
      applicant_user_id: userId,
      full_name: 'A Consultant',
      email: 'A@example.test',
      normalized_email: 'a@example.test',
      phone_number: '123',
      grade: '12',
      personal_essay: 'History',
      status: 'approved',
      submitted_at: '2025-01-01T03:00:00+03:00',
      preferred_schedule: { days: ['Monday'] },
      public_rejection_reason: null,
    },
  })
  assert.equal(row.payload.id, sessionId)
  assert.equal(row.payload.status, 'approved')
  assert.equal(row.payload.submitted_at, '2025-01-01T03:00:00+03:00')
  assert.equal(row.payload.public_rejection_reason, null)
  assert.deepEqual(row.payload.preferred_schedule, { days: ['Monday'] })
})

test('snapshot mappings include keys/preferences and composite source identities are stable', () => {
  assert.equal(SUPPORTED_TABLES.get('practice_question_keys'), 'practice_question_key')
  assert.equal(SUPPORTED_TABLES.get('consultation_schedule_conflict_preferences'), 'consultation_schedule_conflict_preference')
  assert.notEqual(
    stableRecordId('consultant_subjects', { consultant_id: userId, subject_id: 'sat-math' }),
    stableRecordId('consultant_subjects', { consultant_id: userId, subject_id: 'sat-reading' }),
  )
})

test('transforms practice keys and consultation events with their target enums', async () => {
  const key = await transformer.transform({
    entityType: 'practice_question_key',
    sourcePayload: { question_id: 'sat-q-17', subject: 'reading-writing', correct_option: 'B', explanation_by_locale: { en: 'Evidence' } },
  })
  assert.equal(key.targetEntityType, 'practice_question_keys')
  assert.equal(key.payload.subject, 'reading_writing')
  const event = await transformer.transform({
    entityType: 'consultation_session_event',
    sourcePayload: { id: sessionId, session_id: sessionId, event_type: 'status_changed', previous_status: 'scheduled', new_status: 'completed', occurred_at: '2025-01-01T00:00:00Z' },
  })
  assert.equal(event.payload.previous_status, 'scheduled')
  assert.equal(event.payload.new_status, 'completed')
})

test('historical sessions cannot become operational and invalid times/zones/JSON are rejected', async () => {
  const session = await transformer.transform({
    entityType: 'consultation_session',
    sourcePayload: { id: sessionId, consultation_request_id: userId, assigned_consultant_id: userId, starts_at: '2025-01-01T10:00:00Z', ends_at: '2025-01-01T11:00:00Z', time_zone: 'UTC', status: 'scheduled' },
  })
  session.payload.operational_state = 'operational'
  const validator = new HistoricalImportValidator()
  const invalid = await validator.validate({
    sourceRow: { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'sessions', sourceRecordId: 'session-1', entityType: 'consultant_working_hours', sourcePayload: { id: sessionId, consultant_id: userId, iso_weekday: 8, starts_local: '25:00', ends_local: '08:00', time_zone: 'Not/AZone' } },
    transformed: { payload: { schedule: 'not-json' } },
  })
  assert.ok(invalid.errors.includes('INVALID_INTEGER:iso_weekday'))
  assert.ok(invalid.errors.includes('INVALID_TIME:starts_local'))
  assert.ok(invalid.errors.includes('INVALID_TIME_ZONE:time_zone'))
  const invalidSchedule = await validator.validate({
    sourceRow: { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'schedule', sourceRecordId: 'period-1', entityType: 'consultant_schedule_period', sourcePayload: { id: sessionId, consultant_id: userId, week_start: '2025-01-06', time_zone: 'UTC', schedule: 'not-json', revision: 0, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' } },
    transformed: { payload: {} },
  })
  assert.ok(invalidSchedule.errors.includes('INVALID_JSON:schedule'))
  const sessionValidation = await validator.validate({
    sourceRow: { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'sessions', sourceRecordId: 'session-2', entityType: 'consultation_session', sourcePayload: { id: sessionId, consultation_request_id: userId, assigned_consultant_id: userId, starts_at: '2025-01-01T10:00:00Z', ends_at: '2025-01-01T11:00:00Z', time_zone: 'UTC', status: 'scheduled' } },
    transformed: session,
  })
  assert.ok(sessionValidation.errors.includes('UNSUPPORTED_OPERATIONAL_STATE'))
})

test('missing parents, malformed timestamps, unsupported enums, and duplicate identities are quarantined', async () => {
  const knownSources = new Map([['app_user', new Set()]])
  const seenInSnapshot = new Map()
  const validator = new HistoricalImportValidator({ knownSources, seenInSnapshot })
  const sourceRow = {
    sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'roles', sourceRecordId: 'role-1', entityType: 'user_role',
    sourcePayload: { user_id: userId, role: 'owner' },
  }
  const transformed = await transformer.transform(sourceRow)
  const first = await validator.validate({ sourceRow: { ...sourceRow, sourceChecksum: checksumJson(sourceRow.sourcePayload) }, transformed })
  assert.ok(first.errors.includes('UNKNOWN_ENUM:role:owner'))
  assert.ok(first.errors.includes('MISSING_PARENT:user_id:app_user'))
  const second = await validator.validate({ sourceRow: { ...sourceRow, sourceChecksum: checksumJson(sourceRow.sourcePayload) }, transformed })
  assert.ok(second.errors.includes('DUPLICATE_SOURCE_RECORD_ID'))
})

test('duplicate target unique keys and impossible calendar dates are rejected', async () => {
  const validator = new HistoricalImportValidator()
  const makeUser = (id) => ({
    sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'users', sourceRecordId: id, entityType: 'app_user',
    sourcePayload: { id, email: 'same@example.test', normalized_email: 'same@example.test', password_hash: 'verifier', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  })
  await validator.validate({ sourceRow: makeUser(userId), transformed: { payload: {} } })
  const duplicateEmail = await validator.validate({ sourceRow: makeUser(sessionId), transformed: { payload: {} } })
  assert.ok(duplicateEmail.errors.includes('DUPLICATE_TARGET_UNIQUE_KEY:normalized_email'))
  const invalidDate = await validator.validate({
    sourceRow: { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'sessions', sourceRecordId: 'bad-date', entityType: 'consultation_session', sourcePayload: { id: sessionId, consultation_request_id: userId, assigned_consultant_id: userId, starts_at: '2025-02-30T10:00:00Z', ends_at: '2025-03-01T10:00:00Z', time_zone: 'UTC', status: 'unknown', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z', assigned_at: null } },
    transformed: { payload: { operational_state: 'historical' } },
  })
  assert.ok(invalidDate.errors.includes('INVALID_TIMESTAMP:starts_at'))
  assert.ok(invalidDate.errors.includes('UNKNOWN_ENUM:status:unknown'))
})

test('changed cross-run checksums are detected without accepting a silent replay', async () => {
  const sourceRow = { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'users', sourceRecordId: userId, entityType: 'app_user', sourcePayload: { id: userId, email: 'u@example.test', normalized_email: 'u@example.test', password_hash: 'verifier', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' } }
  const identity = `${sourceRow.sourceDatabaseIdentity}:${sourceRow.sourceTable}:${sourceRow.sourceRecordId}`
  const changedValidator = new HistoricalImportValidator({ ledgerEntries: new Map([[identity, { sourceChecksum: '0'.repeat(64), status: 'verified' }]]) })
  const changed = await changedValidator.validate({ sourceRow, transformed: await transformer.transform(sourceRow) })
  assert.ok(changed.errors.includes('CROSS_RUN_SOURCE_CHECKSUM_CHANGED'))
  const matchingValidator = new HistoricalImportValidator({ ledgerEntries: new Map([[identity, { sourceChecksum: checksumJson(sourceRow.sourcePayload), status: 'verified' }]]) })
  const matching = await matchingValidator.validate({ sourceRow, transformed: await transformer.transform(sourceRow) })
  assert.ok(matching.errors.includes('CROSS_RUN_ALREADY_VERIFIED'))
})

test('practice answers without a target model are explicitly unsupported', async () => {
  const result = await transformer.transform({ entityType: 'practice_answer', sourcePayload: { id: 'answer-1', attempt_id: 'attempt-1', question_id: 'sat-q-17' } })
  assert.equal(result.unsupported, true)
  assert.equal(result.quarantineReason, 'PRACTICE_ANSWER_TARGET_NOT_SUPPORTED')
})

test('timestamp transformation preserves microseconds and original offset', async () => {
  const input = '2025-01-01T03:00:00.123456+03:00'
  const result = await transformer.transform({ entityType: 'consultation_session_event', sourcePayload: { occurred_at: input } })
  assert.equal(result.payload.occurred_at, input)
  const validator = new HistoricalImportValidator()
  const invalidPrecision = await validator.validate({ sourceRow: {
    sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'events', sourceRecordId: 'e-1',
    entityType: 'consultation_session_event', sourcePayload: { id: sessionId, session_id: sessionId, event_type: 'status_changed', new_status: 'completed', occurred_at: '2025-01-01T03:00:00.1234567+03:00' },
  }, transformed: result })
  assert.ok(invalidPrecision.errors.includes('INVALID_TIMESTAMP:occurred_at'))
})

test('schedule validation rejects mixed zones and compares local times numerically', async () => {
  const validator = new HistoricalImportValidator()
  const validateSchedule = async (schedule) => validator.validate({
    sourceRow: { sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'schedule', sourceRecordId: 'p-1', entityType: 'consultant_schedule_period', sourcePayload: {
      id: sessionId, consultant_id: userId, week_start: '2025-01-06', time_zone: 'UTC', schedule, revision: 1,
      created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
    } }, transformed: { payload: {} },
  })
  const mixed = await validateSchedule([
    { iso_weekday: 1, starts_local: '09:00', ends_local: '10:00', time_zone: 'UTC' },
    { iso_weekday: 2, starts_local: '09:00', ends_local: '10:00', time_zone: 'Africa/Addis_Ababa' },
  ])
  assert.ok(mixed.errors.includes('INVALID_SCHEDULE:schedule'))
  const reverseLexical = await validateSchedule([
    { iso_weekday: 1, starts_local: '09:00:00', ends_local: '09:00', time_zone: 'UTC' },
  ])
  assert.ok(reverseLexical.errors.includes('INVALID_SCHEDULE:schedule'))
})

test('conflict preference rejects more than 32 availability windows', async () => {
  const validator = new HistoricalImportValidator()
  const availability = Array.from({ length: 33 }, (_, index) => ({
    starts_at: `2025-01-${String(index + 1).padStart(2, '0')}T10:00:00Z`,
    ends_at: `2025-01-${String(index + 1).padStart(2, '0')}T11:00:00Z`,
  }))
  const result = await validator.validate({ sourceRow: {
    sourceDatabaseIdentity: 'source-db-identity', sourceTable: 'preferences', sourceRecordId: 'p-1',
    entityType: 'consultation_schedule_conflict_preference', sourcePayload: { conflict_id: sessionId, willing: true, availability },
  }, transformed: { payload: {} } })
  assert.ok(result.errors.includes('INVALID_AVAILABILITY:availability'))
})
