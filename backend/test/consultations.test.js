import assert from 'node:assert/strict'
import test from 'node:test'
import ConsultationsRepository from '../src/modules/consultations/consultations.repository.js'
import ConsultationsService from '../src/modules/consultations/consultations.service.js'
import { createApp } from '../src/app.js'
import {
  authenticatedHeaders,
  config,
  withServer,
} from '../test-support/phase4.helpers.js'
import {
  bookingSchema,
  bookingSettingsSchema,
  consultantDecisionSchema,
  scheduleChangeSchema,
  scheduleConflictPreferenceSchema,
  studentRescheduleSchema,
} from '../src/modules/consultations/consultations.validation.js'

const consultantId = '00000000-0000-4000-8000-000000000001'
const studentId = '00000000-0000-4000-8000-000000000002'
const requestId = '00000000-0000-4000-8000-000000000003'
const sessionId = '00000000-0000-4000-8000-000000000004'
const subjectId = 'sat-math'

function validBooking(overrides = {}) {
  return {
    account_name: 'Student',
    topic: 'SAT preparation',
    grade_level: '11',
    intended_term: 'Fall 2027',
    target_countries: 'United States',
    background: 'I am preparing for college applications and would like guidance.',
    questions: 'How should I plan my preparation and applications?',
    preferred_contact_method: 'Email',
    consultant_id: consultantId,
    subject_ids: [subjectId],
    starts_at: '2027-01-01T10:00:00.000Z',
    duration_minutes: 60,
    time_zone: 'America/New_York',
    ...overrides,
  }
}

test('initial booking validates the source duration allowlist and 15-minute start boundary', () => {
  assert.equal(bookingSchema.safeParse(validBooking()).success, true)
  assert.equal(bookingSchema.safeParse(validBooking({ duration_minutes: 75 })).success, false)
  assert.equal(
    bookingSchema.safeParse(validBooking({ starts_at: '2027-01-01T10:05:00.000Z' })).success,
    false,
  )
})

test('booking settings cannot be reduced below the confirmed notice and break minimums', () => {
  const valid = {
    booking_window_days: 30,
    minimum_notice_minutes: 720,
    break_minutes: 15,
  }
  assert.equal(bookingSettingsSchema.safeParse(valid).success, true)
  assert.equal(bookingSettingsSchema.safeParse({ ...valid, minimum_notice_minutes: 719 }).success, false)
  assert.equal(bookingSettingsSchema.safeParse({ ...valid, break_minutes: 14 }).success, false)
  assert.equal(bookingSettingsSchema.safeParse({ ...valid, minimum_notice_minutes: 1440, break_minutes: 30 }).success, true)
})

test('schedule changes require a Monday start for one calendar week', () => {
  const schedule = [{
    iso_weekday: 1,
    starts_local: '09:00',
    ends_local: '12:00',
    time_zone: 'Africa/Addis_Ababa',
  }]
  assert.equal(scheduleChangeSchema.safeParse({ week_start: '2026-11-09', schedule }).success, true)
  assert.equal(scheduleChangeSchema.safeParse({ week_start: '2026-11-08', schedule }).success, false)
  assert.equal(scheduleChangeSchema.safeParse({ week_start: '2026-02-30', schedule }).success, false)
})

test('schedule-conflict placement requires explicit willingness and non-overlapping availability', () => {
  const willing = {
    willing: true,
    availability: [{
      starts_at: '2027-01-01T10:00:00.000Z',
      ends_at: '2027-01-01T12:00:00.000Z',
    }],
  }
  assert.equal(scheduleConflictPreferenceSchema.safeParse(willing).success, true)
  assert.equal(
    scheduleConflictPreferenceSchema.safeParse({ willing: true, availability: [] }).success,
    false,
  )
  assert.equal(
    scheduleConflictPreferenceSchema.safeParse({
      willing: true,
      availability: [
        { starts_at: '2027-01-01T10:00:00.000Z', ends_at: '2027-01-01T11:00:00.000Z' },
        { starts_at: '2027-01-01T10:30:00.000Z', ends_at: '2027-01-01T11:30:00.000Z' },
      ],
    }).success,
    false,
  )
})

