import assert from 'node:assert/strict'
import test from 'node:test'
import ConsultationReminderWorker from '../src/modules/consultations/consultation-reminder-worker.js'
import ConsultationsRepository, {
  lockConsultants,
} from '../src/modules/consultations/consultations.repository.js'
import SmtpReminderEmailProvider from '../src/modules/consultations/smtp-reminder-email-provider.js'

const consultantId = '00000000-0000-4000-8000-000000000001'
const requestId = '00000000-0000-4000-8000-000000000002'
const offerId = '00000000-0000-4000-8000-000000000003'
const sourceId = '00000000-0000-4000-8000-000000000004'
const conflictId = '00000000-0000-4000-8000-000000000005'
const now = new Date('2030-01-01T00:00:00.000Z')
const futureDeadline = new Date('2030-01-03T00:00:00.000Z')

function sqlText(strings) {
  return strings.join('$parameter')
}

function makeClaim(overrides = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000006',
    session_id: offerId,
    reminder_type: 'email_24h',
    attempts: 1,
    deadline_at: futureDeadline,
    assigned_consultant_id: consultantId,
    ...overrides,
  }
}

function makeOfferRow(state) {
  return {
    id: state.job.id,
    session_id: state.job.session_id,
    reminder_type: state.job.reminder_type,
    job_status: state.job.status,
    attempts: state.job.attempts,
    deadline_at: state.job.deadline_at,
    session_status: state.sessionStatus,
    reschedule_offer_expires_at: state.offerDeadline,
    assigned_consultant_id: consultantId,
    request_id: requestId,
    recipient_user_id: '00000000-0000-4000-8000-000000000007',
    recipient_email: state.recipientEmail,
    worker_now: state.databaseNow,
  }
}

function makeWorkerDatabase({
  reminderType = 'email_24h',
  sessionStatus = 'awaiting_student',
  offerDeadline = futureDeadline,
  jobDeadline = futureDeadline,
  recipientEmail = 'student@example.test',
  attempts = 1,
} = {}) {
  const state = {
    job: {
      id: makeClaim().id,
      session_id: offerId,
      reminder_type: reminderType,
      status: 'processing',
      attempts,
      due_at: new Date('2030-01-02T00:00:00.000Z'),
      deadline_at: jobDeadline,
      claimed_at: now,
      sent_at: null,
      skipped_at: null,
      last_error: null,
    },
    sessionStatus,
    offerDeadline,
    recipientEmail,
    databaseNow: now,
    notifications: new Map(),
    notificationCalls: [],
    rawQueries: [],
    rawUpdates: [],
  }

  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = sqlText(strings)
      state.rawQueries.push({ sql, values })
      if (sql.includes('pg_advisory_xact_lock')) return []
      if (sql.includes('recipient.email AS recipient_email')) {
        if (state.job.status !== 'processing' || state.job.attempts !== values.at(-1)) return []
        return [makeOfferRow(state)]
      }
      if (sql.includes('SELECT deadline_at, attempts, clock_timestamp()')) {
        if (state.job.status !== 'processing' || state.job.attempts !== values.at(-1)) return []
        return [{
          deadline_at: state.job.deadline_at,
          attempts: state.job.attempts,
          worker_now: state.databaseNow,
        }]
      }
      if (sql.includes('WITH candidates AS')) return []
      return []
    },
    async $executeRaw(strings, ...values) {
      const sql = sqlText(strings)
      state.rawUpdates.push({ sql, values })
      if (sql.includes('SET status = \'sent\'')) {
        if (state.job.status !== 'processing' || state.job.attempts !== values.at(-1)) return 0
        state.job.status = 'sent'
        state.job.sent_at = state.databaseNow
        state.job.claimed_at = null
        state.job.last_error = null
        return 1
      }
      if (sql.includes('SET status = \'pending\'')) {
        if (state.job.status !== 'processing' || state.job.attempts !== values.at(-1)) return 0
        state.job.status = 'pending'
        state.job.due_at = values[0]
        state.job.claimed_at = null
        state.job.last_error = values[1]
        return 1
      }
      if (sql.includes('SET status = \'skipped\'') && sql.includes('WHERE id =')) {
        if (state.job.status !== 'processing' || state.job.attempts !== values.at(-1)) return 0
        state.job.status = 'skipped'
        state.job.skipped_at = state.databaseNow
        state.job.claimed_at = null
        state.job.last_error = values[0]
        return 1
      }
      return 0
    },
    inAppNotifications: {
      async createMany({ data, skipDuplicates }) {
        state.notificationCalls.push({ data, skipDuplicates })
        for (const notification of data) {
          if (!state.notifications.has(notification.event_key)) {
            state.notifications.set(notification.event_key, notification)
          }
        }
        return { count: data.length }
      },
    },
  }

  const prisma = {
    async $transaction(callback) {
      return callback(transaction)
    },
    async $queryRaw(strings, ...values) {
      const sql = sqlText(strings)
      state.rawQueries.push({ sql, values })
      if (sql.includes('FROM public.consultation_sessions') && sql.includes('reschedule_offer_expires_at <= clock_timestamp()')) {
        return state.expiryOffers ?? []
      }
      if (sql.includes('WITH candidates AS')) return state.claimRows ?? []
      return []
    },
    async $executeRaw(strings, ...values) {
      return transaction.$executeRaw(strings, ...values)
    },
    inAppNotifications: transaction.inAppNotifications,
  }

  return { prisma, transaction, state }
}

