import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import ConsultantRecruitmentService from '../src/modules/consultant-recruitment/recruitment.service.js'
import ConsultantRecruitmentRepository from '../src/modules/consultant-recruitment/recruitment.repository.js'
import {
  reviewApplicationSchema,
  submitApplicationSchema,
} from '../src/modules/consultant-recruitment/recruitment.validation.js'
import {
  authenticatedHeaders,
  config,
  withServer,
} from '../test-support/phase4.helpers.js'

const validApplication = {
  full_name: 'Applicant Name',
  email: '  Applicant@Example.test ',
  phone_number: '+251 911 234 567',
  grade: '12',
  personal_essay: 'I enjoy helping students learn.',
  age: 18,
  subject_ids: ['sat-math'],
  preferred_schedule: [{
    iso_weekday: 1,
    starts_local: '09:00',
    ends_local: '12:00',
    time_zone: 'Africa/Addis_Ababa',
  }],
}

function acceptanceRepository({
  email = 'applicant@example.test',
  expired = false,
  consumedCount = 1,
  status = 'sent',
} = {}) {
  const now = new Date('2026-01-01T00:00:00Z')
  const calls = []
  const invitation = {
    id: 'invitation-id',
    application_id: 'application-id',
    normalized_email: 'applicant@example.test',
    status,
    expires_at: new Date(now.getTime() + (expired ? -1 : 60_000)),
    application: {
      id: 'application-id',
      status: 'approved',
      full_name: 'Applicant Name',
      email: 'Applicant@Example.test',
      phone_number: '+251 911 234 567',
      age: 18,
    },
  }
  const repository = new ConsultantRecruitmentRepository({
    async $transaction(callback) {
      return callback({
        async $queryRaw(strings) {
          const sql = strings.join('')
          if (sql.includes('SELECT now()')) return [{ now }]
          calls.push('lock-invitation')
          return [{ id: invitation.id }]
        },
        consultantInvitations: {
          async findUnique() {
            return invitation
          },
          async updateMany({ data }) {
            calls.push(['consume-invitation', data])
            return { count: consumedCount }
          },
        },
        appUsers: {
          async findUnique() {
            return {
              id: 'student-id',
              normalized_email: email,
              disabled_at: null,
              roles: [{ role: 'student' }],
            }
          },
        },
        userRoles: {
          async updateMany() {
            calls.push('change-role')
            return { count: 1 }
          },
        },
        consultantProfiles: {
          async create({ data }) {
            calls.push(['create-profile', data])
          },
        },
      })
    },
  })
  return { repository, calls, invitation }
}

test('application validation enforces age, unique active-subject references shape, and schedule integrity', () => {
  assert.equal(submitApplicationSchema.safeParse(validApplication).success, true)
  assert.equal(submitApplicationSchema.safeParse({ ...validApplication, age: 17 }).success, false)
  assert.equal(submitApplicationSchema.safeParse({
    ...validApplication,
    subject_ids: ['sat-math', 'sat-math'],
  }).success, false)
  assert.equal(submitApplicationSchema.safeParse({
    ...validApplication,
    preferred_schedule: [
      validApplication.preferred_schedule[0],
      { ...validApplication.preferred_schedule[0], starts_local: '11:00', ends_local: '13:00' },
    ],
  }).success, false)
  assert.equal(submitApplicationSchema.safeParse({
    ...validApplication,
    preferred_schedule: [{
      ...validApplication.preferred_schedule[0],
      time_zone: 'not/a-real-zone',
    }],
  }).success, false)
})

test('application review accepts only source-supported decisions and bounded fields', () => {
  assert.equal(reviewApplicationSchema.safeParse({ decision: 'approved' }).success, true)
  assert.equal(reviewApplicationSchema.safeParse({ decision: 'pending' }).success, false)
  assert.equal(reviewApplicationSchema.safeParse({
    decision: 'rejected',
    public_rejection_reason: 'x'.repeat(2001),
  }).success, false)
})

test('submission normalizes email, associates only the authenticated user, and returns a receipt', async () => {
  let submitted
  const service = new ConsultantRecruitmentService({
    repository: {
      async submitApplication(userId, data) {
        submitted = { userId, data }
        return { application: { id: 'application-id', status: 'pending', submitted_at: new Date(0) } }
      },
    },
    config: { sessionSecret: 'a'.repeat(32) },
  })

  const receipt = await service.submitApplication('student-id', validApplication)
  assert.equal(submitted.userId, 'student-id')
  assert.equal(submitted.data.email, 'Applicant@Example.test')
  assert.equal(submitted.data.normalized_email, 'applicant@example.test')
  assert.deepEqual(receipt, {
    id: 'application-id',
    status: 'pending',
    submitted_at: new Date(0),
  })
})