test('reschedule proposals accept explicit whole-minute durations without the initial-booking allowlist', () => {
  const proposal = consultantDecisionSchema.safeParse({
    decision: 'propose',
    starts_at: '2027-01-01T10:07:00.000Z',
    ends_at: '2027-01-01T11:22:00.000Z',
    time_zone: 'America/New_York',
  })
  assert.equal(proposal.success, true)

  const replacement = studentRescheduleSchema.safeParse({
    accept: false,
    starts_at: '2027-01-01T10:07:00.000Z',
    ends_at: '2027-01-01T11:22:00.000Z',
    time_zone: 'America/New_York',
  })
  assert.equal(replacement.success, true)
})

test('booking locks the consultant before writing the request and session in one transaction', async () => {
  const queryOrder = []
  const sessionRow = {
    id: sessionId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    starts_at: new Date('2027-01-01T10:00:00.000Z'),
    ends_at: new Date('2027-01-01T11:00:00.000Z'),
    duration_minutes: 60,
    time_zone: 'America/New_York',
    status: 'awaiting_consultant',
  }
  const transaction = {
    async $queryRaw(strings) {
      const sql = strings.join('?')
      queryOrder.push(sql)
      if (sql.includes('AS valid')) return [{ valid: true }]
      if (sql.includes('s.duration_minutes')) return [sessionRow]
      return []
    },
    async $executeRaw(strings) {
      queryOrder.push(strings.join('?'))
      return 1
    },
    appUsers: {
      async findUnique() {
        return { email: 'student@example.com', disabled_at: null, email_verified_at: null }
      },
    },
    consultationRequests: {
      async create() { return { id: requestId } },
      async findUnique() {
        return { id: requestId, user_id: studentId, subjects: [] }
      },
    },
    consultationSessions: {
      async create() { return { id: sessionId } },
    },
    consultationSessionEvents: {
      async create() { return {} },
    },
    inAppNotifications: {
      async createMany() { return { count: 1 } },
    },
    consultantProfiles: {
      async findUnique() { return null },
    },
  }
  const prisma = {
    async $transaction(callback) {
      return callback(transaction)
    },
  }

  const result = await new ConsultationsRepository(prisma).createBooking(
    studentId,
    bookingSchema.parse(validBooking()),
  )

  assert.equal(result.session.id, sessionId)
  const lockIndex = queryOrder.findIndex((query) => query.includes('pg_advisory_xact_lock'))
  const zoneIndex = queryOrder.findIndex((query) => query.includes('pg_timezone_names'))
  const validationIndex = queryOrder.findIndex((query) => query.includes('settings.minimum_notice'))
  const workflowIndex = queryOrder.findIndex((query) => query.includes('WITH state AS'))
  assert.ok(lockIndex >= 0)
  assert.ok(zoneIndex > lockIndex)
  assert.ok(validationIndex > zoneIndex)
  assert.ok(workflowIndex > validationIndex)
})