function makeWorker(options = {}) {
  const database = makeWorkerDatabase(options.database)
  const logs = []
  const worker = new ConsultationReminderWorker({
    prisma: database.prisma,
    consultationsRepository: options.consultationsRepository ?? {
      async expireRescheduleOffer() { return false },
    },
    emailProvider: options.emailProvider ?? {
      async sendReminder() {},
    },
    logger: {
      info(message) { logs.push({ level: 'info', message }) },
      warn(message) { logs.push({ level: 'warn', message }) },
      error(message) { logs.push({ level: 'error', message }) },
    },
    random: options.random ?? (() => 0.5),
  })
  return { worker, ...database, logs }
}

test('email_24h sends only after rechecking the awaiting offer and records delivery', async () => {
  const sent = []
  const provider = new SmtpReminderEmailProvider({
    host: 'smtp.example.test',
    port: 587,
    secure: false,
    user: 'reminder-user',
    password: 'test-password',
    from: 'reminders@example.test',
  }, (transportOptions) => {
    assert.equal(transportOptions.host, 'smtp.example.test')
    return {
      async sendMail(message) {
        sent.push(message)
        return { accepted: [message.to] }
      },
    }
  })
  const { worker, state } = makeWorker({
    emailProvider: provider,
  })

  await worker.processClaim(makeClaim())

  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, 'student@example.test')
  assert.match(sent[0].text, /2030-01-03T00:00:00\.000Z/)
  assert.equal(sent[0].messageId, `<consultation-reminder-${makeClaim().id}@example.test>`)
  assert.equal(state.job.status, 'sent')
  assert.ok(state.job.sent_at)
  assert.ok(state.rawQueries.some(({ sql }) => (
    sql.includes("session.status AS session_status")
    && sql.includes("job.status = 'processing'")
    && sql.includes('reschedule_offer_expires_at')
  )))
})

test('transient email failure stores a bounded retry time and sanitized error', async () => {
  const error = Object.assign(new Error('private SMTP response'), {
    code: 'ETIMEDOUT',
    permanent: false,
  })
  const { worker, state } = makeWorker({
    emailProvider: { async sendReminder() { throw error } },
  })

  await worker.processClaim(makeClaim())

  assert.equal(state.job.status, 'pending')
  assert.equal(state.job.due_at.toISOString(), '2030-01-01T00:00:30.000Z')
  assert.equal(state.job.claimed_at, null)
  assert.match(state.job.last_error, /ETIMEDOUT/)
  assert.doesNotMatch(state.job.last_error, /private SMTP response/)
})

test('missing SMTP configuration records a retryable failure and never marks email sent', async () => {
  const provider = new SmtpReminderEmailProvider(null)
  const { worker, state } = makeWorker({ emailProvider: provider })

  await worker.processClaim(makeClaim())

  assert.equal(state.job.status, 'pending')
  assert.equal(state.job.sent_at, null)
  assert.match(state.job.last_error, /SMTP_NOT_CONFIGURED/)
})

