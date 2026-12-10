import assert from 'node:assert/strict'
import test from 'node:test'
import HistoricalImportTransformer from '../src/modules/historical-import/historical-import-transformer.js'
import HistoricalImportValidator from '../src/modules/historical-import/historical-import-validator.js'

const transformer = new HistoricalImportTransformer()

test('valid app user and student profile transform deterministically', async () => {
  const appUser = await transformer.transform({
    entityType: 'app_user',
    sourcePayload: {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'Student@Example.test',
      normalized_email: 'student@example.test',
      password_hash: 'argon2id-hash',
      created_at: '2025-01-01T00:00:00Z',
    },
  })
  assert.equal(appUser.targetEntityType, 'app_users')
  assert.equal(appUser.payload.normalized_email, 'student@example.test')

  const profile = await transformer.transform({
    entityType: 'student_profile',
    sourcePayload: {
      user_id: '00000000-0000-4000-8000-000000000001',
      display_name: 'Student',
    },
  })
  assert.equal(profile.payload.id, '00000000-0000-4000-8000-000000000001')
})

test('consultation session is always transformed to a non-operational state', async () => {
  const result = await transformer.transform({
    entityType: 'consultation_session',
    sourcePayload: {
      id: '00000000-0000-4000-8000-000000000002',
      consultation_request_id: '00000000-0000-4000-8000-000000000003',
      assigned_consultant_id: '00000000-0000-4000-8000-000000000004',
      starts_at: '2025-01-10T10:00:00Z',
      ends_at: '2025-01-10T11:00:00Z',
      time_zone: 'UTC',
      status: 'completed',
    },
  })
  assert.equal(result.payload.operational_state, 'historical')
  assert.equal(result.proposedOperationalState, 'historical')
})

test('missing required fields are deterministic validation errors', async () => {
  const validator = new HistoricalImportValidator()
  const result = await transformer.transform({
    entityType: 'app_user',
    sourcePayload: { id: '00000000-0000-4000-8000-000000000001' },
  })
  const validation = await validator.validate({
    sourceRow: {
      runId: 'run-1',
      sourceTable: 'users',
      sourceRecordId: '1',
      entityType: 'app_user',
      sourcePayload: { id: '00000000-0000-4000-8000-000000000001' },
      sourceChecksum: 'a'.repeat(64),
    },
    transformed: result,
  })
  assert.equal(validation.valid, false)
  assert.ok(validation.errors.includes('MISSING_REQUIRED_FIELD:email'))
  assert.ok(validation.errors.includes('MISSING_REQUIRED_FIELD:password_hash'))
})

test('unknown enums are quarantined', async () => {
  const validator = new HistoricalImportValidator()
  const transformed = await transformer.transform({
    entityType: 'consultant_application',
    sourcePayload: {
      id: '00000000-0000-4000-8000-000000000005',
      full_name: 'Consultant',
      email: 'consultant@example.test',
      normalized_email: 'consultant@example.test',
      phone_number: '123456',
      grade: '12',
      personal_essay: 'Essay',
      status: 'legacy_unknown',
    },
  })
  const validation = await validator.validate({
    sourceRow: {
      runId: 'run-1',
      sourceTable: 'consultant_applications',
      sourceRecordId: 'legacy-1',
      entityType: 'consultant_application',
      sourcePayload: transformed.payload,
      sourceChecksum: 'b'.repeat(64),
    },
    transformed,
  })
  assert.equal(validation.valid, false)
  assert.ok(validation.reasonCodes.some((reason) => reason.startsWith('UNKNOWN_ENUM')))
})

test('invalid foreign keys and session ranges are quarantined', async () => {
  const validator = new HistoricalImportValidator()
  const session = await transformer.transform({
    entityType: 'consultation_session',
    sourcePayload: {
      id: 'not-a-uuid',
      consultation_request_id: 'not-a-uuid',
      assigned_consultant_id: 'not-a-uuid',
      starts_at: '2025-02-02T12:00:00Z',
      ends_at: '2025-02-02T11:00:00Z',
      time_zone: 'UTC',
      status: 'scheduled',
    },
  })
  const validation = await validator.validate({
    sourceRow: {
      runId: 'run-1',
      sourceTable: 'consultation_sessions',
      sourceRecordId: 'legacy-session',
      entityType: 'consultation_session',
      sourcePayload: {
        id: 'not-a-uuid',
        consultation_request_id: 'not-a-uuid',
        assigned_consultant_id: 'not-a-uuid',
        starts_at: '2025-02-02T12:00:00Z',
        ends_at: '2025-02-02T11:00:00Z',
        time_zone: 'UTC',
        status: 'scheduled',
      },
      sourceChecksum: 'c'.repeat(64),
    },
    transformed: session,
  })
  assert.ok(validation.errors.includes('INVALID_SESSION_RANGE'))
  assert.ok(validation.errors.some((error) => error.startsWith('INVALID_UUID')))
})

test('duplicate source IDs and changed source checksums are detected', async () => {
  const sourceIds = new Map()
  const validator = new HistoricalImportValidator({ sourceIds })
  const sourceRow = {
    runId: 'run-1',
    sourceTable: 'users',
    sourceRecordId: 'same-source',
    sourceRecordVersion: '1',
    entityType: 'profile',
    sourcePayload: { id: '00000000-0000-4000-8000-000000000010' },
  }
  await validator.validate({
    sourceRow: { ...sourceRow, sourceChecksum: 'd'.repeat(64) },
    transformed: { targetEntityType: 'profiles', payload: { id: '00000000-0000-4000-8000-000000000010' } },
  })
  const changed = await validator.validate({
    sourceRow: { ...sourceRow, sourceChecksum: 'e'.repeat(64) },
    transformed: { targetEntityType: 'profiles', payload: { id: '00000000-0000-4000-8000-000000000010' } },
  })
  assert.ok(changed.errors.includes('SOURCE_CHECKSUM_CHANGED'))
})

test('unsupported practice answers are quarantined explicitly', async () => {
  const result = await transformer.transform({
    entityType: 'practice_answer',
    sourcePayload: { attempt_id: 'answer-1', answer: 'B' },
  })
  assert.equal(result.unsupported, true)
  assert.equal(result.quarantineReason, 'PRACTICE_ANSWER_TARGET_NOT_SUPPORTED')
})