test('accepting a schedule-conflict replacement retires its active ancestor atomically', async () => {
  const calls = []
  const activeSession = {
    id: sessionId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    rescheduled_from: '00000000-0000-4000-8000-000000000005',
    starts_at: new Date('2027-01-01T10:00:00.000Z'),
    ends_at: new Date('2027-01-01T11:00:00.000Z'),
    duration_minutes: 60,
    time_zone: 'America/New_York',
    status: 'awaiting_student',
  }
  const sourceSession = {
    ...activeSession,
    id: '00000000-0000-4000-8000-000000000006',
    starts_at: new Date('2027-01-02T10:00:00.000Z'),
    ends_at: new Date('2027-01-02T11:00:00.000Z'),
    status: 'scheduled',
  }
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('')
      if (sql.includes('pg_advisory_xact_lock')) {
        calls.push('lock')
        return []
      }
      if (sql.includes('WITH RECURSIVE lineage')) return [{ session_id: sourceSession.id }]
      if (sql.includes('AS valid')) return [{ valid: true }]
      if (sql.includes('s.duration_minutes')) {
        return [values[0] === sourceSession.id ? sourceSession : activeSession]
      }
      return []
    },
    async $executeRaw() {
      calls.push('refresh-request')
      return 1
    },
    consultationSessions: {
      async findUnique({ select }) {
        if (Object.keys(select).length === 1 && select.assigned_consultant_id) {
          return { assigned_consultant_id: consultantId }
        }
        return {
          id: sessionId,
          consultation_request_id: requestId,
          assigned_consultant_id: consultantId,
          starts_at: activeSession.starts_at,
          ends_at: activeSession.ends_at,
          time_zone: activeSession.time_zone,
          status: 'awaiting_student',
          rescheduled_from: activeSession.rescheduled_from,
        }
      },
      async updateMany({ where, data }) {
        calls.push(`session:${where.id}:${data.status}`)
        const row = where.id === sourceSession.id ? sourceSession : activeSession
        row.status = data.status
        return { count: 1 }
      },
    },
    consultationRequests: {
      async findFirst() { return { id: requestId } },
      async findUnique() { return { id: requestId, user_id: studentId, subjects: [] } },
    },
    consultationRequestSubjects: {
      async findMany() { return [{ subject_id: subjectId }] },
    },
    consultationScheduleConflicts: {
      async updateMany({ where, data }) {
        calls.push(`conflict:${where.session_id}:${data.status}`)
        return { count: 1 }
      },
    },
    consultationSessionEvents: {
      async create({ data }) { calls.push(`event:${data.event_type}:${data.new_status}`) },
    },
    inAppNotifications: {
      async createMany() { return { count: 1 } },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.respondToReschedule(studentId, sessionId, { accept: true })

  assert.equal(result.session.status, 'scheduled')
  assert.ok(calls.includes(`session:${sourceSession.id}:rescheduled`))
  assert.ok(calls.includes(`conflict:${sourceSession.id}:resolved`))
  assert.ok(calls.includes(`session:${sessionId}:scheduled`))
  assert.ok(calls.indexOf('lock') < calls.indexOf(`session:${sourceSession.id}:rescheduled`))
})