test('in_app_40h creates one stable-key notification and completes its job', async () => {
  const { worker, state } = makeWorker({
    database: { reminderType: 'in_app_40h' },
  })

  await worker.processClaim(makeClaim({ reminder_type: 'in_app_40h' }))

  assert.equal(state.notifications.size, 1)
  const notification = [...state.notifications.values()][0]
  assert.equal(notification.event_key, `consultation-reminder:${makeClaim().id}`)
  assert.equal(notification.event_type, 'reschedule_proposed')
  assert.equal(notification.request_id, requestId)
  assert.equal(notification.session_id, offerId)
  assert.equal(notification.payload.reminder_type, 'in_app_40h')
  assert.equal(state.notificationCalls[0].skipDuplicates, true)
  assert.equal(state.job.status, 'sent')
})

test('reprocessing after a notification insert cannot create a duplicate notification', async () => {
  const claim = makeClaim({ reminder_type: 'in_app_40h', attempts: 2 })
  const { worker, state } = makeWorker({
    database: { reminderType: 'in_app_40h', attempts: 2 },
  })
  const key = `consultation-reminder:${claim.id}`
  state.notifications.set(key, { event_key: key })

  await worker.processClaim(claim)

  assert.equal(state.notifications.size, 1)
  assert.equal(state.notificationCalls.length, 1)
  assert.equal(state.notificationCalls[0].data[0].event_key, key)
  assert.equal(state.notificationCalls[0].skipDuplicates, true)
  assert.equal(state.job.status, 'sent')
})

test('accepted, declined, and deadline-expired offers are not reminded', async (t) => {
  const cases = [
    { name: 'accepted', database: { sessionStatus: 'scheduled' } },
    { name: 'declined', database: { sessionStatus: 'declined' } },
    {
      name: 'expired',
      database: { offerDeadline: new Date('2029-12-31T23:59:59.000Z') },
    },
  ]

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      let sends = 0
      const { worker, state } = makeWorker({
        database: scenario.database,
        emailProvider: { async sendReminder() { sends += 1 } },
      })

      await worker.processClaim(makeClaim())

      assert.equal(sends, 0)
      assert.equal(state.job.status, 'skipped')
      assert.equal(state.job.sent_at, null)
    })
  }
})

test('expiry scanning selects offers only after their snapshotted deadline', async () => {
  let expiredId
  const { worker, state } = makeWorker({
    consultationsRepository: {
      async expireRescheduleOffer(id) {
        expiredId = id
        return true
      },
    },
  })
  state.expiryOffers = [{ id: offerId }]

  const count = await worker.expireDueOffers()

  assert.equal(count, 1)
  assert.equal(expiredId, offerId)
  assert.ok(state.rawQueries.some(({ sql }) => (
    sql.includes("status = 'awaiting_student'")
    && sql.includes('reschedule_offer_expires_at <= clock_timestamp()')
  )))
})

