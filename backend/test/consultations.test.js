import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ConsultationsRepository from '../src/modules/consultations/consultations.repository.js'
import ConsultationsService from '../src/modules/consultations/consultations.service.js'
import { createApp } from '../src/app.js'
import errorHandler from '../src/middleware/errorHandler.js'
import { createConsultationsController } from '../src/modules/consultations/consultations.controller.js'
import {
  authenticatedHeaders,
  config,
  withServer,
} from '../test-support/phase4.helpers.js'
import {
  availabilityQuerySchema,
  bookingDurations,
  bookingSchema,
  bookingSettingsSchema,
  consultantDecisionSchema,
  scheduleChangeListSchema,
  scheduleChangeSchema,
  scheduleConflictPreferenceSchema,
  studentRescheduleSchema,
} from '../src/modules/consultations/consultations.validation.js'

const consultantId = '00000000-0000-4000-8000-000000000001'
const studentId = '00000000-0000-4000-8000-000000000002'
const requestId = '00000000-0000-4000-8000-000000000003'
const sessionId = '00000000-0000-4000-8000-000000000004'
const subjectId = 'sat-math'
const counterproposalSourceId = '00000000-0000-4000-8000-000000000006'
const scheduleChangeRequestIdA = '00000000-0000-4000-8000-00000000000c'
const scheduleChangeRequestIdB = '00000000-0000-4000-8000-00000000000d'
const scheduleConflictMigration = readFileSync(
  new URL('../prisma/migrations/20261206200000_schedule_conflict_lifecycle/migration.sql', import.meta.url),
  'utf8',
)
const configuredBookingSettings = {
  singleton: true,
  booking_window_days: 30,
  minimum_notice: '12:00:00',
  break_minutes: 15,
}

function isBookingSettingsQuery(sql) {
  return sql.includes('minimum_notice::text AS minimum_notice')
}

function stagedScheduleMode(sql, values) {
  const helperIndex = sql.indexOf('consultation_effective_schedule_time_zones')
  const parameterIndex = sql.indexOf('?::boolean', helperIndex)
  assert.ok(helperIndex >= 0)
  assert.ok(parameterIndex >= 0)
  const valueIndex = (sql.slice(0, parameterIndex).match(/\?/g) ?? []).length
  return values[valueIndex]
}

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

function createAvailabilityTestApp({
  availability = [],
  dates = [],
} = {}) {
  const calls = []
  const service = new ConsultationsService({
    async listAvailability(query) {
      calls.push({ endpoint: 'slots', query })
      return availability
    },
    async listAvailabilityDates(query) {
      calls.push({ endpoint: 'dates', query })
      return dates
    },
  })
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'student-session' ? 'student'
          : token === 'consultant-session' ? 'consultant'
            : null
        return role ? { user: { id: `${role}-id`, roles: [role] } } : null
      },
    },
    config,
    services: { consultations: service },
  })

  return { app, calls }
}

test('initial booking validates the source duration allowlist and 15-minute start boundary', () => {
  assert.equal(bookingSchema.safeParse(validBooking()).success, true)
  assert.equal(bookingSchema.safeParse(validBooking({ duration_minutes: 75 })).success, false)
  assert.equal(
    bookingSchema.safeParse(validBooking({ starts_at: '2027-01-01T10:05:00.000Z' })).success,
    false,
  )
})