test('schedule-conflict offer cannot be created without explicit student opt-in', async () => {
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000)
  let created = false
  const conflict = {
    id: '00000000-0000-4000-8000-000000000007',
    session_id: sessionId,
    consultant_id: consultantId,
    status: 'needs_replacement',
  }
  const transaction = {
    async $queryRaw(strings) {
      const sql = strings.join('')
      if (sql.includes('SELECT now() AS now')) return [{ now: new Date() }]
      if (sql.includes('WITH RECURSIVE chain')) return []
      return []
    },
    consultationScheduleConflicts: {
      async findUnique() { return conflict },
    },
    consultationSessions: {
      async findUnique() {
        return {
          id: sessionId,
          consultation_request_id: requestId,
          status: 'scheduled',
          starts_at: future,
          created_at: new Date(),
        }
      },
      async create() {
        created = true
        return { id: '00000000-0000-4000-8000-000000000008' }
      },
    },
    consultationScheduleConflictPreferences: {
      async findUnique() { return { willing: false, availability: [] } },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.resolveScheduleConflict(consultantId, conflict.id, {
    starts_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
    ends_at: new Date(Date.now() + 49 * 60 * 60 * 1000),
    time_zone: 'UTC',
  })

  assert.deepEqual(result, { notWilling: true })
  assert.equal(created, false)
})

test('schedule-conflict offer respects FIFO among students available for the same slot', async () => {
  const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000)
  const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000)
  const sourceCreatedAt = new Date(Date.now() - 60 * 60 * 1000)
  let created = false
  const conflict = {
    id: '00000000-0000-4000-8000-000000000007',
    session_id: sessionId,
    consultant_id: consultantId,
    status: 'needs_replacement',
  }
  const preference = {
    willing: true,
    availability: [{
      starts_at: new Date(startsAt.getTime() - 15 * 60 * 1000).toISOString(),
      ends_at: new Date(endsAt.getTime() + 15 * 60 * 1000).toISOString(),
    }],
  }
  const transaction = {
    async $queryRaw(strings) {
      const sql = strings.join('')
      if (sql.includes('SELECT now() AS now')) return [{ now: new Date() }]
      if (sql.includes('WITH RECURSIVE chain')) return []
      return []
    },
    consultationScheduleConflicts: {
      async findUnique() { return conflict },
      async findMany() {
        return [{
          id: '00000000-0000-4000-8000-000000000006',
          session: { created_at: new Date(sourceCreatedAt.getTime() - 1000) },
          placement_preference: preference,
        }]
      },
    },
    consultationSessions: {
      async findUnique() {
        return {
          id: sessionId,
          consultation_request_id: requestId,
          status: 'scheduled',
          starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
          created_at: sourceCreatedAt,
        }
      },
      async create() {
        created = true
        return { id: '00000000-0000-4000-8000-000000000008' }
      },
    },
    consultationScheduleConflictPreferences: {
      async findUnique() { return preference },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.resolveScheduleConflict(consultantId, conflict.id, {
    starts_at: startsAt,
    ends_at: endsAt,
    time_zone: 'UTC',
  })

  assert.deepEqual(result, { priorityConflict: true })
  assert.equal(created, false)
})

test('expired replacement offers decline without changing the original booking', async () => {
  const calls = []
  let updatedWhere
  const offerId = '00000000-0000-4000-8000-000000000009'
  const offer = {
    id: offerId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    starts_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
    ends_at: new Date(Date.now() + 49 * 60 * 60 * 1000),
    time_zone: 'UTC',
    status: 'awaiting_student',
    reschedule_offer_expires_at: new Date(Date.now() - 1000),
  }
  const transaction = {
    async $queryRaw(strings) {
      const sql = strings.join('')
      if (sql.includes('SELECT consultation_request_id')) {
        return [{ consultation_request_id: requestId }]
      }
      return []
    },
    async $executeRaw() { calls.push('refresh-workflow') },
    consultationSessions: {
      async findUnique({ select }) {
        if (Object.keys(select).length === 1) return { assigned_consultant_id: consultantId }
        return offer
      },
      async updateMany({ where, data }) {
        updatedWhere = where
        calls.push(`offer:${data.status}`)
        return { count: 1 }
      },
    },
    consultationRequests: {
      async findFirst() { return { id: requestId } },
    },
    consultationSessionEvents: {
      async create({ data }) { calls.push(`event:${data.new_status}`) },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.respondToReschedule(studentId, offerId, { accept: true })

  assert.deepEqual(result, { expired: true })
  assert.ok(calls.includes('offer:declined'))
  assert.ok(calls.includes('refresh-workflow'))
  assert.equal(updatedWhere.id, offerId)
  assert.equal(updatedWhere.status, 'awaiting_student')
})

test('consultation service enforces student identity for booking', async () => {
  const service = new ConsultationsService({
    async createBooking() {
      throw new Error('Booking must not be delegated for a consultant.')
    },
  })
  await assert.rejects(
    service.createBooking({ id: consultantId, roles: ['consultant'] }, {}),
    { status: 403 },
  )
})

test('notification read updates are scoped to the recipient and unread record', async () => {
  let where
  const repository = new ConsultationsRepository({
    inAppNotifications: {
      updateMany(args) {
        where = args.where
        return Promise.resolve({ count: 1 })
      },
    },
  })
  await repository.markNotificationRead(studentId, sessionId)
  assert.deepEqual(where, { id: sessionId, recipient_user_id: studentId, read_at: null })
})

test('consultation routes expose the subject catalog and protect private and student-only operations', async () => {
  const service = {
    async listSubjects() {
      return [{ id: subjectId, name: 'SAT Math' }]
    },
    async listAvailability() {
      return []
    },
    async listStudentScheduleConflicts() {
      return []
    },
    async setScheduleConflictPreference(_user, id, preference) {
      return { conflict_id: id, ...preference }
    },
  }
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'student-session' ? 'student' : token === 'consultant-session' ? 'consultant' : null
        return role ? { user: { id: `${role}-id`, roles: [role] } } : null
      },
    },
    config,
    services: { consultations: service },
  })

  await withServer(app, async (baseUrl) => {
    const unauthenticatedSubjects = await fetch(`${baseUrl}/api/consultations/subjects`)
    assert.equal(unauthenticatedSubjects.status, 401)

    const subjects = await fetch(`${baseUrl}/api/consultations/subjects`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(subjects.status, 200)
    assert.deepEqual((await subjects.json()).subjects, [{ id: subjectId, name: 'SAT Math' }])

    const privateNotifications = await fetch(`${baseUrl}/api/consultations/notifications`)
    assert.equal(privateNotifications.status, 401)

    const consultantAvailability = await fetch(
      `${baseUrl}/api/consultations/availability?subject_ids=${subjectId}&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z`,
      { headers: authenticatedHeaders('consultant') },
    )
    assert.equal(consultantAvailability.status, 403)

    const studentAvailability = await fetch(
      `${baseUrl}/api/consultations/availability?subject_ids=${subjectId}&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z`,
      { headers: authenticatedHeaders('student') },
    )
    assert.equal(studentAvailability.status, 200)

    const consultantConflictList = await fetch(`${baseUrl}/api/consultations/schedule-conflicts/mine`, {
      headers: authenticatedHeaders('consultant'),
    })
    assert.equal(consultantConflictList.status, 403)
    const studentConflictList = await fetch(`${baseUrl}/api/consultations/schedule-conflicts/mine`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(studentConflictList.status, 200)

    const preferenceBody = {
      willing: true,
      availability: [{
        starts_at: '2027-01-01T10:00:00.000Z',
        ends_at: '2027-01-01T12:00:00.000Z',
      }],
    }
    const consultantPreference = await fetch(
      `${baseUrl}/api/consultations/schedule-conflicts/${sessionId}/preferences`,
      {
        method: 'PUT',
        headers: authenticatedHeaders('consultant', true),
        body: JSON.stringify(preferenceBody),
      },
    )
    assert.equal(consultantPreference.status, 403)
    const studentPreference = await fetch(
      `${baseUrl}/api/consultations/schedule-conflicts/${sessionId}/preferences`,
      {
        method: 'PUT',
        headers: authenticatedHeaders('student', true),
        body: JSON.stringify(preferenceBody),
      },
    )
    assert.equal(studentPreference.status, 200)
  })
})

test('admin monitoring endpoints are admin-only and return request details and separate interaction types', async () => {
  const calls = []
  const consultation = {
    id: requestId,
    workflow_status: 'awaiting_consultant',
    sessions: [{
      id: sessionId,
      assigned_consultant_id: consultantId,
      consultant_responded_at: null,
      status: 'awaiting_consultant',
      events: [{ event_type: 'booking_submitted' }],
      cancellation_requests: [{ status: 'pending' }],
    }],
  }
  const service = {
    async listAdminConsultations(_user, query) {
      calls.push({ operation: 'list', query })
      return { data: [consultation], pagination: { page: query.page, limit: query.limit, total: 1, totalPages: 1 } }
    },
    async getAdminConsultation(_user, id) {
      calls.push({ operation: 'detail', id })
      return consultation
    },
    async getAdminInteractionHistory(_user, id, query) {
      calls.push({ operation: 'history', id, query })
      return {
        data: [
          { type: 'lifecycle_event', event_type: 'booking_submitted' },
          { type: 'message', content: 'Please confirm your availability.' },
        ],
        pagination: { page: query.page, limit: query.limit, total: 2, totalPages: 1 },
      }
    },
  }
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'admin-session' ? 'admin'
          : token === 'consultant-session' ? 'consultant'
            : token === 'student-session' ? 'student'
              : null
        return role ? { user: { id: `${role}-id`, roles: [role] } } : null
      },
    },
    config,
    services: { consultations: service },
  })

  await withServer(app, async (baseUrl) => {
    for (const role of ['student', 'consultant']) {
      for (const path of [
        '/api/consultations/admin/requests',
        `/api/consultations/admin/requests/${requestId}`,
        `/api/consultations/admin/requests/${requestId}/interaction-history`,
      ]) {
        const response = await fetch(`${baseUrl}${path}`, { headers: authenticatedHeaders(role) })
        assert.equal(response.status, 403, `${role} must not access ${path}`)
      }
    }

    const listResponse = await fetch(
      `${baseUrl}/api/consultations/admin/requests?consultant_id=${consultantId}&status=new&workflow_status=awaiting_consultant&session_status=awaiting_consultant&page=2&limit=5&from=2027-01-01T00%3A00%3A00Z&session_through=2027-02-01T00%3A00%3A00Z`,
      { headers: authenticatedHeaders('admin') },
    )
    assert.equal(listResponse.status, 200)
    const listBody = await listResponse.json()
    assert.equal(listBody.requests.data[0].sessions[0].assigned_consultant_id, consultantId)
    assert.deepEqual(listBody.requests.pagination, { page: 2, limit: 5, total: 1, totalPages: 1 })

    const detailResponse = await fetch(
      `${baseUrl}/api/consultations/admin/requests/${requestId}`,
      { headers: authenticatedHeaders('admin') },
    )
    assert.equal(detailResponse.status, 200)
    assert.equal((await detailResponse.json()).request.sessions[0].events[0].event_type, 'booking_submitted')

    const historyResponse = await fetch(
      `${baseUrl}/api/consultations/admin/requests/${requestId}/interaction-history?page=1&limit=10`,
      { headers: authenticatedHeaders('admin') },
    )
    assert.equal(historyResponse.status, 200)
    const history = (await historyResponse.json()).history
    assert.deepEqual(history.data.map(({ type }) => type), ['lifecycle_event', 'message'])

    const impersonationResponse = await fetch(
      `${baseUrl}/api/consultations/sessions/${sessionId}/messages`,
      {
        method: 'POST',
        headers: authenticatedHeaders('admin', true),
        body: JSON.stringify({ content: 'I am sending this as an admin.' }),
      },
    )
    assert.equal(impersonationResponse.status, 403)
  })

  const listCall = calls.find(({ operation }) => operation === 'list')
  assert.equal(listCall.query.consultant_id, consultantId)
  assert.equal(listCall.query.status, 'new')
  assert.equal(listCall.query.workflow_status, 'awaiting_consultant')
  assert.equal(listCall.query.session_status, 'awaiting_consultant')
  assert.equal(listCall.query.page, 2)
  assert.equal(listCall.query.limit, 5)
  assert.ok(listCall.query.from instanceof Date)
  assert.ok(listCall.query.session_through instanceof Date)
  assert.equal(calls.find(({ operation }) => operation === 'detail').id, requestId)
  assert.equal(calls.find(({ operation }) => operation === 'history').id, requestId)
})