function makeExpiryRepositoryFixture({ withConflict = true } = {}) {
  const session = {
    id: offerId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    status: 'awaiting_student',
    starts_at: new Date('2030-01-05T10:00:00.000Z'),
    rescheduled_from: sourceId,
    reschedule_offer_expires_at: new Date('2029-12-31T23:59:00.000Z'),
  }
  const source = {
    id: sourceId,
    consultation_request_id: requestId,
    assigned_consultant_id: consultantId,
    status: 'scheduled',
    starts_at: new Date('2030-01-04T10:00:00.000Z'),
  }
  const conflict = withConflict
    ? { id: conflictId, session_id: sourceId, schedule_change_request_id: 'request-change-1' }
    : null
  const events = []
  const notifications = []
  const rawQueries = []
  const transaction = {
    async $queryRaw(strings, ...values) {
      const sql = sqlText(strings)
      rawQueries.push({ sql, values })
      if (sql.includes('pg_advisory_xact_lock')) return []
      if (sql.includes('FOR UPDATE')) return [session]
      if (sql.includes('SELECT clock_timestamp() AS now')) return [{ now }]
      if (sql.includes('WITH RECURSIVE lineage(session_id, rescheduled_from)')) {
        return conflict ? [conflict] : []
      }
      if (sql.includes('FROM public.consultation_sessions AS s')) return [source]
      if (sql.includes('SELECT consultation_request_id')) {
        return [{ consultation_request_id: requestId }]
      }
      return []
    },
    consultationSessions: {
      async findUnique() { return { assigned_consultant_id: consultantId } },
      async updateMany({ where, data }) {
        if (where.id === offerId && session.status === 'awaiting_student') {
          session.status = data.status
          return { count: 1 }
        }
        if (where.id === sourceId && source.status === 'scheduled') {
          source.status = data.status
          return { count: 1 }
        }
        return { count: 0 }
      },
    },
    consultationScheduleConflicts: {
      async updateMany({ where, data }) {
        if (conflict && where.id === conflictId && conflict.status !== 'cancelled') {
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
      async createMany({ data, skipDuplicates }) {
        assert.equal(skipDuplicates, true)
        notifications.push(...data)
      },
    },
  }
  const prisma = {
    async $transaction(callback) { return callback(transaction) },
  }
  return { prisma, session, source, conflict, events, notifications, rawQueries }
}

test('expiry declines the offer, releases its slot, closes the source and resolves its conflict atomically', async () => {
  const fixture = makeExpiryRepositoryFixture()
  const originalStart = fixture.session.starts_at
  const originalParent = fixture.session.rescheduled_from
  const repository = new ConsultationsRepository(fixture.prisma)

  const expired = await repository.expireRescheduleOffer(offerId)

  assert.equal(expired, true)
  assert.equal(fixture.session.status, 'declined')
  assert.equal(fixture.source.status, 'cancelled')
  assert.equal(fixture.conflict.status, 'cancelled')
  assert.equal(fixture.conflict.resolution, 'offer_expired')
  assert.equal(fixture.session.starts_at, originalStart)
  assert.equal(fixture.session.rescheduled_from, originalParent)
  assert.ok(fixture.events.some((event) => (
    event.session_id === offerId && event.new_status === 'declined'
  )))
  assert.ok(fixture.events.some((event) => (
    event.session_id === sourceId && event.new_status === 'cancelled'
  )))
  assert.equal(fixture.notifications[0].payload.resolution, 'offer_expired')
})

test('expiry and a concurrent acceptance serialize on the consultant advisory lock', async () => {
  const fixture = makeExpiryRepositoryFixture({ withConflict: false })
  let lockTail = Promise.resolve()
  let releaseExpiryLock
  let signalExpiryLock
  const expiryLockAcquired = new Promise((resolve) => { signalExpiryLock = resolve })
  let firstLock = true
  const transactionFactory = () => {
    let release
    return {
      async $queryRaw(strings, ...values) {
        const sql = sqlText(strings)
        if (sql.includes('pg_advisory_xact_lock')) {
          const previous = lockTail
          lockTail = new Promise((resolve) => { release = resolve })
          await previous
          if (firstLock) {
            firstLock = false
            releaseExpiryLock = release
            signalExpiryLock()
          }
          return []
        }
        return fixture.transaction.$queryRaw(strings, ...values)
      },
    }
  }
  const prisma = {
    async $transaction(callback) {
      const transaction = transactionFactory()
      try {
        return await callback({
          ...fixture.transaction,
          ...transaction,
          consultationSessions: fixture.transaction.consultationSessions,
          consultationScheduleConflicts: fixture.transaction.consultationScheduleConflicts,
          consultationSessionEvents: fixture.transaction.consultationSessionEvents,
          inAppNotifications: fixture.transaction.inAppNotifications,
        })
      } finally {
        releaseExpiryLock?.()
        releaseExpiryLock = null
      }
    },
  }
  const repository = new ConsultationsRepository(prisma)
  const expiry = repository.expireRescheduleOffer(offerId)
  await expiryLockAcquired

  const acceptance = (async () => {
    const transaction = transactionFactory()
    await lockConsultants(transaction, [consultantId])
    return fixture.session.status === 'awaiting_student'
  })()

  assert.equal(await expiry, true)
  assert.equal(await acceptance, false)
  assert.equal(fixture.session.status, 'declined')
})

test('expired claims are recovered with a new fencing attempt after the lease interval', async () => {
  const claim = makeClaim({ attempts: 2 })
  const { worker, state } = makeWorker()
  state.claimRows = [claim]

  const recovered = await worker.claimDueJobs()

  assert.deepEqual(recovered, [claim])
  const claimQuery = state.rawQueries.find(({ sql }) => sql.includes('WITH candidates AS'))
  assert.ok(claimQuery.sql.includes("job.status = 'processing'"))
  assert.ok(claimQuery.sql.includes('claimed_at <= clock_timestamp()'))
  assert.ok(claimQuery.sql.includes('FOR UPDATE OF job SKIP LOCKED'))
  assert.ok(claimQuery.sql.includes('attempts = job.attempts + 1'))
})

test('two worker instances cannot claim the same due job', async () => {
  let available = true
  const calls = []
  const sharedPrisma = {
    async $transaction(callback) {
      return callback({
        async $executeRaw(strings) {
          calls.push(sqlText(strings))
          return 0
        },
        async $queryRaw(strings) {
          const sql = sqlText(strings)
          calls.push(sql)
          if (!sql.includes('WITH candidates AS') || !available) return []
          available = false
          return [makeClaim()]
        },
      })
    },
  }
  const config = {
    prisma: sharedPrisma,
    consultationsRepository: { async expireRescheduleOffer() { return false } },
    emailProvider: { async sendReminder() {} },
  }
  const first = new ConsultationReminderWorker(config)
  const second = new ConsultationReminderWorker(config)

  const results = await Promise.all([first.claimDueJobs(), second.claimDueJobs()])

  assert.equal(results.flat().length, 1)
  assert.ok(calls.some((sql) => sql.includes('FOR UPDATE OF job SKIP LOCKED')))
})

test('a stale email worker cannot complete a claim after another attempt takes its lease', async () => {
  const { worker, state, logs } = makeWorker({
    emailProvider: {
      async sendReminder() {
        state.job.attempts = 2
        state.job.claimed_at = new Date('2030-01-01T00:02:00.000Z')
      },
    },
  })

  await worker.processClaim(makeClaim())

  assert.equal(state.job.status, 'processing')
  assert.equal(state.job.attempts, 2)
  assert.equal(state.job.sent_at, null)
  assert.ok(state.rawUpdates.some(({ sql }) => (
    sql.includes("SET status = 'sent'")
    && sql.includes('AND attempts =')
  )))
  assert.ok(logs.some(({ message }) => (
    JSON.parse(message).outcome === 'sent-but-lease-lost'
  )))
})

test('retry exhaustion and permanent provider errors become terminal skipped jobs', async (t) => {
  await t.test('maximum attempts', async () => {
    const error = Object.assign(new Error('timeout'), {
      code: 'ETIMEDOUT',
      permanent: false,
    })
    const { worker, state } = makeWorker({
      database: { attempts: 8 },
      emailProvider: { async sendReminder() { throw error } },
    })

    await worker.processClaim(makeClaim({ attempts: 8 }))

    assert.equal(state.job.status, 'skipped')
    assert.ok(state.job.skipped_at)
    assert.match(state.job.last_error, /ETIMEDOUT/)
  })

  await t.test('permanent SMTP rejection', async () => {
    const error = Object.assign(new Error('rejected'), {
      code: 'SMTP_550',
      permanent: true,
    })
    const { worker, state } = makeWorker({
      emailProvider: { async sendReminder() { throw error } },
    })

    await worker.processClaim(makeClaim())

    assert.equal(state.job.status, 'skipped')
    assert.ok(state.job.skipped_at)
    assert.match(state.job.last_error, /SMTP_550/)
  })
})

test('graceful shutdown waits for active work and prevents a new claim cycle', async () => {
  let finishWork
  let startedWork
  let cycles = 0
  const started = new Promise((resolve) => { startedWork = resolve })
  const activeWork = new Promise((resolve) => { finishWork = resolve })
  const { worker } = makeWorker()
  worker.runOnce = async () => {
    cycles += 1
    startedWork()
    await activeWork
  }

  worker.start()
  await started
  let stopped = false
  const stopping = worker.stop().then(() => { stopped = true })
  await Promise.resolve()

  assert.equal(stopped, false)
  finishWork()
  await stopping
  assert.equal(cycles, 1)
  assert.equal(stopped, true)
})

test('shutdown during expiry scanning stops the next reminder-job claim', async () => {
  let releaseExpiry
  let signalExpiry
  let claims = 0
  const expiryStarted = new Promise((resolve) => { signalExpiry = resolve })
  const expiryGate = new Promise((resolve) => { releaseExpiry = resolve })
  const { worker } = makeWorker()
  worker.expireDueOffers = async () => {
    signalExpiry()
    await expiryGate
    return 0
  }
  worker.claimDueJobs = async () => {
    claims += 1
    return []
  }

  worker.start()
  await expiryStarted
  const stopping = worker.stop()
  releaseExpiry()
  await stopping

  assert.equal(claims, 0)
})