test('application rate-limit fingerprint is keyed and never contains the raw network address', async () => {
  let fingerprint
  const service = new ConsultantRecruitmentService({
    repository: {
      async consumeApplicationRateLimit(value) {
        fingerprint = value
        return { allowed: true, retryAfterSeconds: 86400 }
      },
    },
    config: { sessionSecret: 'a'.repeat(32) },
  })

  await service.consumeSubmissionRateLimit('192.0.2.10')
  assert.equal(fingerprint, createHmac('sha256', 'a'.repeat(32)).update('192.0.2.10').digest('hex'))
  assert.equal(fingerprint.includes('192.0.2.10'), false)
})

test('persistent rate limiting uses one parameterized atomic upsert with the source thresholds', async () => {
  const statements = []
  const now = new Date('2026-01-01T00:00:00Z')
  const repository = new ConsultantRecruitmentRepository({
    async $transaction(callback) {
      return callback({
        async $executeRaw(strings, ...values) {
          statements.push({ sql: strings.join('?'), values })
          return 0
        },
        async $queryRaw(strings, ...values) {
          const sql = strings.join('?')
          statements.push({ sql, values })
          return [{ window_started_at: now, request_count: 1, database_now: now }]
        },
      })
    },
  })

  const result = await repository.consumeApplicationRateLimit('a'.repeat(64))
  const upsert = statements.find(({ sql }) => sql.includes('INSERT INTO public.consultant_application_rate_limits'))
  assert.equal(result.allowed, true)
  assert.match(upsert.sql, /ON CONFLICT \(fingerprint\) DO UPDATE/)
  assert.match(upsert.sql, /request_count < 5/)
  assert.match(upsert.sql, /interval '24 hours'/)
  assert.match(statements[0].sql, /interval '30 days'/)
  assert.ok(upsert.values.includes('a'.repeat(64)))
})

test('application submission holds a normalized-email advisory lock within its transaction', async () => {
  let lock
  let created
  let transactionCount = 0
  const repository = new ConsultantRecruitmentRepository({
    async $transaction(callback) {
      transactionCount += 1
      return callback({
        async $queryRaw(strings, ...values) {
          lock = { sql: strings.join('?'), values }
          return []
        },
        consultantApplications: {
          async findFirst() {
            assert.ok(lock)
            return null
          },
          async create({ data }) {
            created = data
            return { id: 'application-id', status: 'pending', submitted_at: new Date(0) }
          },
        },
        consultationSubjects: {
          async findMany() {
            return [{ id: 'sat-math' }]
          },
        },
      })
    },
  })

  await repository.submitApplication('student-id', {
    ...validApplication,
    email: 'Applicant@Example.test',
    normalized_email: 'applicant@example.test',
    subject_ids: ['sat-math'],
  })
  assert.equal(transactionCount, 1)
  assert.match(lock.sql, /pg_catalog\.pg_advisory_xact_lock\(pg_catalog\.hashtextextended\(\?, 0\)\)/)
  assert.deepEqual(lock.values, ['applicant@example.test'])
  assert.equal(created.applicant_user_id, 'student-id')
  assert.deepEqual(created.subjects.create, [{ subject_id: 'sat-math' }])
})

test('invitation preparation exposes a one-time token while persistence receives only its digest', async () => {
  const token = 'a'.repeat(43)
  let persistedHash
  const service = new ConsultantRecruitmentService({
    repository: {
      async prepareInvitation(_applicationId, _adminId, hash) {
        persistedHash = hash
        return { invitation: { id: 'invitation-id', status: 'preparing' } }
      },
    },
    config: { sessionSecret: 'a'.repeat(32) },
    randomToken: () => token,
  })

  const result = await service.prepareInvitation('admin-id', 'application-id')
  assert.equal(result.token, token)
  assert.equal(persistedHash, createHash('sha256').update(token).digest('hex'))
  assert.notEqual(persistedHash, token)
})