test('availability accepts exactly the supported booking durations and defaults to 60 minutes', () => {
  const query = {
    subject_ids: subjectId,
    from: '2027-01-01T00:00:00.000Z',
    through: '2027-01-02T00:00:00.000Z',
  }

  for (const duration of bookingDurations) {
    const parsed = availabilityQuerySchema.safeParse({
      ...query,
      duration_minutes: String(duration),
    })
    assert.equal(parsed.success, true, `expected ${duration} minutes to be supported`)
    assert.equal(parsed.data.duration_minutes, duration)
  }

  for (const duration of [0, 14, 75, 135, 180, 181, 60.5]) {
    assert.equal(
      availabilityQuerySchema.safeParse({ ...query, duration_minutes: String(duration) }).success,
      false,
      `expected ${duration} minutes to be rejected`,
    )
  }

  const defaulted = availabilityQuerySchema.safeParse(query)
  assert.equal(defaulted.success, true)
  assert.equal(defaulted.data.duration_minutes, 60)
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

test('availability date summary returns distinct consultant-local dates without consultant details', async () => {
  let query
  let parameters
  const rows = [
    { consultant_id: consultantId, display_name: 'Consultant One', starts_at: new Date('2027-01-01T10:00:00.000Z'), time_zone: 'UTC' },
    { consultant_id: '00000000-0000-4000-8000-000000000005', display_name: 'Consultant Two', starts_at: new Date('2027-01-01T15:00:00.000Z'), time_zone: 'America/New_York' },
    { consultant_id: consultantId, display_name: 'Consultant One', starts_at: new Date('2027-01-01T02:00:00.000Z'), time_zone: 'America/Los_Angeles' },
    { consultant_id: consultantId, display_name: 'Consultant One', starts_at: new Date('2026-12-31T23:00:00.000Z'), time_zone: 'UTC' },
  ]
  const repository = new ConsultationsRepository({
    async $queryRaw(strings, ...values) {
      const sql = strings.join('?')
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      query = sql
      parameters = values
      return rows
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: ['sat-math', 'sat-reading'],
    from: new Date('2026-12-31T00:00:00.000Z'),
    through: new Date('2027-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  assert.deepEqual(dates, ['2026-12-31', '2027-01-01'])
  assert.ok(dates.every((date) => typeof date === 'string'))
  assert.ok(parameters.some((value) => (
    Array.isArray(value) && value.join(',') === 'sat-math,sat-reading'
  )))
  assert.match(query, /booking_window_days/)
  assert.match(query, /minimum_notice/)
  assert.match(query, /break_minutes/)
  assert.match(query, /consultation_effective_schedule_time_zones/)
  assert.match(query, /NOT EXISTS/)
  assert.match(query, /scheduled', 'awaiting_consultant', 'awaiting_student/)
  assert.match(query, /consultant_subjects/)
  assert.match(query, /interval '31 days'/)
})

test('slot and date availability use the same candidate query while preserving slot details', async () => {
  const queries = []
  const rows = [{
    consultant_id: consultantId,
    display_name: 'Consultant',
    starts_at: new Date('2027-01-01T10:00:00.000Z'),
    ends_at: new Date('2027-01-01T11:00:00.000Z'),
    time_zone: 'Africa/Addis_Ababa',
  }]
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      const sql = strings.join('?')
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      queries.push(sql)
      return rows
    },
  })
  const params = {
    subjectIds: ['sat-math', 'sat-reading'],
    from: new Date('2027-01-01T00:00:00.000Z'),
    through: new Date('2027-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  }

  const slots = await repository.listAvailability(params)
  const dates = await repository.listAvailabilityDates(params)

  assert.deepEqual(slots, rows)
  assert.deepEqual(dates, ['2027-01-01'])
  assert.equal(queries.length, 2)
  assert.equal(queries[0], queries[1])
  assert.match(queries[0], /consultation_effective_schedule_time_zones/)
  assert.match(queries[0], /effective_schedule\.time_zone/)
  assert.match(queries[0], /true\s*\)\s+AS effective_schedule/)
})

test('availability date summary sorts local dates across a month boundary', async () => {
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      if (isBookingSettingsQuery(strings.join(''))) return [configuredBookingSettings]
      return [
        { starts_at: new Date('2027-02-01T01:00:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
        { starts_at: new Date('2027-01-31T21:00:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
        { starts_at: new Date('2027-01-31T20:59:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
      ]
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: [subjectId],
    from: new Date('2027-01-31T00:00:00.000Z'),
    through: new Date('2027-02-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  assert.deepEqual(dates, ['2027-01-31', '2027-02-01'])
})

test('availability date summary sorts local dates across a year boundary', async () => {
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      if (isBookingSettingsQuery(strings.join(''))) return [configuredBookingSettings]
      return [
        { starts_at: new Date('2028-01-01T01:00:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
        { starts_at: new Date('2027-12-31T21:00:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
        { starts_at: new Date('2027-12-31T20:59:00.000Z'), time_zone: 'Africa/Addis_Ababa' },
      ]
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: [subjectId],
    from: new Date('2027-12-31T00:00:00.000Z'),
    through: new Date('2028-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  assert.deepEqual(dates, ['2027-12-31', '2028-01-01'])
})

test('availability date summary uses the same local date shown for a slot near UTC midnight', async () => {
  const slot = {
    starts_at: new Date('2027-01-31T21:00:00.000Z'),
    time_zone: 'Africa/Addis_Ababa',
  }
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      if (isBookingSettingsQuery(strings.join(''))) return [configuredBookingSettings]
      return [slot]
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: [subjectId],
    from: new Date('2027-01-31T00:00:00.000Z'),
    through: new Date('2027-02-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  const localDate = Object.fromEntries(new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
    timeZone: slot.time_zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(slot.starts_at).map(({ type, value }) => [type, value]))
  assert.deepEqual(dates, [`${localDate.year}-${localDate.month}-${localDate.day}`])
  assert.deepEqual(dates, ['2027-02-01'])
})

test('availability date summary is empty when there are no qualifying slots', async () => {
  let query
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      const sql = strings.join('?')
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      query = sql
      return []
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: [subjectId],
    from: new Date('2027-01-01T00:00:00.000Z'),
    through: new Date('2027-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  assert.deepEqual(dates, [])
  assert.match(query, /consultant_subjects/)
  assert.match(query, /consultation_subjects/)
})

test('availability date summary is empty when no consultant qualifies for all selected subjects', async () => {
  let query
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      const sql = strings.join('?')
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      query = sql
      return []
    },
  })

  const dates = await repository.listAvailabilityDates({
    subjectIds: ['sat-math', 'sat-reading'],
    from: new Date('2027-01-01T00:00:00.000Z'),
    through: new Date('2027-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  })

  assert.deepEqual(dates, [])
  assert.match(query, /cardinality\(\?::text\[\]\)/)
  assert.match(query, /count\(DISTINCT eligibility\.subject_id\)/)
})

test('missing booking settings reject both availability responses instead of returning empty results', async () => {
  let candidateQueries = 0
  const repository = new ConsultationsRepository({
    async $queryRaw(strings) {
      if (isBookingSettingsQuery(strings.join(''))) return []
      candidateQueries += 1
      return []
    },
  })
  const query = {
    subjectIds: [subjectId],
    from: new Date('2027-01-01T00:00:00.000Z'),
    through: new Date('2027-01-02T00:00:00.000Z'),
    durationMinutes: 60,
  }
  const isMissingSettingsError = (error) => (
    error.code === 'CONSULTATION_BOOKING_SETTINGS_MISSING'
    && error.message === 'Consultation booking settings are not initialized.'
  )

  await assert.rejects(repository.listAvailability(query), isMissingSettingsError)
  await assert.rejects(repository.listAvailabilityDates(query), isMissingSettingsError)
  assert.equal(candidateQueries, 0)
})

test('missing booking settings reject booking instead of returning an unavailable conflict', async () => {
  let writes = 0
  const transaction = {
    async $queryRaw(strings) {
      const sql = strings.join('')
      if (isBookingSettingsQuery(sql)) return []
      return []
    },
    appUsers: {
      async findUnique() {
        return { email: 'student@example.com', disabled_at: null, email_verified_at: null }
      },
    },
    consultationRequests: {
      async create() {
        writes += 1
        return { id: requestId }
      },
    },
    consultationSessions: {
      async create() {
        writes += 1
        return { id: sessionId }
      },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) {
      return callback(transaction)
    },
  })
  const service = new ConsultationsService(repository)

  await assert.rejects(
    service.createBooking({ id: studentId, roles: ['student'] }, bookingSchema.parse(validBooking())),
    (error) => error.code === 'CONSULTATION_BOOKING_SETTINGS_MISSING',
  )
  assert.equal(writes, 0)
})

test('missing booking settings are returned as an explicit server configuration error', () => {
  let statusCode
  let body
  const response = {
    status(code) {
      statusCode = code
      return this
    },
    json(value) {
      body = value
      return this
    },
  }
  const error = new Error('Consultation booking settings are not initialized.')
  error.code = 'CONSULTATION_BOOKING_SETTINGS_MISSING'

  errorHandler(error, {}, response, () => {})

  assert.equal(statusCode, 500)
  assert.deepEqual(body, { error: 'Consultation booking settings are not initialized.' })
})

test('development error logging includes sanitized Prisma diagnostics', () => {
  let loggedMessage
  let loggedFields
  const logger = {
    error(message, fields) {
      loggedMessage = message
      loggedFields = fields
    },
  }
  let statusCode
  let body
  const error = Object.assign(
    new Error('Database operation failed at postgresql://user:password@localhost/db'),
    {
      code: 'P2010',
      meta: {
        code: '42P01',
        table: 'app_users',
        password: 'do-not-log',
        nested: { token: 'do-not-log-token', hint: 'safe hint' },
      },
      stack: 'Error: Database operation failed at postgresql://user:password@localhost/db\n at test',
    },
  )

  errorHandler(error, {}, {
    status(code) {
      statusCode = code
      return this
    },
    json(value) {
      body = value
      return this
    },
  }, () => {}, { nodeEnv: 'development', logger })

  assert.equal(statusCode, 500)
  assert.deepEqual(body, { error: 'Internal server error' })
  assert.equal(loggedMessage, 'Request failed.')
  assert.equal(loggedFields.code, 'P2010')
  assert.equal(loggedFields.meta.password, '[REDACTED]')
  assert.equal(loggedFields.meta.nested.token, '[REDACTED]')
  assert.equal(loggedFields.meta.nested.hint, 'safe hint')
  assert.doesNotMatch(loggedFields.message, /postgresql:\/\//)
  assert.doesNotMatch(loggedFields.stack, /postgresql:\/\//)
  assert.doesNotMatch(JSON.stringify(loggedFields), /do-not-log/)
})

test('schedule lock contention maps PostgreSQL 55P03 to a retryable API conflict', async () => {
  const databaseError = Object.assign(new Error('Consultant schedule is being changed.'), {
    code: 'P2010',
    meta: { code: '55P03' },
  })
  const service = new ConsultationsService({
    async createBooking() {
      throw databaseError
    },
  })
  let mappedError

  await assert.rejects(
    service.createBooking({ id: studentId, roles: ['student'] }, validBooking()),
    (error) => {
      mappedError = error
      return error.status === 409
        && error.message === 'Consultant scheduling is temporarily busy. Please retry the request.'
    },
  )

  let statusCode
  let body
  errorHandler(mappedError, {}, {
    status(code) {
      statusCode = code
      return this
    },
    json(value) {
      body = value
    },
  }, () => {})

  assert.equal(statusCode, 409)
  assert.deepEqual(body, {
    error: 'Consultant scheduling is temporarily busy. Please retry the request.',
  })
})

test('schedule lock error mapping leaves unrelated database errors unchanged', async () => {
  const databaseError = Object.assign(new Error('Unexpected database failure.'), {
    code: 'P2010',
    meta: { code: '23505' },
  })
  const service = new ConsultationsService({
    async createBooking() {
      throw databaseError
    },
  })

  await assert.rejects(
    service.createBooking({ id: studentId, roles: ['student'] }, validBooking()),
    (error) => error === databaseError,
  )
})

test('availability endpoints share the 31-day range limit and allow the boundary', async () => {
  const calls = []
  const service = new ConsultationsService({
    async listAvailability(query) {
      calls.push(['slots', query])
      return []
    },
    async listAvailabilityDates(query) {
      calls.push(['dates', query])
      return []
    },
  })
  const from = new Date('2027-01-01T00:00:00.000Z')
  const through = new Date(from.getTime() + 31 * 24 * 60 * 60 * 1000)
  const query = { subject_ids: [subjectId], from, through, duration_minutes: 60 }

  assert.deepEqual(await service.listAvailabilityDates({ roles: ['student'] }, query), [])
  assert.deepEqual(await service.listAvailability({ roles: ['student'] }, query), [])
  await assert.rejects(
    service.listAvailabilityDates({ roles: ['student'] }, {
      ...query,
      through: new Date(through.getTime() + 1),
    }),
    { status: 400 },
  )
  assert.equal(calls.length, 2)
})

test('schedule changes distinguish recurring schedules from Monday-start weekly exceptions', () => {
  const schedule = [{
    iso_weekday: 1,
    starts_local: '09:00',
    ends_local: '12:00',
    time_zone: 'Africa/Addis_Ababa',
  }]
  assert.equal(scheduleChangeSchema.safeParse({ scope: 'recurring', schedule }).success, true)
  assert.equal(
    scheduleChangeSchema.safeParse({ scope: 'recurring', week_start: '2026-11-09', schedule }).success,
    false,
  )
  assert.equal(
    scheduleChangeSchema.safeParse({
      scope: 'weekly_exception',
      week_start: '2026-11-09',
      schedule,
    }).success,
    true,
  )
  assert.equal(
    scheduleChangeSchema.safeParse({
      scope: 'weekly_exception',
      week_start: '2026-11-08',
      schedule,
    }).success,
    false,
  )
  assert.equal(
    scheduleChangeSchema.safeParse({
      scope: 'weekly_exception',
      week_start: '2026-02-30',
      schedule,
    }).success,
    false,
  )
  assert.equal(
    scheduleChangeSchema.safeParse({
      scope: 'weekly_exception',
      schedule,
    }).success,
    false,
  )
})

function createScheduleChangePrisma({
  unresolvedRequest = null,
  scheduleRevision = 0n,
  periodRevision = null,
  createError = null,
  changeScope = 'recurring',
  changeWeekStart = null,
  changeBaseRevision = 0n,
  missingRequest = false,
  alreadyDecided = false,
  proposedSchedule = [],
  currentWorkingHours = [],
  activationResult = false,
  discoveredConflicts = [],
  affectedStudents = [],
} = {}) {
  const calls = {
    createdRequests: [],
    unresolvedQueries: [],
    requestUpdates: [],
    history: [],
    notifications: [],
    periodsCreated: 0,
    workingHoursMutations: 0,
    periodsMutated: 0,
    periodQueries: [],
    rawQueries: [],
    rawQueryValues: [],
  }
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('')
      calls.rawQueries.push(sql)
      calls.rawQueryValues.push(values)
      if (sql.includes('INSERT INTO public.consultation_schedule_conflicts')) {
        return discoveredConflicts
      }
      if (sql.includes('public.consultation_requests')) return affectedStudents
      if (sql.includes('activate_consultation_schedule_change')) {
        return [{ activated: activationResult }]
      }
      return []
    },
    consultantProfiles: {
      async findUnique() {
        return { active: true, schedule_revision: scheduleRevision }
      },
    },
    consultantScheduleChangeRequests: {
      async findFirst(args) {
        calls.unresolvedQueries.push(args)
        return unresolvedRequest ? { id: unresolvedRequest } : null
      },
      async findUnique({ select }) {
        if (missingRequest) return null
        if (select?.consultant_id) return { consultant_id: consultantId }
        return {
          id: requestId,
          consultant_id: consultantId,
          scope: changeScope,
          week_start: changeWeekStart ? new Date(`${changeWeekStart}T00:00:00.000Z`) : null,
          schedule_period_id: null,
          base_schedule_revision: changeBaseRevision,
          proposed_schedule: proposedSchedule,
          status: alreadyDecided ? 'approved_pending_resolution' : 'pending_admin',
        }
      },
      async create({ data }) {
        if (createError) throw createError
        calls.createdRequests.push(data)
        return {
          ...data,
          id: requestId,
          requested_at: new Date('2026-11-01T10:00:00.000Z'),
        }
      },
      async updateMany(args) {
        calls.requestUpdates.push(args)
        return { count: 1 }
      },
    },
    consultantSchedulePeriods: {
      async findUnique(args) {
        calls.periodQueries.push(args)
        return periodRevision === null ? null : { revision: periodRevision, schedule: [] }
      },
      async create() {
        calls.periodsCreated += 1
        throw new Error('Schedule periods must not be created before activation.')
      },
      async update() {
        calls.periodsMutated += 1
        throw new Error('Active schedule periods must not be changed during review.')
      },
    },
    consultantWorkingHours: {
      async findMany() {
        return currentWorkingHours
      },
      async createMany() {
        calls.workingHoursMutations += 1
        throw new Error('Active recurring hours must not be changed during review.')
      },
      async deleteMany() {
        calls.workingHoursMutations += 1
        throw new Error('Active recurring hours must not be changed during review.')
      },
    },
    consultantScheduleHistory: {
      async create({ data }) {
        calls.history.push(data)
      },
    },
    userRoles: {
      async findMany() {
        return [{ user_id: 'admin-id' }]
      },
    },
    inAppNotifications: {
      async createMany({ data }) {
        calls.notifications.push(...data)
      },
    },
  }
  return {
    calls,
    prisma: {
      async $transaction(callback) {
        return callback(transaction)
      },
    },
  }
}

test('schedule-change submission creates a pending recurring request without touching active schedules', async () => {
  const { calls, prisma } = createScheduleChangePrisma({ scheduleRevision: 3n })
  const schedule = [{
    iso_weekday: 2,
    starts_local: '10:00',
    ends_local: '13:00',
    time_zone: 'Africa/Addis_Ababa',
  }]

  const result = await new ConsultationsRepository(prisma).submitScheduleChange(
    consultantId,
    scheduleChangeSchema.parse({ scope: 'recurring', schedule }),
  )

  assert.equal(result.scope, 'recurring')
  assert.equal(result.week_start, null)
  assert.equal(result.status, 'pending_admin')
  assert.equal(calls.createdRequests[0].base_schedule_revision, 3n)
  assert.equal(calls.createdRequests[0].schedule_period_id, null)
  assert.equal(calls.periodsCreated, 0)
  assert.equal(calls.workingHoursMutations, 0)
  assert.equal(calls.periodsMutated, 0)
})

test('weekly-exception submission records its Monday without creating a schedule period', async () => {
  const { calls, prisma } = createScheduleChangePrisma({ periodRevision: 4n })
  const schedule = [{
    iso_weekday: 3,
    starts_local: '11:00',
    ends_local: '14:00',
    time_zone: 'Africa/Addis_Ababa',
  }]

  const result = await new ConsultationsRepository(prisma).submitScheduleChange(
    consultantId,
    scheduleChangeSchema.parse({
      scope: 'weekly_exception',
      week_start: '2026-11-09',
      schedule,
    }),
  )

  assert.equal(result.scope, 'weekly_exception')
  assert.equal(result.week_start, '2026-11-09')
  assert.equal(result.status, 'pending_admin')
  assert.equal(calls.createdRequests[0].base_schedule_revision, 4n)
  assert.equal(calls.createdRequests[0].schedule_period_id, null)
  assert.equal(calls.periodsCreated, 0)
})

test('schedule-change submission rejects an existing unresolved request', async () => {
  const { calls, prisma } = createScheduleChangePrisma({ unresolvedRequest: requestId })
  const service = new ConsultationsService(new ConsultationsRepository(prisma))
  const schedule = [{
    iso_weekday: 1,
    starts_local: '09:00',
    ends_local: '12:00',
    time_zone: 'Africa/Addis_Ababa',
  }]

  await assert.rejects(
    service.submitScheduleChange(
      { id: consultantId, roles: ['consultant'] },
      { scope: 'recurring', schedule },
    ),
    { status: 409 },
  )
  assert.equal(calls.createdRequests.length, 0)
  assert.deepEqual(calls.unresolvedQueries[0].where.status.in, [
    'pending_admin',
    'approved_pending_resolution',
  ])
})

test('schedule-change submission maps only P2002 metadata that names the unresolved-request constraint', async () => {
  const schedule = [{
    iso_weekday: 1,
    starts_local: '09:00',
    ends_local: '12:00',
    time_zone: 'Africa/Addis_Ababa',
  }]
  const submitWithError = (error) => new ConsultationsRepository(
    createScheduleChangePrisma({ createError: error }).prisma,
  ).submitScheduleChange(consultantId, { scope: 'recurring', schedule })
  const p2002 = (target) => Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
    meta: { target },
  })

  assert.deepEqual(
    await submitWithError(p2002('consultant_schedule_one_unresolved_idx')),
    { conflict: true },
  )
  assert.deepEqual(
    await submitWithError(p2002({ constraint: 'consultant_schedule_one_unresolved_idx' })),
    { conflict: true },
  )

  for (const target of [
    ['consultant_id'],
    { fields: ['consultant_id'] },
    ['consultant_id', 'week_start'],
    { constraint: 'consultant_schedule_periods_consultant_id_week_start_key' },
  ]) {
    await assert.rejects(
      submitWithError(p2002(target)),
      (error) => error.code === 'P2002',
    )
  }
})

test('weekly-exception submission uses a zero revision when no period exists', async () => {
  const { calls, prisma } = createScheduleChangePrisma({ periodRevision: null })
  const result = await new ConsultationsRepository(prisma).submitScheduleChange(
    consultantId,
    {
      scope: 'weekly_exception',
      week_start: '2026-11-09',
      schedule: [{
        iso_weekday: 4,
        starts_local: '09:30',
        ends_local: '12:30',
        time_zone: 'Africa/Addis_Ababa',
      }],
    },
  )

  assert.equal(result.status, 'pending_admin')
  assert.equal(result.base_schedule_revision, '0')
  assert.equal(calls.createdRequests[0].schedule_period_id, null)
  assert.equal(calls.periodQueries[0].where.consultant_id_week_start.consultant_id, consultantId)
  assert.equal(calls.periodsCreated, 0)
})

test('schedule-change submission requires an active consultant role', async () => {
  const service = new ConsultationsService({
    async submitScheduleChange() {
      throw new Error('Repository must not be called.')
    },
  })

  await assert.rejects(
    service.submitScheduleChange(
      { id: consultantId, roles: ['student'] },
      {
        scope: 'recurring',
        schedule: [{
          iso_weekday: 1,
          starts_local: '09:00',
          ends_local: '12:00',
          time_zone: 'Africa/Addis_Ababa',
        }],
      },
    ),
    { status: 403 },
  )
})

test('admin schedule decisions stage approval and reject without changing active schedules', async (context) => {
  const currentWorkingHours = [{
    iso_weekday: 2,
    starts_local: new Date('1970-01-01T09:00:00.000Z'),
    ends_local: new Date('1970-01-01T10:00:00.000Z'),
    time_zone: 'UTC',
  }]
  const previousSchedule = [{
    iso_weekday: 2,
    starts_local: '09:00:00.000',
    ends_local: '10:00:00.000',
    time_zone: 'UTC',
  }]
  const proposedSchedule = [{
    iso_weekday: 3,
    starts_local: '11:00',
    ends_local: '12:00',
    time_zone: 'UTC',
  }]
  for (const decision of [
    { approve: true, expected: 'approved_pending_resolution', approved: true },
    { approve: false, rejection_reason: '  Coverage needs to remain unchanged.  ', expected: 'rejected', approved: false },
  ]) {
    await context.test(decision.expected, async () => {
      const { calls, prisma } = createScheduleChangePrisma({
        scheduleRevision: 0n,
        currentWorkingHours,
        proposedSchedule,
      })
      const service = new ConsultationsService(new ConsultationsRepository(prisma))

      const result = await service.decideScheduleChange(
        { id: 'admin-id', roles: ['admin'] },
        requestId,
        decision,
      )

      assert.equal(result.status, decision.expected)
      assert.equal(result.request_id, requestId)
      assert.equal(result.reviewed_at instanceof Date, true)
      assert.equal(
        result.approved_at instanceof Date,
        decision.approved,
      )
      assert.equal(calls.requestUpdates[0].data.status, decision.expected)
      assert.equal(calls.requestUpdates[0].data.reviewed_by, 'admin-id')
      assert.equal(calls.requestUpdates[0].data.reviewed_at instanceof Date, true)
      assert.equal(
        calls.requestUpdates[0].data.approved_at instanceof Date,
        decision.approved,
      )
      assert.equal(calls.requestUpdates[0].data.activated_at, null)
      if (!decision.approved) {
        assert.equal(calls.requestUpdates[0].data.rejection_reason, 'Coverage needs to remain unchanged.')
      }
      assert.equal(calls.history[0].action, decision.expected)
      assert.deepEqual(calls.history[0].previous_schedule, previousSchedule)
      assert.deepEqual(
        calls.history[0].next_schedule,
        decision.approved ? proposedSchedule : previousSchedule,
      )
      assert.equal(
        calls.history[0].reason,
        decision.approved ? null : 'Coverage needs to remain unchanged.',
      )
      assert.equal(calls.notifications[0].recipient_user_id, consultantId)
      assert.equal(calls.notifications[0].event_key, `schedule-change-decision:${requestId}`)
      assert.deepEqual(calls.notifications[0].payload, {
        request_id: requestId,
        decision: decision.expected,
      })
      assert.equal(calls.workingHoursMutations, 0)
      assert.equal(calls.periodsMutated, 0)
    })
  }
})

test('approved schedules activate immediately when conflict discovery inserts no affected lineages', async () => {
  const { calls, prisma } = createScheduleChangePrisma({ activationResult: true })
  const result = await new ConsultationsRepository(prisma).decideScheduleChange(
    'admin-id',
    requestId,
    true,
  )

  assert.equal(result.status, 'activated')
  const discoveryIndex = calls.rawQueries.findIndex((sql) => (
    sql.includes('consultation_effective_schedule_time_zones')
    && sql.includes('WITH RECURSIVE')
  ))
  assert.ok(discoveryIndex >= 0)
  assert.equal(calls.rawQueryValues[discoveryIndex].includes(false), true)
  assert.equal(calls.rawQueryValues[discoveryIndex].includes(true), true)
  assert.equal(
    calls.rawQueries.some((sql) => sql.includes('activate_consultation_schedule_change')),
    true,
  )
})

test('approved schedule discovery creates one conflict for one affected lineage', async () => {
  const conflict = {
    id: '00000000-0000-4000-8000-000000000021',
    session_id: sessionId,
    original_session_id: '00000000-0000-4000-8000-000000000020',
  }
  const { calls, prisma } = createScheduleChangePrisma({
    discoveredConflicts: [conflict],
    affectedStudents: [{
      ...conflict,
      consultation_request_id: requestId,
      user_id: studentId,
    }],
  })

  const result = await new ConsultationsRepository(prisma).decideScheduleChange(
    'admin-id',
    requestId,
    true,
  )

  assert.equal(result.status, 'approved_pending_resolution')
  assert.equal(calls.notifications.length, 3)
})

test('approved schedule discovery creates one notification pair per inserted lineage', async () => {
  const discoveredConflicts = [{
    id: '00000000-0000-4000-8000-000000000021',
    session_id: sessionId,
    original_session_id: '00000000-0000-4000-8000-000000000020',
  }, {
    id: '00000000-0000-4000-8000-000000000023',
    session_id: '00000000-0000-4000-8000-000000000022',
    original_session_id: '00000000-0000-4000-8000-000000000022',
  }]
  const affectedStudents = discoveredConflicts.map((conflict, index) => ({
    ...conflict,
    consultation_request_id: `request-${index}`,
    user_id: `student-${index}`,
  }))
  const { calls, prisma } = createScheduleChangePrisma({
    discoveredConflicts,
    affectedStudents,
  })

  const result = await new ConsultationsRepository(prisma).decideScheduleChange(
    'admin-id',
    requestId,
    true,
  )

  assert.equal(result.status, 'approved_pending_resolution')
  assert.equal(calls.notifications.length, 5)
  assert.equal(new Set(calls.notifications.slice(1).map(({ event_key }) => event_key)).size, 4)
  const discoveryQuery = calls.rawQueries.find((sql) => (
    sql.includes('INSERT INTO public.consultation_schedule_conflicts')
  ))
  assert.ok(discoveryQuery)
  assert.match(discoveryQuery, /DISTINCT ON \(roots\.original_session_id\)/)
  assert.match(discoveryQuery, /ON CONFLICT DO NOTHING/)
})

test('schedule-conflict migration declares lineage uniqueness and guarded activation', () => {
  assert.match(
    scheduleConflictMigration,
    /CREATE UNIQUE INDEX consultation_schedule_conflicts_one_unresolved_lineage_idx[\s\S]*?WHERE status = 'needs_replacement'/,
  )
  assert.match(scheduleConflictMigration, /ERRCODE = '55P03'/)
  assert.match(scheduleConflictMigration, /pg_try_advisory_xact_lock/)
  assert.match(scheduleConflictMigration, /conflict\.status = 'needs_replacement'/)
  assert.match(scheduleConflictMigration, /CREATE TRIGGER consultation_conflict_activate_schedule_change/)
  assert.match(scheduleConflictMigration, /'appointment_completed'/)
  assert.match(scheduleConflictMigration, /status IN \('resolved', 'cancelled'\)\s+AND resolution IS NOT NULL/)
  assert.match(scheduleConflictMigration, /request\.requested_at DESC/)
  assert.match(scheduleConflictMigration, /IF staged_scope = 'recurring' AND NOT has_period THEN/)
  assert.match(scheduleConflictMigration, /ELSIF staged_scope = 'weekly_exception' THEN/)
  const sessionStateSync = scheduleConflictMigration.match(
    /CREATE OR REPLACE FUNCTION public\.sync_consultation_session_request_state\(\)([\s\S]*?)CREATE OR REPLACE FUNCTION public\.activate_schedule_after_conflict_resolution/,
  )?.[1]
  assert.ok(sessionStateSync)
  assert.match(sessionStateSync, /NEW\.status IN \('cancelled', 'completed'\)/)
  assert.doesNotMatch(sessionStateSync, /'rescheduled'/)
  assert.match(
    scheduleConflictMigration,
    /date_trunc\(\s*'week',\s*p_starts_at AT TIME ZONE configured_time_zone\s*\)::date = staged_week_start/,
  )
  assert.match(
    scheduleConflictMigration,
    /date_trunc\(\s*'week',\s*p_starts_at AT TIME ZONE period\.time_zone\s*\)/,
  )
  assert.match(scheduleConflictMigration, /consultation_schedule_slot_time_zones\(\s*staged_schedule/)

  const recurringActivation = scheduleConflictMigration.match(
    /IF change_row\.scope = 'recurring' THEN([\s\S]*?)ELSIF change_row\.scope = 'weekly_exception' THEN/,
  )?.[1]
  assert.ok(recurringActivation)
  assert.match(recurringActivation, /DELETE FROM public\.consultant_working_hours/)
  assert.doesNotMatch(recurringActivation, /DELETE FROM public\.consultant_schedule_periods/)
  assert.match(scheduleConflictMigration, /ON CONFLICT \(consultant_id, week_start\)/)
  assert.match(scheduleConflictMigration, /public\.consultation_schedule_timezone\(\)/)
})

test('stale recurring revisions stop before approval and notify the consultant', async () => {
  const { calls, prisma } = createScheduleChangePrisma({
    scheduleRevision: 2n,
    changeScope: 'recurring',
    changeBaseRevision: 1n,
  })
  const service = new ConsultationsService(new ConsultationsRepository(prisma))

  const result = await service.decideScheduleChange(
    { id: 'admin-id', roles: ['admin'] },
    requestId,
    { approve: true },
  )

  assert.equal(result.status, 'stale')
  assert.equal(result.request_id, requestId)
  assert.equal(result.approved_at, null)
  assert.equal(result.reviewed_at instanceof Date, true)
  assert.equal(calls.requestUpdates.length, 1)
  assert.equal(calls.requestUpdates[0].data.status, 'stale')
  assert.equal(calls.requestUpdates[0].data.approved_at, null)
  assert.equal(calls.requestUpdates[0].data.activated_at, null)
  assert.equal(calls.requestUpdates[0].data.reviewed_by, 'admin-id')
  assert.equal(calls.requestUpdates[0].data.reviewed_at, result.reviewed_at)
  assert.equal(calls.history[0].action, 'stale')
  assert.equal(calls.notifications[0].recipient_user_id, consultantId)
  assert.deepEqual(calls.notifications[0].payload, {
    request_id: requestId,
    decision: 'stale',
  })
  assert.equal(calls.workingHoursMutations, 0)
  assert.equal(calls.periodsMutated, 0)
})

test('stale weekly-period revisions stop before approval or period activation', async () => {
  const { calls, prisma } = createScheduleChangePrisma({
    periodRevision: 5n,
    changeScope: 'weekly_exception',
    changeWeekStart: '2026-11-09',
    changeBaseRevision: 4n,
  })
  const service = new ConsultationsService(new ConsultationsRepository(prisma))

  const result = await service.decideScheduleChange(
    { id: 'admin-id', roles: ['admin'] },
    requestId,
    { approve: true },
  )

  assert.equal(result.status, 'stale')
  assert.equal(result.approved_at, null)
  assert.equal(calls.requestUpdates.length, 1)
  assert.equal(calls.requestUpdates[0].data.status, 'stale')
  assert.equal(calls.requestUpdates[0].data.approved_at, null)
  assert.equal(calls.requestUpdates[0].data.activated_at, null)
  assert.equal(calls.requestUpdates[0].data.reviewed_by, 'admin-id')
  assert.equal(calls.requestUpdates[0].data.reviewed_at, result.reviewed_at)
  assert.equal(calls.history[0].action, 'stale')
  assert.equal(calls.notifications[0].recipient_user_id, consultantId)
  assert.equal(calls.periodQueries.length, 1)
  assert.equal(calls.workingHoursMutations, 0)
  assert.equal(calls.periodsMutated, 0)
  assert.equal(calls.periodsCreated, 0)
})

test('admin decision returns missing and already-decided request behavior', async () => {
  const missingFixture = createScheduleChangePrisma({ missingRequest: true })
  const missingService = new ConsultationsService(new ConsultationsRepository(missingFixture.prisma))
  assert.equal(await missingService.decideScheduleChange(
    { id: 'admin-id', roles: ['admin'] },
    requestId,
    { approve: true },
  ), null)

  const decidedFixture = createScheduleChangePrisma({ alreadyDecided: true })
  const decidedService = new ConsultationsService(new ConsultationsRepository(decidedFixture.prisma))
  await assert.rejects(
    decidedService.decideScheduleChange(
      { id: 'admin-id', roles: ['admin'] },
      requestId,
      { approve: true },
    ),
    { status: 409 },
  )
})

test('schedule-change decisions require an administrator role', async () => {
  let repositoryCalls = 0
  const service = new ConsultationsService({
    async decideScheduleChange() {
      repositoryCalls += 1
    },
  })

  await assert.rejects(
    service.decideScheduleChange(
      { id: 'consultant-id', roles: ['consultant'] },
      requestId,
      { approve: true },
    ),
    { status: 403 },
  )
  assert.equal(repositoryCalls, 0)
})

test('schedule-change status filters accept every lifecycle status and reject legacy statuses', () => {
  for (const status of [
    'pending_admin',
    'approved_pending_resolution',
    'rejected',
    'stale',
    'activated',
  ]) {
    assert.equal(scheduleChangeListSchema.safeParse({ status }).success, true)
  }
  assert.equal(scheduleChangeListSchema.safeParse({ status: 'pending' }).success, false)
  assert.equal(scheduleChangeListSchema.safeParse({ status: 'approved' }).success, false)
})

test('schedule-change repository filters by the exact lifecycle status', async () => {
  const whereQueries = []
  const countQueries = []
  const prisma = {
    async $transaction(operations) {
      assert.equal(Array.isArray(operations), true)
      return Promise.all(operations)
    },
    consultantScheduleChangeRequests: {
      async findMany(args) {
        whereQueries.push(args.where)
        return []
      },
      async count(args) {
        countQueries.push(args.where)
        return 0
      },
    },
  }

  for (const status of [
    'pending_admin',
    'approved_pending_resolution',
    'rejected',
    'stale',
    'activated',
  ]) {
    const result = await new ConsultationsRepository(prisma).listScheduleChanges({
      status,
      page: 1,
      limit: 20,
    })
    assert.equal(result.data.length, 0)
  }
  const unfiltered = await new ConsultationsRepository(prisma).listScheduleChanges({
    page: 1,
    limit: 20,
  })
  assert.equal(unfiltered.data.length, 0)
  assert.deepEqual(whereQueries, [
    { status: 'pending_admin' },
    { status: 'approved_pending_resolution' },
    { status: 'rejected' },
    { status: 'stale' },
    { status: 'activated' },
    {},
  ])
  assert.deepEqual(countQueries, whereQueries)
})

test('schedule-change controller preserves submission and missing-request HTTP contracts', async () => {
  const submitted = createConsultationsController({
    async submitScheduleChange(_user, body) {
      return { id: requestId, scope: body.scope, status: 'pending_admin' }
    },
  })
  const submissionResponse = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
  await submitted.submitScheduleChange({
    auth: { user: { id: consultantId, roles: ['consultant'] } },
    validatedBody: { scope: 'recurring', schedule: [] },
  }, submissionResponse)
  assert.equal(submissionResponse.statusCode, 201)
  assert.equal(submissionResponse.body.schedule_request.status, 'pending_admin')

  const missing = createConsultationsController({
    async decideScheduleChange() {
      return null
    },
  })
  const missingResponse = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
  await missing.decideScheduleChange({
    auth: { user: { id: 'admin-id', roles: ['admin'] } },
    validatedParams: { id: requestId },
    validatedBody: { approve: true },
  }, missingResponse)
  assert.equal(missingResponse.statusCode, 404)
  assert.deepEqual(missingResponse.body, { error: 'Schedule request not found.' })
})

test('schedule-change routes return HTTP 409 for duplicate submissions and conflicting decisions', async () => {
  const service = new ConsultationsService({
    async submitScheduleChange() {
      return { conflict: true }
    },
    async decideScheduleChange() {
      return { conflict: true }
    },
  })
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'consultant-session' ? 'consultant'
          : token === 'admin-session' ? 'admin'
            : null
        return role ? { user: { id: `${role}-id`, roles: [role] } } : null
      },
    },
    config,
    services: { consultations: service },
  })

  await withServer(app, async (baseUrl) => {
    const submission = await fetch(
      `${baseUrl}/api/consultations/consultant/schedule-change-requests`,
      {
        method: 'POST',
        headers: authenticatedHeaders('consultant', true),
        body: JSON.stringify({ scope: 'recurring', schedule: [] }),
      },
    )
    assert.equal(submission.status, 409)

    const decision = await fetch(
      `${baseUrl}/api/consultations/admin/schedule-change-requests/${requestId}/decision`,
      {
        method: 'POST',
        headers: authenticatedHeaders('admin', true),
        body: JSON.stringify({ approve: true }),
      },
    )
    assert.equal(decision.status, 409)
  })
})

test('schedule-change routes return HTTP 403 for unauthorized consultant and admin actions', async () => {
  const service = new ConsultationsService({
    async submitScheduleChange() {
      throw new Error('Unauthorized submission must not reach the service.')
    },
    async decideScheduleChange() {
      throw new Error('Unauthorized decision must not reach the service.')
    },
  })
  const app = createApp({
    authService: {
      async authenticateSession(token) {
        const role = token === 'student-session' ? 'student'
          : token === 'consultant-session' ? 'consultant'
            : null
        return role ? { user: { id: `${role}-id`, roles: [role] } } : null
      },
    },
    config,
    services: { consultations: service },
  })

  await withServer(app, async (baseUrl) => {
    const submission = await fetch(
      `${baseUrl}/api/consultations/consultant/schedule-change-requests`,
      {
        method: 'POST',
        headers: authenticatedHeaders('student', true),
        body: JSON.stringify({ scope: 'recurring', schedule: [] }),
      },
    )
    assert.equal(submission.status, 403)

    const decision = await fetch(
      `${baseUrl}/api/consultations/admin/schedule-change-requests/${requestId}/decision`,
      {
        method: 'POST',
        headers: authenticatedHeaders('consultant', true),
        body: JSON.stringify({ approve: true }),
      },
    )
    assert.equal(decision.status, 403)
  })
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
  assert.equal(studentRescheduleSchema.safeParse({ accept: false }).success, true)
  assert.equal(studentRescheduleSchema.safeParse({
    accept: false,
    starts_at: '2027-01-01T10:07:00.000Z',
  }).success, false)
})

test('booking locks the consultant before writing the request and session in one transaction', async () => {
  const queryOrder = []
  let validationQuery
  let validationValues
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
    async $queryRaw(strings, ...values) {
      const sql = strings.join('?')
      queryOrder.push(sql)
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      if (sql.includes('settings.minimum_notice')) {
        validationQuery = sql
        validationValues = values
      }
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
  assert.equal(stagedScheduleMode(validationQuery, validationValues), true)
  assert.match(validationQuery, /effective_schedule\.time_zone = \?::text/)
  assert.ok(validationValues.includes('America/New_York'))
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
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      if (sql.includes('WITH RECURSIVE lineage')) return [{
        id: '00000000-0000-4000-8000-000000000013',
        session_id: sourceSession.id,
        schedule_change_request_id: '00000000-0000-4000-8000-000000000014',
      }]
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
        calls.push(`conflict:${where.session_id ?? where.id}:${data.status}:${data.resolution}`)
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
  assert.ok(calls.includes(`conflict:${sourceSession.id}:resolved:replacement_accepted`))
  assert.ok(calls.includes(`session:${sessionId}:scheduled`))
  assert.ok(calls.indexOf('lock') < calls.indexOf(`session:${sourceSession.id}:rescheduled`))
})

function counterproposalAcceptanceHarness({
  conflictStatus = 'needs_replacement',
  sourceStatus = 'scheduled',
  failSessionEvent = false,
  slotValid = true,
  history = null,
  conflictSessionId = null,
  conflictRecords = null,
  expectedScheduleConflict = false,
  scheduleChangeRequests = [{
    id: scheduleChangeRequestIdA,
    status: 'approved_pending_resolution',
  }],
} = {}) {
  const sourceId = counterproposalSourceId
  const defaultHistory = [{
    id: '00000000-0000-4000-8000-000000000005',
    rescheduled_from: counterproposalSourceId,
    status: 'declined',
  }, {
    id: counterproposalSourceId,
    rescheduled_from: null,
    status: sourceStatus,
  }]
  const ancestors = (history ?? defaultHistory).map((row) => ({
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    starts_at: new Date('2027-01-01T10:00:00.000Z'),
    ends_at: new Date('2027-01-01T11:00:00.000Z'),
    duration_minutes: 60,
    time_zone: 'America/New_York',
    ...row,
  }))
  const sessions = new Map(ancestors.map((row) => [row.id, row]))
  const candidate = {
    id: sessionId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    rescheduled_from: ancestors[0].id,
    starts_at: new Date('2027-01-02T10:00:00.000Z'),
    ends_at: new Date('2027-01-02T11:00:00.000Z'),
    duration_minutes: 60,
    time_zone: 'America/New_York',
    status: 'awaiting_consultant',
  }
  sessions.set(candidate.id, candidate)
  const defaultConflictSessionId = ancestors.find(({ id }) => id === sourceId)?.id ?? sourceId
  const rawConflicts = conflictRecords ?? (conflictStatus === null
    ? []
    : [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: conflictSessionId ?? defaultConflictSessionId,
      status: conflictStatus,
    }])
  const conflicts = rawConflicts.map((conflict) => ({
    original_session_id: ancestors.find(({ rescheduled_from }) => rescheduled_from === null)?.id,
    schedule_change_request_id: scheduleChangeRequestIdA,
    ...conflict,
  }))
  const calls = []
  const conflictUpdateFilters = []
  let validationValues = []
  let validationQuery
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('?')
      if (isBookingSettingsQuery(sql)) return [configuredBookingSettings]
      if (sql.includes('pg_advisory_xact_lock')) {
        calls.push('lock')
        return []
      }
      if (sql.includes('SELECT ancestor.id AS session_id, ancestor.status')) {
        return ancestors
          .filter(({ status }) => ['scheduled', 'awaiting_consultant', 'awaiting_student'].includes(status))
          .map(({ id, status }) => ({ session_id: id, status }))
      }
      if (sql.includes('source.status AS session_status')) {
        return conflicts.map((conflict) => ({
          ...conflict,
          session_status: sessions.get(conflict.session_id)?.status,
          schedule_change_request_status: scheduleChangeRequests.find(
            ({ id }) => id === conflict.schedule_change_request_id,
          )?.status,
          schedule_change_consultant_id: consultantId,
          lineage_original_session_id: ancestors.find(
            ({ rescheduled_from }) => rescheduled_from === null,
          )?.id,
        }))
      }
      if (sql.includes('FROM public.consultant_schedule_change_requests AS request')) {
        return scheduleChangeRequests.filter(
          ({ status }) => status === 'approved_pending_resolution',
        )
      }
      if (sql.includes('AS schedule_conflict_expected')) {
        return [{ schedule_conflict_expected: expectedScheduleConflict }]
      }
      if (sql.includes('pg_timezone_names')) return [{ valid: true }]
      if (sql.includes('AS valid')) {
        validationValues = values
        validationQuery = sql
        return [{ valid: slotValid }]
      }
      if (sql.includes('s.duration_minutes')) {
        const row = sessions.get(values[0])
        return row ? [{ ...row }] : []
      }
      if (sql.includes('SELECT consultation_request_id')) {
        return [{ consultation_request_id: requestId }]
      }
      return []
    },
    async $executeRaw() {
      calls.push('refresh-request')
      return 1
    },
    consultationSessions: {
      async findUnique() {
        return { assigned_consultant_id: consultantId }
      },
      async findFirst() {
        return { ...candidate }
      },
      async updateMany({ where, data }) {
        calls.push(`session:${where.id}:${data.status}`)
        const row = sessions.get(where.id)
        if (!row) return { count: 0 }
        if (where.status === 'awaiting_consultant' && row.status !== 'awaiting_consultant') {
          return { count: 0 }
        }
        if (where.status?.in && !where.status.in.includes(row.status)) return { count: 0 }
        row.status = data.status
        if (data.status === 'rescheduled') {
          for (const conflict of conflicts) {
            if (conflict.session_id === row.id && conflict.status === 'needs_replacement') {
              conflict.status = 'resolved'
            }
          }
        }
        return { count: 1 }
      },
    },
    consultantProfiles: {
      async findUnique() { return { active: true } },
    },
    consultationRequests: {
      async findUnique() {
        return { id: requestId, user_id: studentId, subjects: [] }
      },
    },
    consultationRequestSubjects: {
      async findMany() { return [{ subject_id: subjectId }] },
    },
    consultationScheduleConflicts: {
      async updateMany({ where, data }) {
        conflictUpdateFilters.push(where)
        calls.push(`conflict:${where.session_id ?? where.id}:${data.status}:${data.resolution}`)
        let count = 0
        for (const conflict of conflicts) {
          const matches = (!where.id || conflict.id === where.id)
            && (!where.session_id || conflict.session_id === where.session_id)
            && (!where.original_session_id
              || conflict.original_session_id === where.original_session_id)
            && (!where.schedule_change_request_id
              || conflict.schedule_change_request_id === where.schedule_change_request_id)
            && conflict.status === where.status
          if (matches) {
            Object.assign(conflict, data)
            count += 1
          }
        }
        return { count }
      },
    },
    consultationSessionEvents: {
      async create({ data }) {
        calls.push(`event:${data.event_type}:${data.new_status}`)
        if (failSessionEvent) throw new Error('session event write failed')
      },
    },
    inAppNotifications: {
      async createMany() {
        calls.push('notification')
        return { count: 1 }
      },
    },
  }
  const prisma = {
    async $transaction(callback) {
      const originalStatuses = new Map([...sessions].map(([id, row]) => [id, row.status]))
      const originalConflictStatuses = conflicts.map(({ status }) => status)
      try {
        return await callback(transaction)
      } catch (error) {
        for (const [id, status] of originalStatuses) sessions.get(id).status = status
        conflicts.forEach((conflict, index) => {
          conflict.status = originalConflictStatuses[index]
        })
        throw error
      }
    },
  }

  return {
    candidate,
    calls,
    conflicts,
    conflictUpdateFilters,
    getValidationValues: () => validationValues,
    getValidationQuery: () => validationQuery,
    repository: new ConsultationsRepository(prisma),
    ancestors,
    sessions,
    sourceId,
  }
}

test('counterproposal acceptance replaces the original booking and resolves its conflict', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      schedule_change_request_id: scheduleChangeRequestIdA,
      status: 'needs_replacement',
    }, {
      id: '00000000-0000-4000-8000-00000000000e',
      session_id: counterproposalSourceId,
      schedule_change_request_id: scheduleChangeRequestIdB,
      status: 'cancelled',
    }],
    scheduleChangeRequests: [{
      id: scheduleChangeRequestIdA,
      status: 'approved_pending_resolution',
    }, {
      id: scheduleChangeRequestIdB,
      status: 'rejected',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.equal(result.session.status, 'scheduled')
  assert.equal(harness.candidate.status, 'scheduled')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'rescheduled')
  const acceptedConflict = harness.conflicts.find(
    ({ id }) => id === '00000000-0000-4000-8000-000000000007',
  )
  const unrelatedConflict = harness.conflicts.find(
    ({ id }) => id === '00000000-0000-4000-8000-00000000000e',
  )
  assert.equal(acceptedConflict.status, 'resolved')
  assert.equal(acceptedConflict.resolution, 'replacement_accepted')
  assert.equal(acceptedConflict.schedule_change_request_id, scheduleChangeRequestIdA)
  assert.equal(acceptedConflict.original_session_id, harness.sourceId)
  assert.equal(unrelatedConflict.status, 'cancelled')
  assert.equal(unrelatedConflict.schedule_change_request_id, scheduleChangeRequestIdB)
  assert.deepEqual(harness.conflictUpdateFilters, [{
    id: acceptedConflict.id,
    session_id: harness.sourceId,
    original_session_id: harness.sourceId,
    schedule_change_request_id: scheduleChangeRequestIdA,
    status: 'needs_replacement',
  }])
  assert.equal(stagedScheduleMode(harness.getValidationQuery(), harness.getValidationValues()), true)
  assert.ok(harness.calls.includes(`session:${harness.sourceId}:rescheduled`))
  assert.ok(harness.calls.includes(
    `conflict:${harness.conflicts[0].id}:resolved:replacement_accepted`,
  ))
  assert.ok(harness.calls.includes(`event:rescheduled:rescheduled`))
  assert.ok(harness.getValidationValues().some((value) => (
    Array.isArray(value) && value.includes(harness.sourceId)
  )))
  assert.equal(
    stagedScheduleMode(harness.getValidationQuery(), harness.getValidationValues()),
    false,
  )
})

test('ordinary counterproposal acceptance retires its active ancestor without a conflict row', async () => {
  const harness = counterproposalAcceptanceHarness({ conflictStatus: null })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.equal(result.session.status, 'scheduled')
  assert.equal(harness.candidate.status, 'scheduled')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'rescheduled')
  assert.equal(harness.conflicts.length, 0)
  assert.equal(stagedScheduleMode(harness.getValidationQuery(), harness.getValidationValues()), false)
  assert.ok(harness.getValidationValues().some((value) => (
    Array.isArray(value) && value.includes(harness.sourceId)
  )))
  assert.ok(harness.calls.includes(`event:rescheduled:rescheduled`))
})

test('counterproposal acceptance rejects a missing conflict row when the active source violates the staged schedule', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictStatus: null,
    expectedScheduleConflict: true,
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'scheduled')
  assert.equal(harness.calls.some((call) => call === `session:${sessionId}:scheduled`), false)
})

test('counterproposal acceptance rejects duplicate unresolved conflicts on the same source', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      status: 'needs_replacement',
    }, {
      id: '00000000-0000-4000-8000-00000000000b',
      session_id: counterproposalSourceId,
      status: 'needs_replacement',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
  assert.deepEqual(harness.conflicts.map(({ status }) => status), [
    'needs_replacement',
    'needs_replacement',
  ])
  assert.equal(harness.conflictUpdateFilters.length, 0)
  assert.equal(harness.calls.some((call) => call.startsWith('event:')), false)
  assert.equal(harness.calls.includes('notification'), false)
})

test('counterproposal acceptance rejects a conflict for request B when request A is staged', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      schedule_change_request_id: scheduleChangeRequestIdB,
      status: 'needs_replacement',
    }],
    scheduleChangeRequests: [{
      id: scheduleChangeRequestIdA,
      status: 'approved_pending_resolution',
    }, {
      id: scheduleChangeRequestIdB,
      status: 'rejected',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.conflicts[0].schedule_change_request_id, scheduleChangeRequestIdB)
  assert.equal(harness.conflicts[0].original_session_id, counterproposalSourceId)
  assert.equal(harness.conflicts[0].status, 'needs_replacement')
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
  assert.equal(harness.conflictUpdateFilters.length, 0)
  assert.equal(harness.calls.some((call) => call.startsWith('event:')), false)
  assert.equal(harness.calls.includes('notification'), false)
})

test('counterproposal acceptance rejects unresolved conflicts for different requests as ambiguous', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      schedule_change_request_id: scheduleChangeRequestIdA,
      status: 'needs_replacement',
    }, {
      id: '00000000-0000-4000-8000-00000000000b',
      session_id: counterproposalSourceId,
      schedule_change_request_id: scheduleChangeRequestIdB,
      status: 'needs_replacement',
    }],
    scheduleChangeRequests: [{
      id: scheduleChangeRequestIdA,
      status: 'approved_pending_resolution',
    }, {
      id: scheduleChangeRequestIdB,
      status: 'rejected',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.deepEqual(
    harness.conflicts.map(({ schedule_change_request_id, status }) => ({
      schedule_change_request_id,
      status,
    })),
    [
      { schedule_change_request_id: scheduleChangeRequestIdA, status: 'needs_replacement' },
      { schedule_change_request_id: scheduleChangeRequestIdB, status: 'needs_replacement' },
    ],
  )
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
  assert.equal(harness.conflictUpdateFilters.length, 0)
  assert.equal(harness.calls.some((call) => call.startsWith('event:')), false)
  assert.equal(harness.calls.includes('notification'), false)
})

