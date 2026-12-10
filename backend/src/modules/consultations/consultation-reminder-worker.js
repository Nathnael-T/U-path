import { lockConsultationSession, lockConsultants } from './consultations.repository.js'

const defaults = {
  batchSize: 10,
  pollIntervalMs: 5_000,
  leaseSeconds: 120,
  maxAttempts: 8,
  baseRetrySeconds: 30,
  maxRetrySeconds: 6 * 60 * 60,
  maxConcurrentTransactions: 1,
}

function safeErrorCode(error) {
  if (typeof error?.code === 'string' && /^[A-Z0-9_-]{1,40}$/i.test(error.code)) {
    return error.code
  }
  if (Number.isInteger(error?.responseCode)) return `SMTP_${error.responseCode}`
  return 'DELIVERY_ERROR'
}

function errorSummary(code) {
  return `${code}: Consultation reminder delivery failed.`
}

export default class ConsultationReminderWorker {
  constructor({
    prisma,
    consultationsRepository,
    emailProvider,
    logger = console,
    batchSize = defaults.batchSize,
    pollIntervalMs = defaults.pollIntervalMs,
    leaseSeconds = defaults.leaseSeconds,
    maxAttempts = defaults.maxAttempts,
    baseRetrySeconds = defaults.baseRetrySeconds,
    maxRetrySeconds = defaults.maxRetrySeconds,
    maxConcurrentTransactions = defaults.maxConcurrentTransactions,
    random = Math.random,
  }) {
    this.prisma = prisma
    this.consultationsRepository = consultationsRepository
    this.emailProvider = emailProvider
    this.logger = logger
    const safeBatchSize = Number.isInteger(batchSize) ? batchSize : defaults.batchSize
    const safeConcurrency = Number.isInteger(maxConcurrentTransactions)
      ? maxConcurrentTransactions
      : defaults.maxConcurrentTransactions
    this.maxConcurrentTransactions = Math.max(1, safeConcurrency)
    this.batchSize = Math.max(1, Math.min(safeBatchSize, this.maxConcurrentTransactions))
    this.pollIntervalMs = pollIntervalMs
    this.leaseSeconds = leaseSeconds
    this.maxAttempts = maxAttempts
    this.baseRetrySeconds = baseRetrySeconds
    this.maxRetrySeconds = maxRetrySeconds
    this.random = random
    this.stopRequested = false
    this.loopPromise = null
    this.timer = null
    this.wakeLoop = null
  }

  log(level, fields) {
    this.logger[level](JSON.stringify(fields))
  }