test('invitation acceptance binds to the account email and provisions the role/profile in one transaction', async () => {
  const { repository, calls } = acceptanceRepository()
  const result = await repository.acceptInvitation(
    'student-id',
    createHash('sha256').update('a'.repeat(43)).digest('hex'),
  )

  assert.deepEqual(result, { accepted: true })
  assert.deepEqual(calls.map((call) => Array.isArray(call) ? call[0] : call), [
    'lock-invitation',
    'change-role',
    'create-profile',
    'consume-invitation',
  ])
  assert.equal(calls.find((call) => Array.isArray(call) && call[0] === 'create-profile')[1].user_id, 'student-id')
})

test('expired invitations are persisted as expired before the service returns an error', async () => {
  const { repository, calls } = acceptanceRepository({ expired: true })
  const result = await repository.acceptInvitation('student-id', 'token-hash')
  assert.deepEqual(result, { expired: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[0], 'lock-invitation')
  assert.deepEqual(calls[1], ['consume-invitation', { status: 'expired' }])
})

test('invitation acceptance rejects email mismatch and rolls back if invitation consumption loses a race', async () => {
  const mismatch = acceptanceRepository({ email: 'other@example.test' })
  assert.deepEqual(await mismatch.repository.acceptInvitation('student-id', 'token-hash'), {
    emailMismatch: true,
  })
  assert.deepEqual(mismatch.calls, ['lock-invitation'])

  const lostRace = acceptanceRepository({ consumedCount: 0 })
  await assert.rejects(
    lostRace.repository.acceptInvitation('student-id', 'token-hash'),
    { status: 409 },
  )
  assert.deepEqual(lostRace.calls.map((call) => Array.isArray(call) ? call[0] : call), [
    'lock-invitation',
    'change-role',
    'create-profile',
    'consume-invitation',
  ])
})

test('accepted invitation tokens cannot be reused', async () => {
  const { repository, calls } = acceptanceRepository({ status: 'accepted' })
  assert.deepEqual(await repository.acceptInvitation('student-id', 'token-hash'), { invalid: true })
  assert.deepEqual(calls, ['lock-invitation'])
})

test('public application submission derives optional applicant identity from the session cookie', async () => {
  let submittedUserId
  const service = new ConsultantRecruitmentService({
    repository: {
      async consumeApplicationRateLimit() {
        return { allowed: true, retryAfterSeconds: 86400 }
      },
      async submitApplication(userId) {
        submittedUserId = userId
        return { application: { id: 'application-id', status: 'pending', submitted_at: new Date(0) } }
      },
    },
    config: { sessionSecret: 'a'.repeat(32) },
  })
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        return token === 'student-session'
          ? { user: { id: 'student-id', email: 'student@example.test', roles: ['student'] } }
          : null
      },
    },
    config,
    services: { consultantRecruitment: service },
  })

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/consultant-recruitment/applications`, {
      method: 'POST',
      headers: {
        ...authenticatedHeaders('student', true),
        Cookie: 'upath_session=student-session',
      },
      body: JSON.stringify({ ...validApplication, applicant_user_id: 'attacker-chosen-id' }),
    })
    assert.equal(response.status, 400)
    assert.equal(submittedUserId, undefined)

    const anonymous = await fetch(`${baseUrl}/api/consultant-recruitment/applications`, {
      method: 'POST',
      headers: {
        ...authenticatedHeaders('student', true),
        Cookie: 'upath_session=expired-session',
      },
      body: JSON.stringify(validApplication),
    })
    assert.equal(anonymous.status, 201)
    assert.equal(submittedUserId, null)

    const accepted = await fetch(`${baseUrl}/api/consultant-recruitment/applications`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify(validApplication),
    })
    assert.equal(accepted.status, 201)
    assert.equal(submittedUserId, 'student-id')
  })
})

test('invitation acceptance requires an authenticated user and administrator routes are protected', async () => {
  const service = {
    async consumeSubmissionRateLimit() {
      return { allowed: true, retryAfterSeconds: 86400 }
    },
    async listAdminApplications() {
      return { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } }
    },
  }
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'admin-session' ? 'admin' : token === 'student-session' ? 'student' : null
        return role ? { user: { id: `${role}-id`, email: `${role}@example.test`, roles: [role] } } : null
      },
    },
    config,
    services: { consultantRecruitment: service },
  })

  await withServer(app, async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/api/consultant-recruitment/admin/applications`)
    assert.equal(unauthorized.status, 401)

    const forbidden = await fetch(`${baseUrl}/api/consultant-recruitment/admin/applications`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(forbidden.status, 403)

    const admin = await fetch(`${baseUrl}/api/consultant-recruitment/admin/applications`, {
      headers: authenticatedHeaders('admin'),
    })
    assert.equal(admin.status, 200)
  })
})