test('admin consultation repository filters, paginates, and returns pending workflow state', async () => {
  let listArguments
  let countArguments
  const prisma = {
    $transaction(operations) {
      return Promise.all(operations)
    },
    consultationRequests: {
      findMany(args) {
        listArguments = args
        return Promise.resolve([])
      },
      count(args) {
        countArguments = args
        return Promise.resolve(0)
      },
    },
  }
  const from = new Date('2027-01-01T00:00:00.000Z')
  const through = new Date('2027-02-01T00:00:00.000Z')
  const sessionFrom = new Date('2027-03-01T00:00:00.000Z')
  const query = {
    page: 3,
    limit: 7,
    consultant_id: consultantId,
    status: 'new',
    workflow_status: 'awaiting_consultant',
    session_status: 'awaiting_consultant',
    from,
    through,
    session_from: sessionFrom,
  }
  const result = await new ConsultationsRepository(prisma).listAdminConsultations(query)
  const expectedWhere = {
    status: 'new',
    workflow_status: 'awaiting_consultant',
    created_at: { gte: from, lt: through },
    sessions: {
      some: {
        assigned_consultant_id: consultantId,
        status: 'awaiting_consultant',
        starts_at: { gte: sessionFrom },
      },
    },
  }
  assert.deepEqual(listArguments.where, expectedWhere)
  assert.deepEqual(countArguments.where, expectedWhere)
  assert.equal(listArguments.skip, 14)
  assert.equal(listArguments.take, 7)
  assert.deepEqual(result.pagination, { page: 3, limit: 7, total: 0, totalPages: 0 })
})