  async claimDueJobs() {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`
        WITH exhausted AS (
          SELECT job.id
          FROM public.consultation_reminder_jobs AS job
          JOIN public.consultation_sessions AS eligible_session
            ON eligible_session.id = job.session_id
          WHERE job.attempts >= ${this.maxAttempts}
            AND eligible_session.operational_state = 'operational'
            AND eligible_session.status = 'awaiting_student'
            AND (
              (job.status = 'pending' AND job.due_at <= clock_timestamp())
              OR (
                job.status = 'processing'
                AND job.claimed_at <= clock_timestamp() - (${this.leaseSeconds} * interval '1 second')
              )
            )
          ORDER BY job.due_at, job.id
          LIMIT ${this.batchSize}
          FOR UPDATE OF job SKIP LOCKED
        )
        UPDATE public.consultation_reminder_jobs AS job
        SET status = 'skipped',
            claimed_at = NULL,
            skipped_at = clock_timestamp(),
            last_error = COALESCE(job.last_error, 'Maximum reminder attempts reached.'),
            updated_at = clock_timestamp()
        FROM exhausted
        WHERE job.id = exhausted.id
      `

      return transaction.$queryRaw`
        WITH candidates AS (
          SELECT job.id
          FROM public.consultation_reminder_jobs AS job
          JOIN public.consultation_sessions AS eligible_session
            ON eligible_session.id = job.session_id
          WHERE job.attempts < ${this.maxAttempts}
            AND eligible_session.operational_state = 'operational'
            AND eligible_session.status = 'awaiting_student'
            AND (
              (job.status = 'pending' AND job.due_at <= clock_timestamp())
              OR (
                job.status = 'processing'
                AND job.claimed_at <= clock_timestamp() - (${this.leaseSeconds} * interval '1 second')
              )
            )
          ORDER BY job.due_at, job.id
          LIMIT ${this.batchSize}
          FOR UPDATE OF job SKIP LOCKED
        )
        UPDATE public.consultation_reminder_jobs AS job
        SET status = 'processing',
            claimed_at = clock_timestamp(),
            attempts = job.attempts + 1,
            updated_at = clock_timestamp()
        FROM candidates, public.consultation_sessions AS session
        WHERE job.id = candidates.id
          AND session.id = job.session_id
        RETURNING
          job.id,
          job.session_id,
          job.reminder_type,
          job.attempts,
          job.claimed_at,
          job.deadline_at,
          session.assigned_consultant_id
      `
    })
  }

  async expireDueOffers() {
    const offers = await this.prisma.$queryRaw`
      SELECT id
      FROM public.consultation_sessions
      WHERE status = 'awaiting_student'
        AND operational_state = 'operational'
        AND reschedule_offer_expires_at <= clock_timestamp()
      ORDER BY reschedule_offer_expires_at, id
      LIMIT ${this.batchSize}
    `

    let expiredCount = 0
    for (const offer of offers) {
      try {
        const expired = await this.consultationsRepository.expireRescheduleOffer(offer.id)
        const outcome = expired ? 'expired' : 'no-longer-eligible'
        if (expired) expiredCount += 1
        this.log('info', {
          jobType: 'expiry',
          jobId: offer.id,
          attempt: 1,
          outcome,
        })
      } catch (error) {
        this.log('error', {
          jobType: 'expiry',
          jobId: offer.id,
          attempt: 1,
          outcome: 'retry-on-next-scan',
          errorCode: safeErrorCode(error),
        })
      }
    }
    return expiredCount
  }

  async runOnce() {
    const expiredCount = await this.expireDueOffers()
    if (this.stopRequested) return { expiredCount, claimedCount: 0 }
    const claims = await this.claimDueJobs()
    for (let index = 0; index < claims.length; index += this.maxConcurrentTransactions) {
      const batch = claims.slice(index, index + this.maxConcurrentTransactions)
      await Promise.all(batch.map((claim) => this.processClaim(claim)))
      if (this.stopRequested) break
    }
    return { expiredCount, claimedCount: claims.length }
  }

  async run() {
    while (!this.stopRequested) {
      try {
        await this.runOnce()
      } catch (error) {
        this.log('error', {
          jobType: 'worker',
          jobId: 'batch',
          attempt: 0,
          outcome: 'cycle-failed',
          errorCode: safeErrorCode(error),
        })
      }

      if (!this.stopRequested) {
        await new Promise((resolve) => {
          this.wakeLoop = resolve
          this.timer = setTimeout(resolve, this.pollIntervalMs)
        })
        this.wakeLoop = null
        this.timer = null
      }
    }
  }

  start() {
    if (this.loopPromise) return this.loopPromise
    this.stopRequested = false
    this.loopPromise = this.run().finally(() => {
      this.loopPromise = null
    })
    return this.loopPromise
  }

  async stop() {
    this.stopRequested = true
    if (this.timer) clearTimeout(this.timer)
    this.wakeLoop?.()
    if (this.loopPromise) await this.loopPromise
  }

  async processClaim(claim) {
    try {
      if (claim.reminder_type === 'email_24h') {
        await this.processEmailClaim(claim)
      } else if (claim.reminder_type === 'in_app_40h') {
        await this.processInAppClaim(claim)
      } else {
        const error = new Error('Unsupported reminder type.')
        error.code = 'UNSUPPORTED_REMINDER_TYPE'
        error.permanent = true
        throw error
      }
    } catch (error) {
      try {
        await this.recordFailure(claim, error)
      } catch (recordError) {
        this.log('error', {
          jobType: claim.reminder_type,
          jobId: claim.id,
          attempt: claim.attempts,
          outcome: 'failure-state-write-failed',
          errorCode: safeErrorCode(recordError),
        })
      }
    }
  }

  async loadOwnedOffer(transaction, claim) {
    const rows = await transaction.$queryRaw`
      SELECT
        job.id,
        job.session_id,
        job.reminder_type,
        job.status AS job_status,
        job.attempts,
        job.claimed_at,
        job.deadline_at,
        session.status AS session_status,
        session.operational_state AS session_operational_state,
        session.reschedule_offer_expires_at,
        session.assigned_consultant_id,
        session.consultation_request_id AS request_id,
        request.user_id AS recipient_user_id,
        recipient.email AS recipient_email,
        clock_timestamp() AS worker_now
      FROM public.consultation_reminder_jobs AS job
      JOIN public.consultation_sessions AS session ON session.id = job.session_id
      JOIN public.consultation_requests AS request ON request.id = session.consultation_request_id
      LEFT JOIN public.app_users AS recipient ON recipient.id = request.user_id
      WHERE job.id = ${claim.id}::uuid
        AND job.status = 'processing'
        AND job.attempts = ${claim.attempts}
        AND job.claimed_at = ${claim.claimed_at}::timestamptz
        AND job.claimed_at > clock_timestamp() - (${this.leaseSeconds} * interval '1 second')
        AND session.operational_state = 'operational'
      FOR UPDATE OF job, session
    `
    return rows[0] ?? null
  }

  async skipOwnedClaim(transaction, claim, reason) {
    return transaction.$executeRaw`
      UPDATE public.consultation_reminder_jobs
      SET status = 'skipped',
          claimed_at = NULL,
          skipped_at = clock_timestamp(),
          last_error = ${reason},
          updated_at = clock_timestamp()
      WHERE id = ${claim.id}::uuid
        AND status = 'processing'
        AND attempts = ${claim.attempts}
    `
  }

  isOfferAwaitingResponse(row, claim) {
    return row.job_status === 'processing'
      && row.attempts === claim.attempts
      && row.claimed_at instanceof Date
      && claim.claimed_at instanceof Date
      && row.claimed_at.getTime() === claim.claimed_at.getTime()
      && row.claimed_at > new Date(row.worker_now.getTime() - this.leaseSeconds * 1_000)
      && row.session_status === 'awaiting_student'
      && row.session_operational_state === 'operational'
      && row.assigned_consultant_id === claim.assigned_consultant_id
      && row.reschedule_offer_expires_at instanceof Date
      && row.deadline_at instanceof Date
      && row.reschedule_offer_expires_at > row.worker_now
      && row.deadline_at > row.worker_now
      && row.reschedule_offer_expires_at.getTime() === row.deadline_at.getTime()
  }

  async prepareEmail(transaction, claim) {
    const row = await this.loadOwnedOffer(transaction, claim)
    if (!row) return { outcome: 'stale' }
    if (!this.isOfferAwaitingResponse(row, claim)) {
      const skipped = await this.skipOwnedClaim(
        transaction,
        claim,
        'Offer is no longer awaiting a response.',
      )
      return { outcome: skipped ? 'skipped' : 'stale' }
    }
    if (!row.recipient_email) {
      const error = new Error('The student account has no email address.')
      error.code = 'RECIPIENT_EMAIL_MISSING'
      error.permanent = true
      throw error
    }
    return {
      outcome: 'ready',
      recipientEmail: row.recipient_email,
      deadlineAt: row.deadline_at,
    }
  }

  async processEmailClaim(claim) {
    const outcome = await this.prisma.$transaction(async (transaction) => {
      // Student responses and expiry take this same session-scoped advisory
      // lock before the consultant lock. Keep it through SMTP completion so
      // unrelated sessions do not wait on a consultant-wide lock.
      await lockConsultationSession(transaction, claim.session_id)
      const prepared = await this.prepareEmail(transaction, claim)
      if (prepared.outcome !== 'ready') return prepared.outcome

      // The session row, reminder row, and advisory lock remain held across the
      // external send. A response that wins first is observed above; one that
      // arrives now waits until delivery has finished. SMTP socket timeouts are
      // 20s and this transaction is bounded below the 120s reminder lease.
      const delivery = await this.emailProvider.sendReminder({
        jobId: claim.id,
        to: prepared.recipientEmail,
        deadlineAt: prepared.deadlineAt,
      })
      if (!delivery || !['confirmed-sent', 'confirmed-not-sent', 'unknown'].includes(delivery.deliveryOutcome)) {
        const error = new Error('SMTP delivery outcome was malformed or unrecognized.')
        error.code = 'SMTP_ACCEPTANCE_UNKNOWN'
        error.permanent = false
        error.deliveryOutcome = 'unknown'
        throw error
      }
      if (delivery.deliveryOutcome === 'unknown') {
        const error = new Error('SMTP delivery outcome was unknown.')
        error.code = 'SMTP_ACCEPTANCE_UNKNOWN'
        error.permanent = false
        error.deliveryOutcome = 'unknown'
        throw error
      }
      if (delivery.deliveryOutcome === 'confirmed-not-sent') {
        const error = new Error('SMTP delivery was confirmed not sent.')
        error.code = typeof delivery.code === 'string' ? delivery.code : 'SMTP_DELIVERY_REJECTED'
        error.permanent = delivery.permanent === true
        error.deliveryOutcome = 'confirmed-not-sent'
        throw error
      }
      const updated = await transaction.$executeRaw`
        UPDATE public.consultation_reminder_jobs
        SET status = 'sent',
            claimed_at = NULL,
            sent_at = clock_timestamp(),
            last_error = NULL,
            updated_at = clock_timestamp()
        WHERE id = ${claim.id}::uuid
          AND status = 'processing'
          AND attempts = ${claim.attempts}
          AND claimed_at = ${claim.claimed_at}::timestamptz
      `
      if (!updated) throw new Error('The email reminder claim was lost before completion.')
      return 'sent'
    }, { timeout: 60_000 })

    if (outcome !== 'sent') {
      this.log('info', {
        jobType: claim.reminder_type,
        jobId: claim.id,
        attempt: claim.attempts,
        outcome,
      })
      return
    }
    this.log('info', {
      jobType: claim.reminder_type,
      jobId: claim.id,
      attempt: claim.attempts,
      outcome,
    })
  }

  async processInAppClaim(claim) {
    const outcome = await this.prisma.$transaction(async (transaction) => {
      await lockConsultationSession(transaction, claim.session_id)
      await lockConsultants(transaction, [claim.assigned_consultant_id])
      const row = await this.loadOwnedOffer(transaction, claim)
      if (!row) return 'stale'
      if (!this.isOfferAwaitingResponse(row, claim)) {
        const skipped = await this.skipOwnedClaim(
          transaction,
          claim,
          'Offer is no longer awaiting a response.',
        )
        return skipped ? 'skipped' : 'stale'
      }
      if (!row.recipient_user_id) {
        const error = new Error('The offer has no student account.')
        error.code = 'RECIPIENT_MISSING'
        error.permanent = true
        throw error
      }

      await transaction.inAppNotifications.createMany({
        data: [{
          recipient_user_id: row.recipient_user_id,
          event_key: `consultation-reminder:${claim.id}`,
          event_type: 'reschedule_proposed',
          request_id: row.request_id,
          session_id: claim.session_id,
          payload: {
            reminder_type: claim.reminder_type,
            deadline_at: row.deadline_at.toISOString(),
          },
        }],
        skipDuplicates: true,
      })
      const updated = await transaction.$executeRaw`
        UPDATE public.consultation_reminder_jobs
        SET status = 'sent',
            claimed_at = NULL,
            sent_at = clock_timestamp(),
            last_error = NULL,
            updated_at = clock_timestamp()
        WHERE id = ${claim.id}::uuid
          AND status = 'processing'
          AND attempts = ${claim.attempts}
      `
      if (!updated) throw new Error('The in-app reminder claim was lost before completion.')
      return 'sent'
    })

    this.log('info', {
      jobType: claim.reminder_type,
      jobId: claim.id,
      attempt: claim.attempts,
      outcome,
    })
  }

  retryDelayMs(attempt) {
    const exponential = Math.min(
      this.maxRetrySeconds,
      this.baseRetrySeconds * (2 ** Math.max(0, attempt - 1)),
    )
    const jitter = 0.5 + Math.max(0, Math.min(1, this.random()))
    return Math.min(this.maxRetrySeconds, Math.floor(exponential * jitter)) * 1_000
  }

  async recordFailure(claim, error) {
    const code = safeErrorCode(error)
    const summary = errorSummary(code)
    const result = await this.prisma.$transaction(async (transaction) => {
      const rows = await transaction.$queryRaw`
        SELECT deadline_at, attempts, clock_timestamp() AS worker_now
        FROM public.consultation_reminder_jobs
        WHERE id = ${claim.id}::uuid
          AND status = 'processing'
          AND attempts = ${claim.attempts}
        FOR UPDATE
      `
      const job = rows[0]
      if (!job) return 'stale'

      const canRetry = error?.permanent !== true && job.attempts < this.maxAttempts
      const retryAt = new Date(job.worker_now.getTime() + this.retryDelayMs(job.attempts))
      if (canRetry && retryAt < job.deadline_at) {
        const updated = await transaction.$executeRaw`
          UPDATE public.consultation_reminder_jobs
          SET status = 'pending',
              due_at = ${retryAt},
              claimed_at = NULL,
              last_error = ${summary},
              updated_at = clock_timestamp()
          WHERE id = ${claim.id}::uuid
            AND status = 'processing'
            AND attempts = ${claim.attempts}
        `
        return updated ? 'retry-scheduled' : 'stale'
      }

      const updated = await transaction.$executeRaw`
        UPDATE public.consultation_reminder_jobs
        SET status = 'skipped',
            claimed_at = NULL,
            skipped_at = clock_timestamp(),
            last_error = ${summary},
            updated_at = clock_timestamp()
        WHERE id = ${claim.id}::uuid
          AND status = 'processing'
          AND attempts = ${claim.attempts}
      `
      return updated ? 'permanent-failure' : 'stale'
    })

    this.log(result === 'stale' ? 'info' : result === 'retry-scheduled' ? 'warn' : 'error', {
      jobType: claim.reminder_type,
      jobId: claim.id,
      attempt: claim.attempts,
      outcome: result,
      errorCode: code,
    })
    return result
  }
}