test('counterproposal acceptance rejects conflicts whose request is not approved and staged', async (context) => {
  for (const status of ['pending_admin', 'rejected', 'activated']) {
    await context.test(status, async () => {
      const harness = counterproposalAcceptanceHarness({
        conflictRecords: [{
          id: '00000000-0000-4000-8000-000000000007',
          session_id: counterproposalSourceId,
          schedule_change_request_id: scheduleChangeRequestIdA,
          status: 'needs_replacement',
        }],
        scheduleChangeRequests: [{ id: scheduleChangeRequestIdA, status }],
      })

      const result = await harness.repository.consultantDecision(
        consultantId,
        sessionId,
        { decision: 'accept' },
      )

      assert.deepEqual(result, { conflict: true })
      assert.equal(harness.conflicts[0].schedule_change_request_id, scheduleChangeRequestIdA)
      assert.equal(harness.conflicts[0].status, 'needs_replacement')
      assert.equal(harness.candidate.status, 'awaiting_consultant')
      assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
      assert.equal(harness.conflictUpdateFilters.length, 0)
      assert.equal(harness.calls.some((call) => call.startsWith('event:')), false)
      assert.equal(harness.calls.includes('notification'), false)
    })
  }
})

test('counterproposal acceptance rejects conflicts on different active source bookings safely', async () => {
  const rootId = '00000000-0000-4000-8000-000000000008'
  const harness = counterproposalAcceptanceHarness({
    history: [{
      id: '00000000-0000-4000-8000-000000000005',
      rescheduled_from: counterproposalSourceId,
      status: 'declined',
    }, {
      id: counterproposalSourceId,
      rescheduled_from: rootId,
      status: 'scheduled',
    }, {
      id: rootId,
      rescheduled_from: null,
      status: 'scheduled',
    }],
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      status: 'needs_replacement',
    }, {
      id: '00000000-0000-4000-8000-00000000000b',
      session_id: rootId,
      status: 'needs_replacement',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
  assert.equal(harness.sessions.get(rootId).status, 'scheduled')
  assert.deepEqual(
    harness.conflicts.map(({ status }) => status),
    ['needs_replacement', 'needs_replacement'],
  )
  assert.equal(harness.calls.some((call) => call.endsWith(':rescheduled')), false)
})

test('resolved historical conflict does not block acceptance with an unresolved conflict', async () => {
  const harness = counterproposalAcceptanceHarness({
    conflictRecords: [{
      id: '00000000-0000-4000-8000-000000000007',
      session_id: counterproposalSourceId,
      status: 'resolved',
    }, {
      id: '00000000-0000-4000-8000-00000000000b',
      session_id: counterproposalSourceId,
      status: 'needs_replacement',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.equal(result.session.status, 'scheduled')
  assert.equal(harness.candidate.status, 'scheduled')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'rescheduled')
  assert.deepEqual(
    harness.conflicts.map(({ status }) => status),
    ['resolved', 'resolved'],
  )
})

test('counterproposal acceptance replaces an active rescheduled descendant, not its root', async () => {
  const rootId = '00000000-0000-4000-8000-000000000008'
  const offerId = '00000000-0000-4000-8000-000000000009'
  const harness = counterproposalAcceptanceHarness({
    history: [{
      id: offerId,
      rescheduled_from: counterproposalSourceId,
      status: 'declined',
    }, {
      id: counterproposalSourceId,
      rescheduled_from: rootId,
      status: 'scheduled',
    }, {
      id: rootId,
      rescheduled_from: null,
      status: 'rescheduled',
    }],
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.equal(result.session.status, 'scheduled')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'rescheduled')
  assert.equal(harness.sessions.get(rootId).status, 'rescheduled')
  assert.equal(harness.sessions.get(offerId).status, 'declined')
  assert.equal(harness.conflicts[0].session_id, counterproposalSourceId)
  assert.equal(harness.conflicts[0].status, 'resolved')
})

test('counterproposal acceptance preserves every earlier link in a multi-step reschedule chain', async () => {
  const rootId = '00000000-0000-4000-8000-000000000008'
  const firstReplacementId = '00000000-0000-4000-8000-000000000009'
  const offerId = '00000000-0000-4000-8000-00000000000a'
  const harness = counterproposalAcceptanceHarness({
    history: [{
      id: offerId,
      rescheduled_from: counterproposalSourceId,
      status: 'declined',
    }, {
      id: counterproposalSourceId,
      rescheduled_from: firstReplacementId,
      status: 'scheduled',
    }, {
      id: firstReplacementId,
      rescheduled_from: rootId,
      status: 'rescheduled',
    }, {
      id: rootId,
      rescheduled_from: null,
      status: 'rescheduled',
    }],
  })
  const historyBefore = harness.ancestors.map(({ id, rescheduled_from }) => ({ id, rescheduled_from }))

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.equal(result.session.status, 'scheduled')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'rescheduled')
  assert.deepEqual(
    harness.ancestors.map(({ id, rescheduled_from }) => ({ id, rescheduled_from })),
    historyBefore,
  )
  assert.equal(harness.sessions.get(firstReplacementId).status, 'rescheduled')
  assert.equal(harness.sessions.get(rootId).status, 'rescheduled')
})

test('counterproposal acceptance rejects a conflict attached to a different inactive booking', async () => {
  const staleAncestorId = '00000000-0000-4000-8000-000000000008'
  const harness = counterproposalAcceptanceHarness({
    history: [{
      id: '00000000-0000-4000-8000-000000000005',
      rescheduled_from: counterproposalSourceId,
      status: 'declined',
    }, {
      id: counterproposalSourceId,
      rescheduled_from: staleAncestorId,
      status: 'scheduled',
    }, {
      id: staleAncestorId,
      rescheduled_from: null,
      status: 'rescheduled',
    }],
    conflictSessionId: staleAncestorId,
  })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(counterproposalSourceId).status, 'scheduled')
  assert.equal(harness.sessions.get(staleAncestorId).status, 'rescheduled')
  assert.equal(harness.conflicts[0].status, 'needs_replacement')
})

test('counterproposal acceptance rejects an already-resolved conflict without changing bookings', async () => {
  const harness = counterproposalAcceptanceHarness({ conflictStatus: 'resolved' })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { conflict: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'scheduled')
  assert.equal(harness.conflicts[0].status, 'resolved')
})

test('consultant counterproposal acceptance preserves the original when slot revalidation fails', async () => {
  const harness = counterproposalAcceptanceHarness({ slotValid: false })

  const result = await harness.repository.consultantDecision(
    consultantId,
    sessionId,
    { decision: 'accept' },
  )

  assert.deepEqual(result, { unavailable: true })
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'scheduled')
  assert.equal(harness.conflicts[0].status, 'needs_replacement')
})

test('consultant counterproposal acceptance rejects a duplicate response', async () => {
  const harness = counterproposalAcceptanceHarness()
  const decision = { decision: 'accept' }

  const accepted = await harness.repository.consultantDecision(consultantId, sessionId, decision)
  const duplicate = await harness.repository.consultantDecision(consultantId, sessionId, decision)

  assert.equal(accepted.session.status, 'scheduled')
  assert.deepEqual(duplicate, { conflict: true })
  assert.equal(harness.candidate.status, 'scheduled')
  assert.equal(harness.sessions.get(harness.sourceId).status, 'rescheduled')
})

test('counterproposal acceptance transaction failure preserves the original booking', async () => {
  const harness = counterproposalAcceptanceHarness({ failSessionEvent: true })

  await assert.rejects(
    harness.repository.consultantDecision(
      consultantId,
      sessionId,
      { decision: 'accept' },
    ),
    /session event write failed/,
  )

  assert.equal(harness.sessions.get(harness.sourceId).status, 'scheduled')
  assert.equal(harness.candidate.status, 'awaiting_consultant')
  assert.equal(harness.conflicts[0].status, 'needs_replacement')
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

test('schedule-conflict offer respects FIFO by original booking timestamp', async () => {
  const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000)
  const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000)
  const sourceCreatedAt = new Date(Date.now() - 60 * 60 * 1000)
  const sourceOriginalBookingAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
  const earlierOriginalBookingAt = new Date(sourceOriginalBookingAt.getTime() - 60 * 60 * 1000)
  let created = false
  const conflict = {
    id: '00000000-0000-4000-8000-000000000007',
    session_id: sessionId,
    consultant_id: consultantId,
    status: 'needs_replacement',
    original_booking_at: sourceOriginalBookingAt,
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
          original_booking_at: earlierOriginalBookingAt,
          session: { created_at: new Date(sourceCreatedAt.getTime() + 1000) },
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

test('schedule-conflict replacement validation applies the staged schedule', async () => {
  const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000)
  const conflict = {
    id: '00000000-0000-4000-8000-000000000007',
    session_id: sessionId,
    consultant_id: consultantId,
    status: 'needs_replacement',
    original_booking_at: new Date(Date.now() - 24 * 60 * 60 * 1000),
  }
  let validationQuery = ''
  let validationValues = []
  let created = false
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('')
      if (sql.includes('SELECT now() AS now')) return [{ now: new Date() }]
      if (sql.includes('WITH RECURSIVE chain')) return []
      if (sql.includes('consultation_effective_schedule_time_zones')) {
        validationQuery = sql
        validationValues = values
        return [{ valid: false }]
      }
      if (sql.includes('consultation_booking_settings')) {
        return [{
          singleton: true,
          booking_window_days: 30,
          minimum_notice: '12 hours',
          break_minutes: 15,
        }]
      }
      if (sql.includes('pg_timezone_names')) return [{ valid: true }]
      return []
    },
    consultationScheduleConflicts: {
      async findUnique() { return conflict },
      async findMany() { return [] },
    },
    consultationSessions: {
      async findUnique() {
        return {
          id: sessionId,
          consultation_request_id: requestId,
          status: 'scheduled',
          starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }
      },
      async create() {
        created = true
        return { id: '00000000-0000-4000-8000-000000000008' }
      },
    },
    consultationScheduleConflictPreferences: {
      async findUnique() {
        return {
          willing: true,
          availability: [{
            starts_at: new Date(startsAt.getTime() - 15 * 60 * 1000).toISOString(),
            ends_at: new Date(startsAt.getTime() + 75 * 60 * 1000).toISOString(),
          }],
        }
      },
    },
    consultationRequestSubjects: {
      async findMany() { return [{ subject_id: subjectId }] },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.resolveScheduleConflict(consultantId, conflict.id, {
    starts_at: startsAt,
    ends_at: new Date(startsAt.getTime() + 60 * 60 * 1000),
    time_zone: 'UTC',
  })

  assert.deepEqual(result, { unavailable: true })
  assert.equal(validationQuery.includes('consultation_effective_schedule_time_zones'), true)
  assert.equal(validationValues.includes(true), true)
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

test('student can decline a schedule-conflict offer without proposing another slot', async () => {
  const sourceId = '00000000-0000-4000-8000-000000000010'
  const conflict = {
    id: '00000000-0000-4000-8000-000000000011',
    session_id: sourceId,
    consultant_id: consultantId,
    schedule_change_request_id: '00000000-0000-4000-8000-000000000012',
    status: 'needs_replacement',
  }
  const sessions = new Map([
    [sourceId, {
      id: sourceId,
      consultation_request_id: requestId,
      assigned_consultant_id: consultantId,
      status: 'scheduled',
      starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      reschedule_offer_expires_at: null,
    }],
    [sessionId, {
      id: sessionId,
      consultation_request_id: requestId,
      assigned_consultant_id: consultantId,
      starts_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
      ends_at: new Date(Date.now() + 49 * 60 * 60 * 1000),
      time_zone: 'UTC',
      status: 'awaiting_student',
      rescheduled_from: sourceId,
      reschedule_offer_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }],
  ])
  const events = []
  const conflictUpdates = []
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('')
      if (sql.includes('WITH RECURSIVE lineage(session_id')) return [conflict]
      if (sql.includes('FROM public.consultation_sessions AS s')) {
        return [sessions.get(values[0])]
      }
      if (sql.includes('SELECT consultation_request_id')) {
        return [{ consultation_request_id: requestId }]
      }
      return []
    },
    async $executeRaw() { return 1 },
    consultationSessions: {
      async findUnique({ select }) {
        if (Object.keys(select).length === 1) return { assigned_consultant_id: consultantId }
        return sessions.get(sessionId)
      },
      async updateMany({ where, data }) {
        const row = sessions.get(where.id)
        if (!row) return { count: 0 }
        if (where.status === 'awaiting_student' && row.status !== 'awaiting_student') {
          return { count: 0 }
        }
        row.status = data.status
        return { count: 1 }
      },
    },
    consultationRequests: {
      async findFirst() { return { id: requestId } },
    },
    consultationScheduleConflicts: {
      async findUnique() { return conflict },
      async updateMany({ where, data }) {
        conflictUpdates.push({ where, data })
        if (where.id === conflict.id && conflict.status === where.status) {
          Object.assign(conflict, data)
          return { count: 1 }
        }
        return { count: 0 }
      },
    },
    consultationSessionEvents: {
      async create({ data }) { events.push(data) },
    },
    inAppNotifications: {
      async createMany() { return { count: 1 } },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.respondToReschedule(studentId, sessionId, { accept: false })

  assert.deepEqual(result, { declined: true })
  assert.equal(sessions.get(sessionId).status, 'declined')
  assert.equal(sessions.get(sourceId).status, 'cancelled')
  assert.equal(conflict.status, 'cancelled')
  assert.equal(conflict.resolution, 'student_declined')
  assert.equal(events.some(({ new_status }) => new_status === 'cancelled'), true)
  assert.equal(conflictUpdates.some(({ data }) => data.resolution === 'student_declined'), true)
  assert.deepEqual(
    await repository.resolveScheduleConflict(consultantId, conflict.id, {}),
    { conflict: true },
  )
})

test('expired schedule-conflict offers close the appointment and cannot be re-offered', async () => {
  const sourceId = '00000000-0000-4000-8000-000000000010'
  const conflict = {
    id: '00000000-0000-4000-8000-000000000011',
    session_id: sourceId,
    consultant_id: consultantId,
    schedule_change_request_id: '00000000-0000-4000-8000-000000000012',
    status: 'needs_replacement',
  }
  const sessions = new Map([
    [sourceId, {
      id: sourceId,
      consultation_request_id: requestId,
      assigned_consultant_id: consultantId,
      status: 'scheduled',
      starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }],
    [sessionId, {
      id: sessionId,
      consultation_request_id: requestId,
      assigned_consultant_id: consultantId,
      starts_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
      ends_at: new Date(Date.now() + 49 * 60 * 60 * 1000),
      time_zone: 'UTC',
      status: 'awaiting_student',
      rescheduled_from: sourceId,
      reschedule_offer_expires_at: new Date(Date.now() - 1000),
    }],
  ])
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join('')
      if (sql.includes('WITH RECURSIVE lineage(session_id')) return [conflict]
      if (sql.includes('FROM public.consultation_sessions AS s')) {
        return [sessions.get(values[0])]
      }
      if (sql.includes('SELECT consultation_request_id')) {
        return [{ consultation_request_id: requestId }]
      }
      return []
    },
    async $executeRaw() { return 1 },
    consultationSessions: {
      async findUnique({ select }) {
        if (Object.keys(select).length === 1) return { assigned_consultant_id: consultantId }
        return sessions.get(sessionId)
      },
      async updateMany({ where, data }) {
        const row = sessions.get(where.id)
        if (!row) return { count: 0 }
        if (where.status === 'awaiting_student' && row.status !== 'awaiting_student') {
          return { count: 0 }
        }
        row.status = data.status
        return { count: 1 }
      },
    },
    consultationRequests: {
      async findFirst() { return { id: requestId } },
    },
    consultationScheduleConflicts: {
      async findUnique() { return conflict },
      async updateMany({ where, data }) {
        if (where.id === conflict.id && conflict.status === where.status) {
          Object.assign(conflict, data)
          return { count: 1 }
        }
        return { count: 0 }
      },
    },
    consultationSessionEvents: {
      async create() {},
    },
    inAppNotifications: {
      async createMany() { return { count: 1 } },
    },
  }
  const repository = new ConsultationsRepository({
    async $transaction(callback) { return callback(transaction) },
  })

  const result = await repository.respondToReschedule(studentId, sessionId, { accept: true })

  assert.deepEqual(result, { expired: true })
  assert.equal(sessions.get(sessionId).status, 'declined')
  assert.equal(sessions.get(sourceId).status, 'cancelled')
  assert.equal(conflict.status, 'cancelled')
  assert.equal(conflict.resolution, 'offer_expired')
  assert.deepEqual(
    await repository.resolveScheduleConflict(consultantId, conflict.id, {}),
    { conflict: true },
  )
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

test('availability HTTP routes enforce student access and return endpoint-specific response envelopes', async () => {
  const availability = [{ starts_at: '2027-01-01T10:00:00.000Z', duration_minutes: 60 }]
  const dates = ['2027-01-01', '2027-01-02']
  const { app, calls } = createAvailabilityTestApp({ availability, dates })
  const baseQuery = new URLSearchParams({
    subject_ids: subjectId,
    from: '2027-01-01T00:00:00Z',
    through: '2027-01-02T00:00:00Z',
  })
  const endpoints = [
    { name: 'slots', path: '/api/consultations/availability', body: { availability } },
    { name: 'dates', path: '/api/consultations/availability/dates', body: { dates } },
  ]

  await withServer(app, async (baseUrl) => {
    for (const endpoint of endpoints) {
      const url = `${baseUrl}${endpoint.path}?${baseQuery}`
      const unauthenticated = await fetch(url)
      assert.equal(unauthenticated.status, 401, `${endpoint.name} must require authentication`)

      const consultant = await fetch(url, { headers: authenticatedHeaders('consultant') })
      assert.equal(consultant.status, 403, `${endpoint.name} must require a student`)

      const student = await fetch(url, { headers: authenticatedHeaders('student') })
      assert.equal(student.status, 200)
      assert.deepEqual(await student.json(), endpoint.body)
    }
  })

  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['slots', 'dates'])
  assert.deepEqual(calls[0].query, {
    subjectIds: [subjectId],
    from: new Date('2027-01-01T00:00:00Z'),
    through: new Date('2027-01-02T00:00:00Z'),
    durationMinutes: 60,
  })
})

test('empty availability HTTP responses preserve the slot and date envelope shapes', async () => {
  const { app, calls } = createAvailabilityTestApp()
  const query = 'subject_ids=sat-math&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z'

  await withServer(app, async (baseUrl) => {
    const slots = await fetch(`${baseUrl}/api/consultations/availability?${query}`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(slots.status, 200)
    assert.deepEqual(await slots.json(), { availability: [] })

    const dates = await fetch(`${baseUrl}/api/consultations/availability/dates?${query}`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(dates.status, 200)
    assert.deepEqual(await dates.json(), { dates: [] })
  })

  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['slots', 'dates'])
})

test('availability routes reject invalid query parameters before calling the service', async () => {
  const { app, calls } = createAvailabilityTestApp()
  const base = {
    subject_ids: subjectId,
    from: '2027-01-01T00:00:00Z',
    through: '2027-01-02T00:00:00Z',
  }
  const invalidCases = [
    { name: 'missing subject_ids', remove: ['subject_ids'] },
    { name: 'empty subject_ids', values: { subject_ids: '' } },
    { name: 'duplicate subject_ids', values: { subject_ids: `${subjectId},${subjectId}` } },
    { name: 'subject_ids longer than the accepted limit', values: { subject_ids: 'x'.repeat(65) } },
    { name: 'missing from', remove: ['from'] },
    { name: 'missing through', remove: ['through'] },
    { name: 'invalid from timestamp', values: { from: 'not-a-timestamp' } },
    { name: 'timestamp without timezone offset', values: { from: '2027-01-01T00:00:00' } },
    { name: 'through equal to from', values: { through: '2027-01-01T00:00:00Z' } },
    { name: 'through earlier than from', values: { through: '2026-12-31T23:59:59Z' } },
  ]
  const endpoints = [
    '/api/consultations/availability',
    '/api/consultations/availability/dates',
  ]

  await withServer(app, async (baseUrl) => {
    for (const endpoint of endpoints) {
      for (const invalidCase of invalidCases) {
        const query = new URLSearchParams({ ...base, ...invalidCase.values })
        for (const key of invalidCase.remove || []) query.delete(key)
        const response = await fetch(`${baseUrl}${endpoint}?${query}`, {
          headers: authenticatedHeaders('student'),
        })

        assert.equal(response.status, 400, `${endpoint}: ${invalidCase.name}`)
        const body = await response.json()
        assert.equal(body.error, 'Invalid request.')
        assert.ok(Array.isArray(body.details), `${endpoint}: ${invalidCase.name} should include validation details`)
      }
    }
  })

  assert.equal(calls.length, 0)
})

test('availability HTTP routes enforce the booking duration allowlist', async () => {
  const { app, calls } = createAvailabilityTestApp()
  const endpoints = [
    '/api/consultations/availability',
    '/api/consultations/availability/dates',
  ]

  await withServer(app, async (baseUrl) => {
    for (const endpoint of endpoints) {
      for (const duration of bookingDurations) {
        const query = new URLSearchParams({
          subject_ids: subjectId,
          from: '2027-01-01T00:00:00Z',
          through: '2027-01-02T00:00:00Z',
          duration_minutes: String(duration),
        })
        const response = await fetch(`${baseUrl}${endpoint}?${query}`, {
          headers: authenticatedHeaders('student'),
        })
        assert.equal(response.status, 200, `${endpoint} should accept ${duration} minutes`)
      }

      for (const duration of [0, 75, 180]) {
        const query = new URLSearchParams({
          subject_ids: subjectId,
          from: '2027-01-01T00:00:00Z',
          through: '2027-01-02T00:00:00Z',
          duration_minutes: String(duration),
        })
        const response = await fetch(`${baseUrl}${endpoint}?${query}`, {
          headers: authenticatedHeaders('student'),
        })
        assert.equal(response.status, 400, `${endpoint} should reject ${duration} minutes`)
        assert.equal((await response.json()).error, 'Invalid request.')
      }
    }
  })

  assert.deepEqual(calls.map(({ query }) => query.durationMinutes), [
    ...bookingDurations,
    ...bookingDurations,
  ])
})

test('availability routes pass through unrecognized subject strings instead of validating catalog membership', async () => {
  const { app, calls } = createAvailabilityTestApp()
  const endpoints = [
    '/api/consultations/availability',
    '/api/consultations/availability/dates',
  ]

  await withServer(app, async (baseUrl) => {
    for (const endpoint of endpoints) {
      for (const selectedSubject of ['???', 'not-in-the-subject-catalog']) {
        const query = new URLSearchParams({
          subject_ids: selectedSubject,
          from: '2027-01-01T00:00:00Z',
          through: '2027-01-02T00:00:00Z',
        })
        const response = await fetch(`${baseUrl}${endpoint}?${query}`, {
          headers: authenticatedHeaders('student'),
        })

        assert.equal(response.status, 200)
        assert.deepEqual(await response.json(), endpoint.endsWith('/dates') ? { dates: [] } : { availability: [] })
      }
    }
  })

  assert.deepEqual(calls.map(({ query }) => query.subjectIds), [['???'], ['not-in-the-subject-catalog'], ['???'], ['not-in-the-subject-catalog']])
})

test('availability HTTP routes accept exactly 31 days and reject longer ranges', async () => {
  const { app, calls } = createAvailabilityTestApp()
  const endpoints = [
    '/api/consultations/availability',
    '/api/consultations/availability/dates',
  ]
  const from = new Date('2027-01-01T00:00:00.000Z')
  const throughAtLimit = new Date(from.getTime() + 31 * 24 * 60 * 60 * 1000)
  const beyondLimit = new Date(throughAtLimit.getTime() + 1)

  await withServer(app, async (baseUrl) => {
    for (const endpoint of endpoints) {
      const boundaryQuery = new URLSearchParams({
        subject_ids: subjectId,
        from: from.toISOString(),
        through: throughAtLimit.toISOString(),
      })
      const boundary = await fetch(`${baseUrl}${endpoint}?${boundaryQuery}`, {
        headers: authenticatedHeaders('student'),
      })
      assert.equal(boundary.status, 200, `${endpoint} should accept exactly 31 days`)
      assert.deepEqual(await boundary.json(), endpoint.endsWith('/dates') ? { dates: [] } : { availability: [] })

      const excessiveQuery = new URLSearchParams({
        subject_ids: subjectId,
        from: from.toISOString(),
        through: beyondLimit.toISOString(),
      })
      const excessive = await fetch(`${baseUrl}${endpoint}?${excessiveQuery}`, {
        headers: authenticatedHeaders('student'),
      })
      assert.equal(excessive.status, 400, `${endpoint} should reject ranges longer than 31 days`)
      assert.deepEqual(await excessive.json(), { error: 'Availability ranges cannot exceed 31 days.' })
    }
  })

  assert.equal(calls.length, 2, 'only the two boundary-length requests should reach the repository')
  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['slots', 'dates'])
})

test('consultation routes expose the subject catalog and protect private and student-only operations', async () => {
  const service = {
    async listSubjects() {
      return [{ id: subjectId, name: 'SAT Math' }]
    },
    async listAvailability() {
      return []
    },
    async listAvailabilityDates() {
      return ['2027-01-01']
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

    const unauthenticatedAvailabilityDates = await fetch(
      `${baseUrl}/api/consultations/availability/dates?subject_ids=${subjectId}&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z`,
    )
    assert.equal(unauthenticatedAvailabilityDates.status, 401)

    const consultantAvailabilityDates = await fetch(
      `${baseUrl}/api/consultations/availability/dates?subject_ids=${subjectId}&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z`,
      { headers: authenticatedHeaders('consultant') },
    )
    assert.equal(consultantAvailabilityDates.status, 403)

    const studentAvailabilityDates = await fetch(
      `${baseUrl}/api/consultations/availability/dates?subject_ids=${subjectId}&from=2027-01-01T00%3A00%3A00Z&through=2027-01-02T00%3A00%3A00Z`,
      { headers: authenticatedHeaders('student') },
    )
    assert.equal(studentAvailabilityDates.status, 200)
    assert.deepEqual(await studentAvailabilityDates.json(), { dates: ['2027-01-01'] })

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