test('admin interaction history scopes lifecycle events and messages to the requested consultation', async () => {
  const queriedScopes = []
  const event = {
    id: '00000000-0000-4000-8000-000000000010',
    session_id: sessionId,
    event_type: 'booking_submitted',
    occurred_at: new Date('2027-01-01T10:00:00.000Z'),
  }
  const message = {
    id: '00000000-0000-4000-8000-000000000011',
    session_id: sessionId,
    sender_user_id: studentId,
    content: 'Hello',
    created_at: new Date('2027-01-01T10:01:00.000Z'),
  }
  const prisma = {
    $transaction(operations) {
      return Promise.all(operations)
    },
    consultationRequests: {
      async findUnique({ where }) {
        return where.id === requestId ? { id: requestId } : null
      },
    },
    consultationSessionEvents: {
      findMany({ where }) {
        queriedScopes.push(where)
        return Promise.resolve([event])
      },
      count({ where }) {
        queriedScopes.push(where)
        return Promise.resolve(1)
      },
    },
    consultationMessages: {
      findMany({ where }) {
        queriedScopes.push(where)
        return Promise.resolve([message])
      },
      count({ where }) {
        queriedScopes.push(where)
        return Promise.resolve(1)
      },
    },
  }
  const repository = new ConsultationsRepository(prisma)
  const result = await repository.getAdminInteractionHistory(requestId, { page: 1, limit: 10 })
  assert.deepEqual(queriedScopes, Array(4).fill({ session: { consultation_request_id: requestId } }))
  assert.deepEqual(result.data.map(({ type }) => type), ['lifecycle_event', 'message'])
  assert.deepEqual(result.pagination, { page: 1, limit: 10, total: 2, totalPages: 1 })

  const missing = await repository.getAdminInteractionHistory(consultantId, { page: 1, limit: 10 })
  assert.equal(missing, null)
  assert.equal(queriedScopes.length, 4)
})

test('consultation messages allow only the owning student or assigned active consultant', async () => {
  const created = []
  const transaction = {
    consultationSessions: {
      async findUnique({ where }) {
        if (where.id === sessionId) {
          return {
            assigned_consultant_id: consultantId,
            assigned_consultant: { active: true },
            request: { user_id: studentId },
          }
        }
        return {
          assigned_consultant_id: consultantId,
          assigned_consultant: { active: true },
          request: { user_id: '00000000-0000-4000-8000-000000000099' },
        }
      },
    },
    consultationMessages: {
      async create({ data }) {
        created.push(data)
        return { id: 'message-id', ...data }
      },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) {
      return callback(transaction)
    },
  })
  const student = { id: studentId, roles: ['student'] }
  const consultant = { id: consultantId, roles: ['consultant'] }
  const outsider = { id: '00000000-0000-4000-8000-000000000099', roles: ['student'] }

  assert.ok((await repository.createParticipantMessage(student, sessionId, 'Student message')).message)
  assert.ok((await repository.createParticipantMessage(consultant, sessionId, 'Consultant message')).message)
  assert.equal((await repository.createParticipantMessage(outsider, sessionId, 'Intrusion')).forbidden, true)
  assert.equal(created.length, 2)
  assert.ok(created.every(({ sender_user_id }) => [studentId, consultantId].includes(sender_user_id)))
  await assert.rejects(
    new ConsultationsService(repository).createParticipantMessage(
      { id: 'admin-id', roles: ['admin'] },
      sessionId,
      'Admin impersonation',
    ),
    { status: 403 },
  )
})
