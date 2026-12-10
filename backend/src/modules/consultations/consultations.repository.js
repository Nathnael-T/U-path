import { paginatedResponse, paginationWindow } from '../../utils/pagination.js'

const activeStatuses = ['scheduled', 'awaiting_consultant', 'awaiting_student']
const operationalSession = { operational_state: 'operational' }

async function loadBookingSettings(client) {
  const rows = await client.$queryRaw`
    SELECT singleton, booking_window_days, minimum_notice::text AS minimum_notice, break_minutes
    FROM public.consultation_booking_settings
    WHERE singleton
  `
  const settings = rows[0]
  if (!settings) {
    const error = new Error('Consultation booking settings are not initialized.')
    error.code = 'CONSULTATION_BOOKING_SETTINGS_MISSING'
    throw error
  }
  return settings
}

function zonedDate(timestamp, timeZone) {
  if (!timeZone) throw new TypeError('Availability slot is missing its time zone')
  const parts = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}`
}

function orderedUnique(values) {
  return [...new Set(values)].sort()
}

function scheduleFromWorkingHours(workingHours) {
  return workingHours.map((entry) => ({
    iso_weekday: entry.iso_weekday,
    starts_local: entry.starts_local.toISOString().slice(11, 23),
    ends_local: entry.ends_local.toISOString().slice(11, 23),
    time_zone: entry.time_zone,
  }))
}

export async function lockConsultants(transaction, consultantIds) {
  for (const consultantId of orderedUnique(consultantIds)) {
    await transaction.$queryRaw`
      SELECT pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(${consultantId}::text, 321)
      )
    `
  }
}

export async function lockConsultationSession(transaction, sessionId) {
  await transaction.$queryRaw`
    SELECT pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(${sessionId}::text, 642)
    )
  `
}

async function addNotification(transaction, data) {
  await transaction.inAppNotifications.createMany({
    data: [data],
    skipDuplicates: true,
  })
}

function isUnresolvedScheduleRequestUniqueError(error) {
  if (error?.code !== 'P2002') return false
  const target = error?.meta?.target
  if (typeof target === 'string') {
    return target === 'consultant_schedule_one_unresolved_idx'
  }
  if (target && typeof target === 'object') {
    return target.constraint === 'consultant_schedule_one_unresolved_idx'
  }
  return false
}

async function addSessionEvent(transaction, {
  sessionId,
  actorId,
  eventType,
  previousStatus = null,
  newStatus,
  relatedSessionId = null,
}) {
  await transaction.consultationSessionEvents.create({
    data: {
      session_id: sessionId,
      actor_user_id: actorId,
      event_type: eventType,
      previous_status: previousStatus,
      new_status: newStatus,
      related_session_id: relatedSessionId,
    },
  })
}

async function getSessionRow(transaction, sessionId) {
  const rows = await transaction.$queryRaw`
    SELECT
      s.id,
      s.consultation_request_id,
      s.assigned_consultant_id,
      s.rescheduled_from,
      s.starts_at,
      s.ends_at,
      s.duration_minutes,
      s.time_zone,
      s.meeting_url,
      s.location,
      s.status,
      s.operational_state,
      s.created_at,
      s.updated_at,
      s.assigned_at,
      s.consultant_responded_at,
      s.reschedule_offer_expires_at
    FROM public.consultation_sessions AS s
    WHERE s.id = ${sessionId}::uuid
  `
  return rows[0] ?? null
}

async function getSessionForUser(transaction, sessionId, user) {
  const session = await getSessionRow(transaction, sessionId)
  if (!session) return null

  const request = await transaction.consultationRequests.findUnique({
    where: { id: session.consultation_request_id },
    select: {
      id: true,
      user_id: true,
      account_name: true,
      account_email: true,
      topic: true,
      grade_level: true,
      intended_term: true,
      target_countries: true,
      background: true,
      questions: true,
      preferred_contact_method: true,
      contact_detail: true,
      status: true,
      workflow_status: true,
      created_at: true,
      subjects: { select: { subject_id: true, subject: { select: { name: true } } } },
    },
  })
  if (!request) return null

  const isAdmin = user.roles.includes('admin')
  const isStudent = user.roles.includes('student') && request.user_id === user.id
  let isConsultant = user.roles.includes('consultant') && session.assigned_consultant_id === user.id
  if (isConsultant) {
    const consultant = await transaction.consultantProfiles.findUnique({
      where: { user_id: user.id },
      select: { active: true },
    })
    isConsultant = Boolean(consultant?.active)
  }
  if (!isAdmin && !isStudent && !isConsultant) return null
  if (!isAdmin && session.operational_state === 'unclassified') return null

  return {
    ...session,
    meeting_url: isAdmin || session.operational_state === 'operational' ? session.meeting_url : null,
    request,
  }
}

async function lockOperationalSession(transaction, sessionId) {
  const rows = await transaction.$queryRaw`
    SELECT operational_state = 'operational' AS operational
    FROM public.consultation_sessions
    WHERE id = ${sessionId}::uuid
    FOR UPDATE
  `
  return rows[0]?.operational === true
}

async function validateSlot(transaction, {
  consultantId,
  startsAt,
  endsAt,
  subjectIds,
  timeZone,
  excludeSessionId = null,
  additionalExcludedSessionIds = [],
  allowedDurations = false,
  applyStagedSchedule = false,
}) {
  const settings = await loadBookingSettings(transaction)
  const [zone] = await transaction.$queryRaw`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = ${timeZone}::text
    ) AS valid
  `
  if (!zone?.valid) return false

  const [result] = await transaction.$queryRaw`
    WITH settings AS (
      SELECT
        ${settings.booking_window_days}::integer AS booking_window_days,
        ${settings.minimum_notice}::interval AS minimum_notice,
        ${settings.break_minutes}::integer AS break_minutes
    )
    SELECT
      (
        ${startsAt}::timestamptz IS NOT NULL
        AND ${endsAt}::timestamptz > ${startsAt}::timestamptz
        AND ${startsAt}::timestamptz >= now() + settings.minimum_notice
        AND ${startsAt}::timestamptz <= now() + make_interval(days => settings.booking_window_days)
        AND (
          NOT ${allowedDurations}::boolean
          OR extract(epoch FROM (${endsAt}::timestamptz - ${startsAt}::timestamptz)) / 60
            = ANY(ARRAY[15, 30, 45, 60, 90, 120]::integer[])
        )
        AND EXISTS (
          SELECT 1 FROM public.consultant_profiles AS profile
          JOIN public.user_roles AS role_row ON role_row.user_id = profile.user_id
          WHERE profile.user_id = ${consultantId}::uuid
            AND profile.active
            AND role_row.role = 'consultant'::public.app_role
        )
        AND cardinality(${subjectIds}::text[]) > 0
        AND cardinality(${subjectIds}::text[]) = (
          SELECT count(DISTINCT value)::integer
          FROM unnest(${subjectIds}::text[]) AS requested(value)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM unnest(${subjectIds}::text[]) AS requested(value)
          LEFT JOIN public.consultation_subjects AS catalog
            ON catalog.id = requested.value AND catalog.active
          LEFT JOIN public.consultant_subjects AS eligibility
            ON eligibility.consultant_id = ${consultantId}::uuid
            AND eligibility.subject_id = requested.value
          WHERE catalog.id IS NULL OR eligibility.subject_id IS NULL
        )
        AND EXISTS (
          SELECT 1
          FROM public.consultation_effective_schedule_time_zones(
            ${consultantId}::uuid,
            ${startsAt}::timestamptz,
            ${endsAt}::timestamptz,
            ${applyStagedSchedule}::boolean
          ) AS effective_schedule
          WHERE effective_schedule.time_zone = ${timeZone}::text
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.consultation_sessions AS existing
          WHERE existing.assigned_consultant_id = ${consultantId}::uuid
            AND existing.id IS DISTINCT FROM ${excludeSessionId}::uuid
            AND NOT (existing.id = ANY(${additionalExcludedSessionIds}::uuid[]))
            AND existing.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
            AND existing.operational_state = 'operational'
            AND existing.starts_at < ${endsAt}::timestamptz + make_interval(mins => settings.break_minutes)
            AND existing.ends_at + make_interval(mins => settings.break_minutes) > ${startsAt}::timestamptz
        )
      ) AS valid
    FROM settings
  `
  return Boolean(result?.valid)
}

async function refreshRequestWorkflow(transaction, requestId) {
  if (!requestId) return
  await transaction.$executeRaw`
    WITH state AS (
      SELECT
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
        ) AS has_active,
        (
          SELECT session.status
          FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
          ORDER BY session.created_at DESC, session.id DESC
          LIMIT 1
        ) AS latest_status,
        EXISTS (
          SELECT 1
          FROM public.consultation_schedule_conflicts AS conflict
          JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND conflict.status = 'needs_replacement'
            AND session.starts_at > now()
        ) AS has_schedule_conflict,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND session.status = 'awaiting_student'
        ) AS awaits_student,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND session.status = 'awaiting_consultant'
        ) AS awaits_consultant,
        EXISTS (
          SELECT 1
          FROM public.consultation_cancellation_requests AS cancellation
          JOIN public.consultation_sessions AS session ON session.id = cancellation.session_id
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND cancellation.status = 'pending'
        ) AS has_pending_cancellation,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.operational_state = 'operational'
            AND session.status = 'completed'
        ) AS has_completed
    ),
    next_state AS (
      SELECT CASE
        WHEN has_schedule_conflict THEN 'schedule_conflict'
        WHEN awaits_student THEN 'awaiting_student'
        WHEN awaits_consultant THEN 'awaiting_consultant'
        WHEN has_pending_cancellation THEN 'cancellation_requested'
        WHEN has_active THEN 'confirmed'
        WHEN has_completed THEN 'completed'
        WHEN latest_status = 'cancelled' THEN 'cancelled'
        WHEN latest_status = 'declined' THEN 'declined'
        ELSE 'legacy'
      END AS workflow_status
      FROM state
    )
    UPDATE public.consultation_requests AS request
    SET workflow_status = next_state.workflow_status,
        status = CASE
          WHEN next_state.workflow_status = 'completed'
          THEN 'completed'::public.consultation_request_status
          ELSE request.status
        END
    FROM next_state
    WHERE request.id = ${requestId}::uuid
  `
}

async function syncSessionState(transaction, sessionId, previousStatus, newStatus) {
  const rows = await transaction.$queryRaw`
    SELECT consultation_request_id
    FROM public.consultation_sessions
    WHERE id = ${sessionId}::uuid
  `
  const requestId = rows[0]?.consultation_request_id
  if (previousStatus !== newStatus && ['cancelled', 'completed'].includes(newStatus)) {
    const resolution = {
      cancelled: 'appointment_cancelled',
      completed: 'appointment_completed',
    }[newStatus]
    await transaction.consultationScheduleConflicts.updateMany({
      where: { session_id: sessionId, status: 'needs_replacement' },
      data: {
        status: 'cancelled',
        resolution,
        resolved_at: new Date(),
      },
    })
  }
  await refreshRequestWorkflow(transaction, requestId)
}

async function findPendingConflictSource(transaction, sessionId) {
  const rows = await transaction.$queryRaw`
    WITH RECURSIVE lineage(session_id, rescheduled_from) AS (
      SELECT session.id, session.rescheduled_from
      FROM public.consultation_sessions AS session
      WHERE session.id = ${sessionId}::uuid
      UNION
      SELECT parent.id, parent.rescheduled_from
      FROM public.consultation_sessions AS parent
      JOIN lineage AS child ON parent.id = child.rescheduled_from
    )
    SELECT
      conflict.id,
      conflict.session_id,
      conflict.schedule_change_request_id
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN lineage ON lineage.session_id = conflict.session_id
    JOIN public.consultation_sessions AS affected ON affected.id = conflict.session_id
    WHERE conflict.status = 'needs_replacement'
      AND affected.operational_state = 'operational'
    ORDER BY conflict.created_at, conflict.id
    LIMIT 1
  `
  return rows[0] ?? null
}

async function removeConflictFromQueue(transaction, conflict, resolution, actorId, offerSessionId) {
  const updated = await transaction.consultationScheduleConflicts.updateMany({
    where: { id: conflict.id, status: 'needs_replacement' },
    data: {
      status: 'cancelled',
      resolution,
      resolved_at: new Date(),
    },
  })
  if (!updated.count) return false

  const source = await getSessionRow(transaction, conflict.session_id)
  if (source && source.operational_state === 'operational' && source.id !== offerSessionId && activeStatuses.includes(source.status)) {
    const closed = await transaction.consultationSessions.updateMany({
      where: { id: source.id, status: { in: activeStatuses }, ...operationalSession },
      data: { status: 'cancelled' },
    })
    if (!closed.count) throw new Error('The active conflict source could not be closed.')
    await syncSessionState(transaction, source.id, source.status, 'cancelled')
    await addSessionEvent(transaction, {
      sessionId: source.id,
      actorId,
      eventType: 'status_changed',
      previousStatus: source.status,
      newStatus: 'cancelled',
      relatedSessionId: offerSessionId,
    })
  }
  return true
}

async function findScheduleConflictRecords(transaction, sessionId) {
  const rows = await transaction.$queryRaw`
    WITH RECURSIVE lineage(session_id, rescheduled_from) AS (
      SELECT session.id, session.rescheduled_from
      FROM public.consultation_sessions AS session
      WHERE session.id = ${sessionId}::uuid
      UNION
      SELECT parent.id, parent.rescheduled_from
      FROM public.consultation_sessions AS parent
      JOIN lineage AS child ON parent.id = child.rescheduled_from
    ),
    root AS (
      SELECT lineage.session_id AS original_session_id
      FROM lineage
      WHERE lineage.rescheduled_from IS NULL
      LIMIT 1
    )
    SELECT
      conflict.id,
      conflict.session_id,
      conflict.original_session_id,
      conflict.schedule_change_request_id,
      conflict.status,
      source.status AS session_status,
      source.operational_state AS session_operational_state,
      request.status AS schedule_change_request_status,
      request.consultant_id AS schedule_change_consultant_id,
      root.original_session_id AS lineage_original_session_id
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN lineage ON lineage.session_id = conflict.session_id
    JOIN public.consultation_sessions AS source ON source.id = conflict.session_id
    JOIN public.consultant_schedule_change_requests AS request
      ON request.id = conflict.schedule_change_request_id
    CROSS JOIN root
    WHERE source.operational_state = 'operational'
    ORDER BY conflict.created_at DESC, conflict.id
    FOR UPDATE OF conflict, source, request
  `
  return rows
}

async function findApprovedScheduleChangeRequests(transaction, consultantId) {
  return transaction.$queryRaw`
    SELECT request.id, request.status
    FROM public.consultant_schedule_change_requests AS request
    WHERE request.consultant_id = ${consultantId}::uuid
      AND request.status = 'approved_pending_resolution'
    FOR UPDATE
  `
}

async function findActiveRescheduleAncestors(transaction, sessionId) {
  const rows = await transaction.$queryRaw`
    WITH RECURSIVE lineage(session_id, rescheduled_from) AS (
      SELECT session.id, session.rescheduled_from
      FROM public.consultation_sessions AS session
      WHERE session.id = ${sessionId}::uuid
      UNION
      SELECT parent.id, parent.rescheduled_from
      FROM public.consultation_sessions AS parent
      JOIN lineage AS child ON parent.id = child.rescheduled_from
    )
    SELECT ancestor.id AS session_id, ancestor.status
    FROM lineage
    JOIN public.consultation_sessions AS ancestor ON ancestor.id = lineage.session_id
    WHERE ancestor.id <> ${sessionId}::uuid
      AND ancestor.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
      AND ancestor.operational_state = 'operational'
    FOR UPDATE OF ancestor
  `
  return rows
}

async function isScheduleConflictExpected(transaction, session) {
  const rows = await transaction.$queryRaw`
    SELECT (
      EXISTS (
        SELECT 1
        FROM public.consultation_effective_schedule_time_zones(
          ${session.assigned_consultant_id}::uuid,
          ${session.starts_at}::timestamptz,
          ${session.ends_at}::timestamptz,
          false
        ) AS active_schedule
        WHERE active_schedule.time_zone = ${session.time_zone}::text
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.consultation_effective_schedule_time_zones(
          ${session.assigned_consultant_id}::uuid,
          ${session.starts_at}::timestamptz,
          ${session.ends_at}::timestamptz,
          true
        ) AS proposed_schedule
        WHERE proposed_schedule.time_zone = ${session.time_zone}::text
      )
    ) AS schedule_conflict_expected
  `
  if (!rows[0]) throw new Error('Schedule conflict validation returned no result.')
  return Boolean(rows[0].schedule_conflict_expected)
}

export default class ConsultationsRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async listSubjects() {
    return this.prisma.consultationSubjects.findMany({
      where: { active: true },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, sort_order: true },
    })
  }

  async getConsultantSchedule(consultantId) {
    const profile = await this.prisma.consultantProfiles.findUnique({
      where: { user_id: consultantId },
      select: { user_id: true, full_name: true, active: true, schedule_revision: true },
    })
    if (!profile) return null
    const earliestPeriod = new Date()
    earliestPeriod.setUTCDate(earliestPeriod.getUTCDate() - 7)
    earliestPeriod.setUTCHours(0, 0, 0, 0)
    const [workingHours, subjects, schedulePeriods] = await this.prisma.$transaction([
      this.prisma.consultantWorkingHours.findMany({
        where: { consultant_id: consultantId },
        orderBy: [{ iso_weekday: 'asc' }, { starts_local: 'asc' }],
        select: { id: true, iso_weekday: true, starts_local: true, ends_local: true, time_zone: true },
      }),
      this.prisma.consultantSubjects.findMany({
        where: { consultant_id: consultantId, subject: { active: true } },
        orderBy: { subject_id: 'asc' },
        select: { subject_id: true, subject: { select: { name: true } } },
      }),
      this.prisma.consultantSchedulePeriods.findMany({
        where: {
          consultant_id: consultantId,
          week_start: { gte: earliestPeriod },
        },
        orderBy: { week_start: 'asc' },
        select: { week_start: true, time_zone: true, schedule: true, revision: true },
      }),
    ])
    return {
      ...profile,
      schedule_revision: profile.schedule_revision.toString(),
      working_hours: workingHours.map((entry) => ({
        ...entry,
        starts_local: entry.starts_local.toISOString().slice(11, 23),
        ends_local: entry.ends_local.toISOString().slice(11, 23),
      })),
      schedule_periods: schedulePeriods.map((period) => ({
        ...period,
        week_start: period.week_start.toISOString().slice(0, 10),
        revision: period.revision.toString(),
      })),
      subjects,
    }
  }

  async submitScheduleChange(consultantId, { scope, week_start: weekStart = null, schedule }) {
    try {
      return await this.prisma.$transaction(async (transaction) => {
        await lockConsultants(transaction, [consultantId])
        const profile = await transaction.consultantProfiles.findUnique({
          where: { user_id: consultantId },
          select: { active: true, schedule_revision: true },
        })
        if (!profile?.active) return null

        const unresolved = await transaction.consultantScheduleChangeRequests.findFirst({
          where: {
            consultant_id: consultantId,
            status: { in: ['pending_admin', 'approved_pending_resolution'] },
          },
          select: { id: true },
        })
        if (unresolved) return { conflict: true }

        const period = scope === 'weekly_exception'
          ? await transaction.consultantSchedulePeriods.findUnique({
            where: {
              consultant_id_week_start: {
                consultant_id: consultantId,
                week_start: new Date(`${weekStart}T00:00:00.000Z`),
              },
            },
            select: { revision: true },
          })
          : null
        const baseScheduleRevision = scope === 'weekly_exception'
          ? period?.revision ?? 0n
          : profile.schedule_revision

        const request = await transaction.consultantScheduleChangeRequests.create({
          data: {
            consultant_id: consultantId,
            scope,
            week_start: weekStart ? new Date(`${weekStart}T00:00:00.000Z`) : null,
            schedule_period_id: null,
            proposed_schedule: schedule,
            base_schedule_revision: baseScheduleRevision,
            status: 'pending_admin',
          },
          select: {
            id: true,
            scope: true,
            week_start: true,
            status: true,
            proposed_schedule: true,
            base_schedule_revision: true,
            requested_at: true,
          },
        })
        const admins = await transaction.userRoles.findMany({
          where: { role: 'admin' },
          select: { user_id: true },
        })
        for (const admin of admins) {
          await addNotification(transaction, {
            recipient_user_id: admin.user_id,
            event_key: `schedule-change-submitted:${request.id}:${admin.user_id}`,
            event_type: 'schedule_change_submitted',
            payload: { schedule_change_request_id: request.id },
          })
        }
        return {
          ...request,
          week_start: request.week_start?.toISOString().slice(0, 10) ?? null,
          base_schedule_revision: request.base_schedule_revision.toString(),
        }
      })
    } catch (error) {
      if (isUnresolvedScheduleRequestUniqueError(error)) return { conflict: true }
      throw error
    }
  }

  async listScheduleChanges(query) {
    const where = query.status ? { status: query.status } : {}
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultantScheduleChangeRequests.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ requested_at: 'desc' }, { id: 'desc' }],
        include: {
          consultant: { select: { user_id: true, full_name: true, active: true } },
          schedule_period: {
            select: { week_start: true, time_zone: true, revision: true },
          },
        },
      }),
      this.prisma.consultantScheduleChangeRequests.count({ where }),
    ])
    const result = paginatedResponse(data, total, query)
    return {
      ...result,
      data: result.data.map((request) => ({
        ...request,
        base_schedule_revision: request.base_schedule_revision.toString(),
        schedule_period: request.schedule_period
          ? {
            ...request.schedule_period,
            week_start: request.schedule_period.week_start.toISOString().slice(0, 10),
            revision: request.schedule_period.revision.toString(),
          }
          : null,
      })),
    }
  }

  async decideScheduleChange(adminId, requestId, approve, rejectionReason = null) {
    return this.prisma.$transaction(async (transaction) => {
      const requestSnapshot = await transaction.consultantScheduleChangeRequests.findUnique({
        where: { id: requestId },
        select: { consultant_id: true },
      })
      if (!requestSnapshot) return { missing: true }
      await lockConsultants(transaction, [requestSnapshot.consultant_id])
      const change = await transaction.consultantScheduleChangeRequests.findUnique({
        where: { id: requestId },
      })
      if (!change || change.status !== 'pending_admin') return { conflict: true }
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: change.consultant_id },
        select: { schedule_revision: true },
      })
      if (!profile) return { conflict: true }
      const period = change.scope === 'weekly_exception' && change.week_start
        ? await transaction.consultantSchedulePeriods.findUnique({
          where: {
            consultant_id_week_start: {
              consultant_id: change.consultant_id,
              week_start: change.week_start,
            },
          },
          select: { schedule: true, revision: true },
        })
        : null
      const workingHours = await transaction.consultantWorkingHours.findMany({
        where: { consultant_id: change.consultant_id },
        orderBy: [{ iso_weekday: 'asc' }, { starts_local: 'asc' }],
        select: { iso_weekday: true, starts_local: true, ends_local: true, time_zone: true },
      })
      const recurringSchedule = scheduleFromWorkingHours(workingHours)
      const oldSchedule = period?.schedule ?? recurringSchedule
      const currentRevision = change.scope === 'weekly_exception'
        ? period?.revision ?? 0n
        : profile.schedule_revision
      if (currentRevision !== change.base_schedule_revision) {
        const reviewedAt = new Date()
        const stale = await transaction.consultantScheduleChangeRequests.updateMany({
          where: { id: requestId, status: 'pending_admin' },
          data: {
            status: 'stale',
            reviewed_by: adminId,
            reviewed_at: reviewedAt,
            approved_at: null,
            activated_at: null,
          },
        })
        if (!stale.count) return { conflict: true }
        await transaction.consultantScheduleHistory.create({
          data: {
            consultant_id: change.consultant_id,
            request_id: requestId,
            actor_user_id: adminId,
            action: 'stale',
            previous_schedule: oldSchedule,
            next_schedule: oldSchedule,
            reason: 'The active schedule changed after this request was submitted.',
          },
        })
        await addNotification(transaction, {
          recipient_user_id: change.consultant_id,
          event_key: `schedule-change-decision:${requestId}`,
          event_type: 'schedule_change_decision',
          payload: { request_id: requestId, decision: 'stale' },
        })
        return {
          stale: true,
          status: 'stale',
          reviewed_at: reviewedAt,
          approved_at: null,
        }
      }

      const reviewedAt = new Date()
      const status = approve ? 'approved_pending_resolution' : 'rejected'
      const changed = await transaction.consultantScheduleChangeRequests.updateMany({
        where: { id: requestId, status: 'pending_admin' },
        data: {
          status,
          rejection_reason: approve ? null : rejectionReason?.trim() || null,
          reviewed_by: adminId,
          reviewed_at: reviewedAt,
          approved_at: approve ? reviewedAt : null,
          activated_at: null,
        },
      })
      if (!changed.count) return { conflict: true }

      await transaction.consultantScheduleHistory.create({
        data: {
          consultant_id: change.consultant_id,
          request_id: requestId,
          actor_user_id: adminId,
          action: status,
          previous_schedule: oldSchedule,
          next_schedule: approve ? change.proposed_schedule : oldSchedule,
          reason: rejectionReason?.trim() || null,
        },
      })
      await addNotification(transaction, {
        recipient_user_id: change.consultant_id,
        event_key: `schedule-change-decision:${requestId}`,
        event_type: 'schedule_change_decision',
        payload: { request_id: requestId, decision: status },
      })
      let decidedStatus = status
      if (approve) {
        await this.discoverScheduleConflicts(transaction, change)
        const activation = await this.activateScheduleChange(transaction, requestId)
        if (activation) decidedStatus = 'activated'
      }
      return {
        decided: true,
        request_id: requestId,
        status: decidedStatus,
        reviewed_at: reviewedAt,
        approved_at: approve ? reviewedAt : null,
      }
    })
  }

  async discoverScheduleConflicts(transaction, change) {
    const inserted = await transaction.$queryRaw`
      WITH RECURSIVE candidates AS (
        SELECT
          session.id,
          session.rescheduled_from,
          session.consultation_request_id,
          session.assigned_consultant_id,
          session.starts_at,
          session.ends_at,
          session.time_zone,
          session.status,
          session.created_at
        FROM public.consultation_sessions AS session
        WHERE session.assigned_consultant_id = ${change.consultant_id}::uuid
          AND session.starts_at > now()
          AND session.operational_state = 'operational'
          AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
      ),
      lineage(candidate_id, ancestor_id, parent_id, path) AS (
        SELECT
          candidate.id,
          candidate.id,
          candidate.rescheduled_from,
          ARRAY[candidate.id]::uuid[]
        FROM candidates AS candidate
        UNION ALL
        SELECT
          lineage.candidate_id,
          parent.id,
          parent.rescheduled_from,
          lineage.path || parent.id
        FROM lineage
        JOIN public.consultation_sessions AS parent
          ON parent.id = lineage.parent_id
        WHERE NOT parent.id = ANY(lineage.path)
      ),
      roots AS (
        SELECT DISTINCT ON (lineage.candidate_id)
          lineage.candidate_id,
          lineage.ancestor_id AS original_session_id
        FROM lineage
        WHERE lineage.parent_id IS NULL
        ORDER BY lineage.candidate_id, cardinality(lineage.path) DESC
      ),
      active_lineages AS (
        SELECT DISTINCT ON (roots.original_session_id)
          roots.original_session_id,
          root.created_at AS original_booking_at,
          candidate.id AS session_id,
          candidate.assigned_consultant_id,
          candidate.starts_at,
          candidate.ends_at,
          candidate.time_zone
        FROM roots
        JOIN candidates AS candidate ON candidate.id = roots.candidate_id
        JOIN public.consultation_sessions AS root
          ON root.id = roots.original_session_id
        ORDER BY
          roots.original_session_id,
          CASE candidate.status
            WHEN 'scheduled' THEN 0
            WHEN 'awaiting_consultant' THEN 1
            ELSE 2
          END,
          candidate.created_at DESC,
          candidate.id DESC
      )
      INSERT INTO public.consultation_schedule_conflicts (
        consultant_id,
        session_id,
        schedule_change_request_id
      )
      SELECT
        active.assigned_consultant_id,
        active.session_id,
        ${change.id}::uuid
      FROM active_lineages AS active
      WHERE EXISTS (
        SELECT 1
        FROM public.consultation_effective_schedule_time_zones(
          active.assigned_consultant_id,
          active.starts_at,
          active.ends_at,
          false
        ) AS active_schedule
        WHERE active_schedule.time_zone = active.time_zone
      )
        AND NOT EXISTS (
          SELECT 1
          FROM public.consultation_effective_schedule_time_zones(
            active.assigned_consultant_id,
            active.starts_at,
            active.ends_at,
            true
          ) AS proposed_schedule
          WHERE proposed_schedule.time_zone = active.time_zone
        )
      ON CONFLICT DO NOTHING
      RETURNING id, session_id, original_session_id
    `
    if (inserted.length === 0) return inserted

    const conflictIds = inserted.map(({ id }) => id)
    const affectedStudents = await transaction.$queryRaw`
      SELECT
        conflict.id,
        conflict.session_id,
        conflict.original_session_id,
        session.consultation_request_id,
        request.user_id
      FROM public.consultation_schedule_conflicts AS conflict
      JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
      JOIN public.consultation_requests AS request ON request.id = session.consultation_request_id
      WHERE conflict.id = ANY(${conflictIds}::uuid[])
    `
    const notifications = affectedStudents.flatMap((row) => [
      {
        recipient_user_id: change.consultant_id,
        event_key: `schedule-conflict:${change.id}:${row.original_session_id}:${change.consultant_id}`,
        event_type: 'schedule_conflict',
        request_id: row.consultation_request_id,
        session_id: row.session_id,
        payload: { conflict_id: row.id, session_id: row.session_id },
      },
      {
        recipient_user_id: row.user_id,
        event_key: `schedule-conflict:${change.id}:${row.original_session_id}:${row.user_id}`,
        event_type: 'schedule_conflict',
        request_id: row.consultation_request_id,
        session_id: row.session_id,
        payload: { conflict_id: row.id, session_id: row.session_id },
      },
    ])
    if (notifications.length) {
      await transaction.inAppNotifications.createMany({
        data: notifications,
        skipDuplicates: true,
      })
    }
    return inserted
  }

  async activateScheduleChange(transaction, requestId) {
    const rows = await transaction.$queryRaw`
      SELECT public.activate_consultation_schedule_change(${requestId}::uuid) AS activated
    `
    return Boolean(rows[0]?.activated)
  }

  async getBookingSettings() {
    const rows = await this.prisma.$queryRaw`
      SELECT singleton, booking_window_days,
        extract(epoch FROM minimum_notice) / 60 AS minimum_notice_minutes,
        break_minutes, updated_at
      FROM public.consultation_booking_settings
      WHERE singleton
    `
    return rows[0] ?? null
  }

  async updateBookingSettings(data) {
    const rows = await this.prisma.$queryRaw`
      UPDATE public.consultation_booking_settings
      SET booking_window_days = ${data.booking_window_days},
          minimum_notice = make_interval(mins => ${data.minimum_notice_minutes}),
          break_minutes = ${data.break_minutes},
          updated_at = now()
      WHERE singleton
      RETURNING singleton, booking_window_days,
        extract(epoch FROM minimum_notice) / 60 AS minimum_notice_minutes,
        break_minutes, updated_at
    `
    return rows[0] ?? null
  }

  async queryAvailabilitySlots({ subjectIds, from, through, durationMinutes }) {
    const settings = await loadBookingSettings(this.prisma)
    const rows = await this.prisma.$queryRaw`
      WITH settings AS (
        SELECT
          ${settings.booking_window_days}::integer AS booking_window_days,
          ${settings.minimum_notice}::interval AS minimum_notice,
          ${settings.break_minutes}::integer AS break_minutes
      ),
      bounds AS (
        SELECT
          greatest(${from}::timestamptz, now() + settings.minimum_notice) AS first_time,
          least(${through}::timestamptz, now() + make_interval(days => settings.booking_window_days)) AS last_time,
          settings.break_minutes
        FROM settings
      ),
      candidates AS (
        SELECT generate_series(
          to_timestamp(ceil(extract(epoch FROM bounds.first_time) / 900) * 900),
          bounds.last_time - make_interval(mins => ${durationMinutes}),
          interval '15 minutes'
        ) AS starts_at, bounds.break_minutes
        FROM bounds
        WHERE bounds.last_time > bounds.first_time
          AND ${through}::timestamptz - ${from}::timestamptz <= interval '31 days'
      )
      SELECT profile.user_id AS consultant_id,
        profile.full_name AS display_name,
        candidates.starts_at,
        candidates.starts_at + make_interval(mins => ${durationMinutes}) AS ends_at,
        effective_schedule.time_zone
      FROM candidates
      JOIN public.consultant_profiles AS profile ON profile.active
      CROSS JOIN LATERAL public.consultation_effective_schedule_time_zones(
        profile.user_id,
        candidates.starts_at,
        candidates.starts_at + make_interval(mins => ${durationMinutes}),
        true
      ) AS effective_schedule
      WHERE cardinality(${subjectIds}::text[]) = (
        SELECT count(DISTINCT eligibility.subject_id)::integer
        FROM public.consultant_subjects AS eligibility
        JOIN public.consultation_subjects AS subject
          ON subject.id = eligibility.subject_id AND subject.active
        WHERE eligibility.consultant_id = profile.user_id
          AND eligibility.subject_id = ANY(${subjectIds}::text[])
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.consultation_sessions AS existing
        WHERE existing.assigned_consultant_id = profile.user_id
          AND existing.operational_state = 'operational'
          AND existing.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
          AND existing.starts_at < candidates.starts_at
            + make_interval(mins => ${durationMinutes} + candidates.break_minutes)
          AND existing.ends_at + make_interval(mins => candidates.break_minutes) > candidates.starts_at
      )
      ORDER BY candidates.starts_at, profile.full_name, effective_schedule.time_zone
    `
    return rows
  }

  async listAvailability({ subjectIds, from, through, durationMinutes }) {
    return this.queryAvailabilitySlots({ subjectIds, from, through, durationMinutes })
  }

  async listAvailabilityDates({ subjectIds, from, through, durationMinutes }) {
    const slots = await this.queryAvailabilitySlots({ subjectIds, from, through, durationMinutes })
    return [...new Set(slots.map(({ starts_at, time_zone }) => (
      zonedDate(starts_at, time_zone)
    )))].sort()
  }

  async createBooking(studentId, data) {
    return this.prisma.$transaction(async (transaction) => {
      await lockConsultants(transaction, [data.consultant_id])
      const student = await transaction.appUsers.findUnique({
        where: { id: studentId },
        select: { email: true, disabled_at: true, email_verified_at: true },
      })
      if (!student || student.disabled_at || !student.email) return { invalidStudent: true }
      const endAt = new Date(data.starts_at.getTime() + data.duration_minutes * 60_000)
      const valid = await validateSlot(transaction, {
        consultantId: data.consultant_id,
        startsAt: data.starts_at,
        endsAt: endAt,
        subjectIds: data.subject_ids,
        allowedDurations: true,
        timeZone: data.time_zone,
        applyStagedSchedule: true,
      })
      if (!valid) return { unavailable: true }

      const request = await transaction.consultationRequests.create({
        data: {
          user_id: studentId,
          account_name: data.account_name,
          account_email: student.email,
          topic: data.topic,
          grade_level: data.grade_level,
          intended_term: data.intended_term,
          target_countries: data.target_countries,
          background: data.background,
          questions: data.questions,
          preferred_contact_method: data.preferred_contact_method,
          contact_detail: data.contact_detail || null,
          workflow_status: 'awaiting_consultant',
          subjects: { create: data.subject_ids.map((subject_id) => ({ subject_id })) },
        },
        select: { id: true },
      })
      const session = await transaction.consultationSessions.create({
        data: {
          consultation_request_id: request.id,
          assigned_consultant_id: data.consultant_id,
          starts_at: data.starts_at,
          ends_at: endAt,
          time_zone: data.time_zone,
          status: 'awaiting_consultant',
          operational_state: 'operational',
        },
        select: { id: true },
      })
      await refreshRequestWorkflow(transaction, request.id)
      await addSessionEvent(transaction, {
        sessionId: session.id,
        actorId: studentId,
        eventType: 'booking_submitted',
        newStatus: 'awaiting_consultant',
      })
      await addNotification(transaction, {
        recipient_user_id: data.consultant_id,
        event_key: `booking-submitted:${session.id}`,
        event_type: 'booking_submitted',
        request_id: request.id,
        session_id: session.id,
        payload: { request_id: request.id, session_id: session.id },
      })
      return { session: await getSessionForUser(transaction, session.id, { id: studentId, roles: ['student'] }) }
    })
  }

  async listRequests(user, query) {
    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.workflow_status ? { workflow_status: query.workflow_status } : {}),
      ...(user.roles.includes('admin')
        ? {}
        : user.roles.includes('consultant')
          ? {
            sessions: {
              some: {
                assigned_consultant_id: user.id,
                assigned_consultant: { active: true },
              },
            },
          }
          : { user_id: user.id }),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationRequests.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        include: {
          subjects: { select: { subject_id: true, subject: { select: { name: true } } } },
          sessions: {
            where: user.roles.includes('admin') ? undefined : { operational_state: { not: 'unclassified' } },
            orderBy: [{ created_at: 'desc' }],
            select: { id: true, assigned_consultant_id: true, starts_at: true, ends_at: true, status: true, operational_state: true },
          },
        },
      }),
      this.prisma.consultationRequests.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  async listAdminConsultations(query) {
    const sessionFilters = {
      ...(query.consultant_id ? { assigned_consultant_id: query.consultant_id } : {}),
      ...(query.session_status ? { status: query.session_status } : {}),
      ...((query.session_from || query.session_through) ? {
        starts_at: {
          ...(query.session_from ? { gte: query.session_from } : {}),
          ...(query.session_through ? { lt: query.session_through } : {}),
        },
      } : {}),
    }
    const hasSessionFilters = Object.keys(sessionFilters).length > 0
    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.workflow_status ? { workflow_status: query.workflow_status } : {}),
      ...((query.from || query.through) ? {
        created_at: {
          ...(query.from ? { gte: query.from } : {}),
          ...(query.through ? { lt: query.through } : {}),
        },
      } : {}),
      ...(hasSessionFilters ? { sessions: { some: sessionFilters } } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationRequests.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          user_id: true,
          status: true,
          workflow_status: true,
          created_at: true,
          user: {
            select: { id: true, profile: { select: { display_name: true } } },
          },
          subjects: {
            select: { subject_id: true, subject: { select: { name: true } } },
          },
          sessions: {
            orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              assigned_consultant_id: true,
              starts_at: true,
              ends_at: true,
              time_zone: true,
              status: true,
              operational_state: true,
              meeting_url: true,
              assigned_at: true,
              consultant_responded_at: true,
              rescheduled_from: true,
              assigned_consultant: { select: { full_name: true, active: true } },
              cancellation_requests: {
                where: { status: 'pending' },
                select: { id: true, requested_by: true, reason: true, requested_at: true, status: true },
              },
              events: {
                orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
                select: { id: true, actor_user_id: true, event_type: true, previous_status: true, new_status: true, occurred_at: true },
              },
            },
          },
        },
      }),
      this.prisma.consultationRequests.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  async getAdminConsultation(requestId) {
    return this.prisma.consultationRequests.findUnique({
      where: { id: requestId },
      select: {
        id: true,
        user_id: true,
        topic: true,
        grade_level: true,
        intended_term: true,
        target_countries: true,
        background: true,
        questions: true,
        preferred_contact_method: true,
        status: true,
        workflow_status: true,
        created_at: true,
        user: {
          select: { id: true, profile: { select: { display_name: true } } },
        },
        subjects: {
          select: { subject_id: true, subject: { select: { name: true } } },
        },
        sessions: {
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            assigned_consultant_id: true,
            starts_at: true,
            ends_at: true,
            time_zone: true,
            status: true,
            operational_state: true,
            meeting_url: true,
            created_at: true,
            assigned_at: true,
            consultant_responded_at: true,
            rescheduled_from: true,
            assigned_consultant: {
              select: { full_name: true, active: true },
            },
            cancellation_requests: {
              orderBy: [{ requested_at: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                requested_by: true,
                reason: true,
                status: true,
                requested_at: true,
                decided_by: true,
                decided_at: true,
              },
            },
            events: {
              orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                actor_user_id: true,
                event_type: true,
                previous_status: true,
                new_status: true,
                occurred_at: true,
              },
            },
          },
        },
      },
    })
  }

  async getAdminInteractionHistory(requestId, query) {
    const request = await this.prisma.consultationRequests.findUnique({
      where: { id: requestId },
      select: { id: true },
    })
    if (!request) return null

    const skip = (query.page - 1) * query.limit
    const take = skip + query.limit
    const sessionWhere = { session: { consultation_request_id: requestId } }
    const [events, eventCount, messages, messageCount] = await this.prisma.$transaction([
      this.prisma.consultationSessionEvents.findMany({
        where: sessionWhere,
        take,
        orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          session_id: true,
          actor_user_id: true,
          event_type: true,
          previous_status: true,
          new_status: true,
          related_session_id: true,
          occurred_at: true,
        },
      }),
      this.prisma.consultationSessionEvents.count({ where: sessionWhere }),
      this.prisma.consultationMessages.findMany({
        where: { session: { consultation_request_id: requestId } },
        take,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          session_id: true,
          sender_user_id: true,
          content: true,
          created_at: true,
          sender: {
            select: { profile: { select: { display_name: true } } },
          },
        },
      }),
      this.prisma.consultationMessages.count({
        where: { session: { consultation_request_id: requestId } },
      }),
    ])

    const timeline = [
      ...events.map((event) => ({ ...event, type: 'lifecycle_event', occurred_at: event.occurred_at })),
      ...messages.map((message) => ({
        ...message,
        type: 'message',
        occurred_at: message.created_at,
      })),
    ].sort((left, right) => left.occurred_at - right.occurred_at || left.id.localeCompare(right.id))

    return paginatedResponse(timeline.slice(skip, take), eventCount + messageCount, query)
  }

  async createParticipantMessage(user, sessionId, content) {
    return this.prisma.$transaction(async (transaction) => {
      const session = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: {
          assigned_consultant_id: true,
          assigned_consultant: { select: { active: true } },
          request: { select: { user_id: true } },
        },
      })
      if (!session) return { missing: true }
      if (!await lockOperationalSession(transaction, sessionId)) return { forbidden: true }

      const isStudent = user.roles.includes('student') && session.request.user_id === user.id
      const isConsultant = user.roles.includes('consultant')
        && session.assigned_consultant_id === user.id
        && session.assigned_consultant?.active === true
      if (!isStudent && !isConsultant) return { forbidden: true }

      const message = await transaction.consultationMessages.create({
        data: {
          session_id: sessionId,
          sender_user_id: user.id,
          content,
        },
        select: {
          id: true,
          session_id: true,
          sender_user_id: true,
          content: true,
          created_at: true,
        },
      })
      return { message }
    })
  }

  async getRequest(user, requestId) {
    const request = await this.prisma.consultationRequests.findUnique({
      where: { id: requestId },
      include: {
        subjects: { select: { subject_id: true, subject: { select: { name: true } } } },
        sessions: {
          where: user.roles.includes('admin') ? undefined : { operational_state: { not: 'unclassified' } },
          orderBy: [{ created_at: 'asc' }],
          select: {
            id: true, assigned_consultant_id: true, starts_at: true,
            ends_at: true, status: true, time_zone: true, operational_state: true,
          },
        },
      },
    })
    if (!request) return null
    if (user.roles.includes('admin') || (user.roles.includes('student') && request.user_id === user.id)) return request
    if (
      user.roles.includes('consultant')
      && request.sessions.some((session) => session.assigned_consultant_id === user.id)
    ) {
      const profile = await this.prisma.consultantProfiles.findUnique({
        where: { user_id: user.id },
        select: { active: true },
      })
      if (profile?.active) return request
    }
    return null
  }

  async listSessions(user, query) {
    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(user.roles.includes('admin')
        ? {}
        : user.roles.includes('consultant')
          ? { assigned_consultant_id: user.id, assigned_consultant: { active: true }, operational_state: { in: ['operational', 'historical'] } }
          : { request: { user_id: user.id }, operational_state: { in: ['operational', 'historical'] } }),
    }
    const [sessionIds, total] = await this.prisma.$transaction([
      this.prisma.consultationSessions.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ starts_at: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
      this.prisma.consultationSessions.count({ where }),
    ])
    const rows = []
    for (const { id } of sessionIds) {
      const row = await this.prisma.$transaction((transaction) => getSessionForUser(transaction, id, user))
      if (row) rows.push(row)
    }
    return paginatedResponse(rows, total, query)
  }

  getSession(user, sessionId) {
    return this.prisma.$transaction((transaction) => getSessionForUser(transaction, sessionId, user))
  }

  async listSessionEvents(user, sessionId) {
    const session = await this.getSession(user, sessionId)
    if (!session) return null
    return this.prisma.consultationSessionEvents.findMany({
      where: { session_id: sessionId },
      orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        actor_user_id: true,
        event_type: true,
        previous_status: true,
        new_status: true,
        related_session_id: true,
        occurred_at: true,
      },
    })
  }

  async listCancellations(user, sessionId, query) {
    const session = await this.getSession(user, sessionId)
    if (!session) return null
    const where = {
      session_id: sessionId,
      ...(query.status ? { status: query.status } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationCancellationRequests.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ requested_at: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          session_id: true,
          requested_by: true,
          reason: true,
          status: true,
          requested_at: true,
          decided_by: true,
          decided_at: true,
        },
      }),
      this.prisma.consultationCancellationRequests.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  async listScheduleConflicts(consultantId, isAdmin, query) {
    const where = {
      ...(isAdmin ? {} : {
        consultant_id: consultantId,
        consultant: { active: true },
        session: { operational_state: 'operational' },
      }),
      ...(query.status ? { status: query.status } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationScheduleConflicts.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ original_booking_at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          consultant_id: true,
          session_id: true,
          schedule_change_request_id: true,
          status: true,
          created_at: true,
          resolved_at: true,
          session: {
            select: {
              starts_at: true,
              ends_at: true,
              time_zone: true,
              created_at: true,
              status: true,
              operational_state: true,
              request: { select: { id: true, account_name: true, topic: true, user_id: true } },
            },
          },
          placement_preference: {
            select: { willing: true, availability: true, updated_at: true },
          },
        },
      }),
      this.prisma.consultationScheduleConflicts.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  async listStudentScheduleConflicts(studentId, query) {
    const where = {
      status: 'needs_replacement',
      session: {
        request: { user_id: studentId },
        starts_at: { gt: new Date() },
        status: { in: activeStatuses },
        operational_state: 'operational',
      },
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationScheduleConflicts.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ original_booking_at: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          consultant_id: true,
          status: true,
          created_at: true,
          session: {
            select: {
              id: true,
              starts_at: true,
              ends_at: true,
              time_zone: true,
              status: true,
              request: { select: { id: true, topic: true } },
            },
          },
          placement_preference: {
            select: { willing: true, availability: true, updated_at: true },
          },
        },
      }),
      this.prisma.consultationScheduleConflicts.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  async setScheduleConflictPreference(studentId, conflictId, data) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationScheduleConflicts.findFirst({
        where: {
          id: conflictId,
          status: 'needs_replacement',
          session: {
            request: { user_id: studentId },
            starts_at: { gt: new Date() },
            status: { in: activeStatuses },
            operational_state: 'operational',
          },
        },
        select: { consultant_id: true, session_id: true },
      })
      if (!snapshot) return { missing: true }
      await lockConsultants(transaction, [snapshot.consultant_id])
      if (!await lockOperationalSession(transaction, snapshot.session_id)) return { missing: true }
      const conflict = await transaction.consultationScheduleConflicts.findFirst({
        where: {
          id: conflictId,
          status: 'needs_replacement',
          session: {
            request: { user_id: studentId },
            starts_at: { gt: new Date() },
            status: { in: activeStatuses },
            operational_state: 'operational',
          },
        },
        select: {
          id: true,
          consultant_id: true,
          session_id: true,
          session: { select: { consultation_request_id: true } },
        },
      })
      if (!conflict) return { conflict: true }
      const preference = await transaction.consultationScheduleConflictPreferences.upsert({
        where: { conflict_id: conflictId },
        create: {
          conflict_id: conflictId,
          willing: data.willing,
          availability: data.willing
            ? data.availability.map((window) => ({
              starts_at: window.starts_at.toISOString(),
              ends_at: window.ends_at.toISOString(),
            }))
            : [],
        },
        update: {
          willing: data.willing,
          availability: data.willing
            ? data.availability.map((window) => ({
              starts_at: window.starts_at.toISOString(),
              ends_at: window.ends_at.toISOString(),
            }))
            : [],
          updated_at: new Date(),
        },
        select: { conflict_id: true, willing: true, availability: true, updated_at: true },
      })
      await addNotification(transaction, {
        recipient_user_id: conflict.consultant_id,
        event_key: `schedule-conflict-preference:${conflictId}:${preference.updated_at.toISOString()}`,
        event_type: 'schedule_conflict',
        request_id: conflict.session.consultation_request_id,
        session_id: conflict.session_id,
        payload: { conflict_id: conflictId, willing: preference.willing },
      })
      return { preference }
    })
  }

  async consultantDecision(consultantId, sessionId, decision) {
    const staleCounterproposalAcceptance = Symbol('stale-counterproposal-acceptance')
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { assigned_consultant_id: true },
      })
      if (!snapshot || snapshot.assigned_consultant_id !== consultantId) return { missing: true }
      await lockConsultants(transaction, [consultantId])
      if (!await lockOperationalSession(transaction, sessionId)) return { conflict: true }
      const session = await transaction.consultationSessions.findFirst({
        where: { id: sessionId, assigned_consultant_id: consultantId },
        select: { id: true, consultation_request_id: true, starts_at: true, ends_at: true, status: true, operational_state: true, rescheduled_from: true },
      })
      if (!session || session.operational_state !== 'operational' || session.status !== 'awaiting_consultant') return { conflict: true }
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: consultantId },
        select: { active: true },
      })
      if (!profile?.active) return { forbidden: true }
      const request = await transaction.consultationRequests.findUnique({
        where: { id: session.consultation_request_id },
        select: { user_id: true },
      })
      if (!request) return { missing: true }
      const conflictRecords = await findScheduleConflictRecords(transaction, session.id)
      const scheduleConflicts = conflictRecords.filter(
        ({ status }) => status === 'needs_replacement',
      )

      if (decision.decision === 'propose') {
        const subjects = await transaction.consultationRequestSubjects.findMany({
          where: { request_id: session.consultation_request_id },
          select: { subject_id: true },
        })
        const endAt = decision.ends_at
        const valid = await validateSlot(transaction, {
          consultantId,
          startsAt: decision.starts_at,
          endsAt: endAt,
          subjectIds: subjects.map(({ subject_id }) => subject_id),
          excludeSessionId: session.id,
          timeZone: decision.time_zone,
          applyStagedSchedule: scheduleConflicts.length > 0,
        })
        if (!valid) return { unavailable: true }
        const changed = await transaction.consultationSessions.updateMany({
          where: { id: session.id, status: 'awaiting_consultant' },
          data: { status: 'rescheduled', consultant_responded_at: new Date() },
        })
        if (!changed.count) return { conflict: true }
        await syncSessionState(transaction, session.id, 'awaiting_consultant', 'rescheduled')
        const proposal = await transaction.consultationSessions.create({
          data: {
            consultation_request_id: session.consultation_request_id,
            assigned_consultant_id: consultantId,
            rescheduled_from: session.id,
            starts_at: decision.starts_at,
            ends_at: endAt,
            time_zone: decision.time_zone,
            status: 'awaiting_student',
            operational_state: 'operational',
          },
          select: { id: true },
        })
        await refreshRequestWorkflow(transaction, session.consultation_request_id)
        await addSessionEvent(transaction, {
          sessionId: session.id,
          actorId: consultantId,
          eventType: 'reschedule_proposed',
          previousStatus: 'awaiting_consultant',
          newStatus: 'rescheduled',
          relatedSessionId: proposal.id,
        })
        await addSessionEvent(transaction, {
          sessionId: proposal.id,
          actorId: consultantId,
          eventType: 'reschedule_proposed',
          newStatus: 'awaiting_student',
          relatedSessionId: session.id,
        })
        await addNotification(transaction, {
          recipient_user_id: request.user_id,
          event_key: `reschedule-proposed:${proposal.id}`,
          event_type: 'reschedule_proposed',
          request_id: session.consultation_request_id,
          session_id: proposal.id,
          payload: { session_id: proposal.id },
        })
        return { session: await getSessionForUser(transaction, proposal.id, { id: consultantId, roles: ['consultant'] }) }
      }

      if (decision.decision === 'accept') {
        const approvedScheduleChanges = await findApprovedScheduleChangeRequests(
          transaction,
          consultantId,
        )
        const subjects = await transaction.consultationRequestSubjects.findMany({
          where: { request_id: session.consultation_request_id },
          select: { subject_id: true },
        })
        const activeAncestors = session.rescheduled_from
          ? await findActiveRescheduleAncestors(transaction, session.id)
          : []
        let conflictSource = null
        let replacementSource = null
        if (scheduleConflicts.length) {
          const activeAncestorIds = [...new Set(activeAncestors.map(({ session_id }) => session_id))]
          if (scheduleConflicts.length !== 1
            || approvedScheduleChanges.length !== 1
            || activeAncestorIds.length !== 1
            || scheduleConflicts[0].schedule_change_request_status !== 'approved_pending_resolution'
            || scheduleConflicts[0].schedule_change_request_id !== approvedScheduleChanges[0].id
            || scheduleConflicts[0].schedule_change_consultant_id !== consultantId
            || scheduleConflicts[0].original_session_id
              !== scheduleConflicts[0].lineage_original_session_id
            || scheduleConflicts[0].session_id !== activeAncestorIds[0]
            || scheduleConflicts[0].session_operational_state !== 'operational'
            || !activeStatuses.includes(scheduleConflicts[0].session_status)) {
            return { conflict: true }
          }
          conflictSource = await getSessionRow(transaction, scheduleConflicts[0].session_id)
          if (!conflictSource
            || conflictSource.operational_state !== 'operational'
            || !activeStatuses.includes(conflictSource.status)
            || conflictSource.assigned_consultant_id !== consultantId
            || conflictSource.consultation_request_id !== session.consultation_request_id) {
            return { conflict: true }
          }
          replacementSource = conflictSource
        } else {
          const activeAncestorIds = new Set(activeAncestors.map(({ session_id }) => session_id))
          if (conflictRecords.some(({ session_id, status }) => (
            status !== 'needs_replacement' && activeAncestorIds.has(session_id)
          ))) {
            return { conflict: true }
          }

          if (session.rescheduled_from) {
            if (activeAncestors.length !== 1) return { conflict: true }
            replacementSource = await getSessionRow(
              transaction,
              activeAncestors[0].session_id,
            )
            if (!replacementSource
              || replacementSource.operational_state !== 'operational'
              || !activeStatuses.includes(replacementSource.status)
              || replacementSource.assigned_consultant_id !== consultantId
              || replacementSource.consultation_request_id !== session.consultation_request_id
              || await isScheduleConflictExpected(transaction, replacementSource)) {
              return { conflict: true }
            }
          } else {
            const candidate = await getSessionRow(transaction, session.id)
            if (candidate && await isScheduleConflictExpected(transaction, candidate)) {
              return { conflict: true }
            }
          }
        }
        const valid = await validateSlot(transaction, {
          consultantId,
          startsAt: session.starts_at,
          endsAt: session.ends_at,
          subjectIds: subjects.map(({ subject_id }) => subject_id),
          excludeSessionId: session.id,
          additionalExcludedSessionIds: replacementSource ? [replacementSource.id] : [],
          timeZone: (await getSessionRow(transaction, session.id)).time_zone,
          applyStagedSchedule: Boolean(conflictSource),
        })
        if (!valid) return { unavailable: true }
        if (conflictSource) {
          const resolved = await transaction.consultationScheduleConflicts.updateMany({
            where: {
              id: scheduleConflicts[0].id,
              session_id: conflictSource.id,
              original_session_id: scheduleConflicts[0].lineage_original_session_id,
              schedule_change_request_id: approvedScheduleChanges[0].id,
              status: 'needs_replacement',
            },
            data: {
              status: 'resolved',
              resolution: 'replacement_accepted',
              resolved_at: new Date(),
            },
          })
          if (resolved.count !== 1) return { conflict: true }
        }
        if (replacementSource) {
          const retired = await transaction.consultationSessions.updateMany({
            where: { id: replacementSource.id, status: { in: activeStatuses }, ...operationalSession },
            data: { status: 'rescheduled' },
          })
          if (!retired.count) return { conflict: true }
          await addSessionEvent(transaction, {
            sessionId: replacementSource.id,
            actorId: consultantId,
            eventType: 'rescheduled',
            previousStatus: replacementSource.status,
            newStatus: 'rescheduled',
            relatedSessionId: session.id,
          })
          await syncSessionState(
            transaction,
            replacementSource.id,
            replacementSource.status,
            'rescheduled',
          )
        }
        const accepted = await transaction.consultationSessions.updateMany({
          where: { id: session.id, status: 'awaiting_consultant' },
          data: { status: 'scheduled', consultant_responded_at: new Date() },
        })
        if (!accepted.count) throw staleCounterproposalAcceptance
        await syncSessionState(
          transaction,
          session.id,
          'awaiting_consultant',
          'scheduled',
        )
        await addSessionEvent(transaction, {
          sessionId: session.id,
          actorId: consultantId,
          eventType: 'consultant_decision',
          previousStatus: 'awaiting_consultant',
          newStatus: 'scheduled',
        })
        await addNotification(transaction, {
          recipient_user_id: request.user_id,
          event_key: `consultant-decision:${session.id}`,
          event_type: 'consultant_decision',
          request_id: session.consultation_request_id,
          session_id: session.id,
          payload: { decision: decision.decision },
        })
        return {
          session: await getSessionForUser(
            transaction,
            session.id,
            { id: consultantId, roles: ['consultant'] },
          ),
        }
      }

      const nextStatus = decision.decision === 'accept' ? 'scheduled' : 'declined'
      const directConflictSources = scheduleConflicts.filter(
        ({ session_id }) => session_id === session.id,
      )
      if (decision.decision === 'decline' && directConflictSources.length) {
        const closedConflicts = await transaction.consultationScheduleConflicts.updateMany({
          where: { session_id: session.id, status: 'needs_replacement' },
          data: {
            status: 'cancelled',
            resolution: 'appointment_cancelled',
            resolved_at: new Date(),
          },
        })
        if (!closedConflicts.count) return { conflict: true }
      }
      const changed = await transaction.consultationSessions.updateMany({
        where: { id: session.id, status: 'awaiting_consultant' },
        data: { status: nextStatus, consultant_responded_at: new Date() },
      })
      if (!changed.count) {
        if (directConflictSources.length) throw staleCounterproposalAcceptance
        return { conflict: true }
      }
      await syncSessionState(transaction, session.id, 'awaiting_consultant', nextStatus)
      await addSessionEvent(transaction, {
        sessionId: session.id,
        actorId: consultantId,
        eventType: 'consultant_decision',
        previousStatus: 'awaiting_consultant',
        newStatus: nextStatus,
      })
      await addNotification(transaction, {
        recipient_user_id: request.user_id,
        event_key: `consultant-decision:${session.id}`,
        event_type: 'consultant_decision',
        request_id: session.consultation_request_id,
        session_id: session.id,
        payload: { decision: decision.decision },
      })
      return { session: await getSessionForUser(transaction, session.id, { id: consultantId, roles: ['consultant'] }) }
    }).catch((error) => {
      if (error === staleCounterproposalAcceptance) return { conflict: true }
      throw error
    })
  }

  async respondToReschedule(studentId, sessionId, response) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { assigned_consultant_id: true },
      })
      if (!snapshot) return { missing: true }
      await lockConsultationSession(transaction, sessionId)
      await lockConsultants(transaction, [snapshot.assigned_consultant_id])
      if (!await lockOperationalSession(transaction, sessionId)) return { conflict: true }
      const session = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: {
          id: true,
          consultation_request_id: true,
          assigned_consultant_id: true,
          starts_at: true,
          ends_at: true,
          time_zone: true,
          status: true,
          operational_state: true,
          rescheduled_from: true,
          reschedule_offer_expires_at: true,
        },
      })
      if (!session || session.operational_state !== 'operational' || session.status !== 'awaiting_student') return { conflict: true }
      const request = await transaction.consultationRequests.findFirst({
        where: { id: session.consultation_request_id, user_id: studentId },
        select: { id: true },
      })
      if (!request) return { missing: true }
      const conflictSource = await findPendingConflictSource(transaction, session.id)
      if (session.reschedule_offer_expires_at && session.reschedule_offer_expires_at <= new Date()) {
        if (conflictSource) {
          const removed = await removeConflictFromQueue(
            transaction,
            conflictSource,
            'offer_expired',
            studentId,
            session.id,
          )
          if (!removed) return { conflict: true }
        }
        const expired = await transaction.consultationSessions.updateMany({
          where: {
            id: session.id,
            status: 'awaiting_student',
            reschedule_offer_expires_at: { lte: new Date() },
          },
          data: { status: 'declined' },
        })
        if (!expired.count) return { conflict: true }
        await syncSessionState(transaction, session.id, 'awaiting_student', 'declined')
        await addSessionEvent(transaction, {
          sessionId: session.id,
          eventType: 'student_response',
          previousStatus: 'awaiting_student',
          newStatus: 'declined',
        })
        if (conflictSource) {
          await addNotification(transaction, {
            recipient_user_id: session.assigned_consultant_id,
            event_key: `schedule-conflict-response:${conflictSource.id}`,
            event_type: 'schedule_conflict',
            request_id: session.consultation_request_id,
            session_id: conflictSource.session_id,
            payload: { conflict_id: conflictSource.id, resolution: 'offer_expired' },
          })
        }
        return { expired: true }
      }
      if (!response.accept) {
        if (!response.starts_at && !response.ends_at && !response.time_zone) {
          if (conflictSource) {
            const removed = await removeConflictFromQueue(
              transaction,
              conflictSource,
              'student_declined',
              studentId,
              session.id,
            )
            if (!removed) return { conflict: true }
          }
          const declined = await transaction.consultationSessions.updateMany({
            where: { id: session.id, status: 'awaiting_student' },
            data: { status: 'declined' },
          })
          if (!declined.count) return { conflict: true }
          await syncSessionState(transaction, session.id, 'awaiting_student', 'declined')
          await addSessionEvent(transaction, {
            sessionId: session.id,
            actorId: studentId,
            eventType: 'student_response',
            previousStatus: 'awaiting_student',
            newStatus: 'declined',
          })
          if (conflictSource) {
            await addNotification(transaction, {
              recipient_user_id: session.assigned_consultant_id,
              event_key: `schedule-conflict-response:${conflictSource.id}`,
              event_type: 'schedule_conflict',
              request_id: session.consultation_request_id,
              session_id: conflictSource.session_id,
              payload: { conflict_id: conflictSource.id, resolution: 'student_declined' },
            })
          } else {
            await addNotification(transaction, {
              recipient_user_id: session.assigned_consultant_id,
              event_key: `student-response:${session.id}`,
              event_type: 'student_response',
              request_id: session.consultation_request_id,
              session_id: session.id,
              payload: { accepted: false },
            })
          }
          return { declined: true }
        }
        const subjects = await transaction.consultationRequestSubjects.findMany({
          where: { request_id: session.consultation_request_id },
          select: { subject_id: true },
        })
        const startsAt = response.starts_at
        const endsAt = response.ends_at
        const valid = await validateSlot(transaction, {
          consultantId: session.assigned_consultant_id,
          startsAt,
          endsAt,
          subjectIds: subjects.map(({ subject_id }) => subject_id),
          excludeSessionId: session.id,
          timeZone: response.time_zone,
          applyStagedSchedule: Boolean(conflictSource),
        })
        if (!valid) return { unavailable: true }
        const declined = await transaction.consultationSessions.updateMany({
          where: { id: session.id, status: 'awaiting_student' },
          data: { status: 'declined' },
        })
        if (!declined.count) return { conflict: true }
        await syncSessionState(transaction, session.id, 'awaiting_student', 'declined')
        const replacement = await transaction.consultationSessions.create({
          data: {
            consultation_request_id: session.consultation_request_id,
            assigned_consultant_id: session.assigned_consultant_id,
            rescheduled_from: session.id,
            starts_at: startsAt,
            ends_at: endsAt,
            time_zone: response.time_zone,
            status: 'awaiting_consultant',
            operational_state: 'operational',
          },
          select: { id: true },
        })
        await refreshRequestWorkflow(transaction, session.consultation_request_id)
        await addSessionEvent(transaction, {
          sessionId: session.id,
          actorId: studentId,
          eventType: 'student_response',
          previousStatus: 'awaiting_student',
          newStatus: 'declined',
          relatedSessionId: replacement.id,
        })
        await addSessionEvent(transaction, {
          sessionId: replacement.id,
          actorId: studentId,
          eventType: 'booking_submitted',
          newStatus: 'awaiting_consultant',
          relatedSessionId: session.id,
        })
        await addNotification(transaction, {
          recipient_user_id: session.assigned_consultant_id,
          event_key: `student-rebook:${replacement.id}`,
          event_type: 'booking_submitted',
          request_id: session.consultation_request_id,
          session_id: replacement.id,
          payload: { session_id: replacement.id },
        })
        return { session: await getSessionForUser(transaction, replacement.id, { id: studentId, roles: ['student'] }) }
      }

      const subjects = await transaction.consultationRequestSubjects.findMany({
        where: { request_id: session.consultation_request_id },
        select: { subject_id: true },
      })
      const rawSession = await getSessionRow(transaction, session.id)
      const valid = await validateSlot(transaction, {
        consultantId: session.assigned_consultant_id,
        startsAt: session.starts_at,
        endsAt: session.ends_at,
        subjectIds: subjects.map(({ subject_id }) => subject_id),
        excludeSessionId: session.id,
        additionalExcludedSessionIds: conflictSource ? [conflictSource.session_id] : [],
        timeZone: rawSession.time_zone,
        applyStagedSchedule: Boolean(conflictSource),
      })
      if (!valid) return { unavailable: true }
      if (conflictSource) {
        const resolved = await transaction.consultationScheduleConflicts.updateMany({
          where: { session_id: conflictSource.session_id, status: 'needs_replacement' },
          data: {
            status: 'resolved',
            resolution: 'replacement_accepted',
            resolved_at: new Date(),
          },
        })
        if (!resolved.count) return { conflict: true }
        const source = await getSessionRow(transaction, conflictSource.session_id)
        if (source && source.operational_state === 'operational' && activeStatuses.includes(source.status)) {
          await transaction.consultationSessions.updateMany({
            where: { id: conflictSource.session_id, status: { in: activeStatuses }, ...operationalSession },
            data: { status: 'rescheduled' },
          })
          await addSessionEvent(transaction, {
            sessionId: conflictSource.session_id,
            actorId: studentId,
            eventType: 'rescheduled',
            previousStatus: source.status,
            newStatus: 'rescheduled',
            relatedSessionId: session.id,
          })
          await syncSessionState(
            transaction,
            conflictSource.session_id,
            source.status,
            'rescheduled',
          )
        }
      }
      const changed = await transaction.consultationSessions.updateMany({
        where: { id: session.id, status: 'awaiting_student' },
        data: { status: 'scheduled' },
      })
      if (!changed.count) return { conflict: true }
      await syncSessionState(transaction, session.id, 'awaiting_student', 'scheduled')
      await addSessionEvent(transaction, {
        sessionId: session.id,
        actorId: studentId,
        eventType: 'student_response',
        previousStatus: 'awaiting_student',
        newStatus: 'scheduled',
        relatedSessionId: session.rescheduled_from,
      })
      await refreshRequestWorkflow(transaction, session.consultation_request_id)
      await addNotification(transaction, {
        recipient_user_id: session.assigned_consultant_id,
        event_key: `student-response:${session.id}`,
        event_type: 'student_response',
        request_id: session.consultation_request_id,
        session_id: session.id,
        payload: { accepted: true },
      })
      return { session: await getSessionForUser(transaction, session.id, { id: studentId, roles: ['student'] }) }
    })
  }

  async requestCancellation(user, sessionId, reason) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { assigned_consultant_id: true },
      })
      if (!snapshot) return { missing: true }
      await lockConsultants(transaction, [snapshot.assigned_consultant_id])
      if (!await lockOperationalSession(transaction, sessionId)) return { conflict: true }
      const session = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { id: true, consultation_request_id: true, assigned_consultant_id: true, status: true },
      })
      if (!session || session.status !== 'scheduled') return { conflict: true }
      const request = await transaction.consultationRequests.findUnique({
        where: { id: session.consultation_request_id },
        select: { user_id: true },
      })
      const isStudent = user.roles.includes('student') && request?.user_id === user.id
      const isConsultant = user.roles.includes('consultant') && session.assigned_consultant_id === user.id
      if (!isStudent && !isConsultant) return { missing: true }
      if (isConsultant) {
        const profile = await transaction.consultantProfiles.findUnique({
          where: { user_id: user.id },
          select: { active: true },
        })
        if (!profile?.active) return { forbidden: true }
      }
      const cancellation = await transaction.consultationCancellationRequests.create({
        data: {
          session_id: sessionId,
          requested_by: user.id,
          reason: reason?.trim() || null,
        },
        select: { id: true, status: true, requested_at: true },
      })
      await refreshRequestWorkflow(transaction, session.consultation_request_id)
      await addSessionEvent(transaction, {
        sessionId,
        actorId: user.id,
        eventType: 'cancellation_requested',
        previousStatus: 'scheduled',
        newStatus: 'scheduled',
      })
      const recipient = isConsultant ? request.user_id : session.assigned_consultant_id
      await addNotification(transaction, {
        recipient_user_id: recipient,
        event_key: `cancellation-request:${cancellation.id}`,
        event_type: 'cancellation',
        request_id: session.consultation_request_id,
        session_id: sessionId,
        payload: { cancellation_request_id: cancellation.id, session_id: sessionId },
      })
      return { cancellation }
    })
  }

  async respondToCancellation(user, cancellationId, approve) {
    return this.prisma.$transaction(async (transaction) => {
      const cancellationSnapshot = await transaction.consultationCancellationRequests.findUnique({
        where: { id: cancellationId },
        select: { session_id: true },
      })
      if (!cancellationSnapshot) return { missing: true }
      const sessionSnapshot = await transaction.consultationSessions.findUnique({
        where: { id: cancellationSnapshot.session_id },
        select: { assigned_consultant_id: true },
      })
      if (!sessionSnapshot) return { missing: true }
      await lockConsultants(transaction, [sessionSnapshot.assigned_consultant_id])
      if (!await lockOperationalSession(transaction, cancellationSnapshot.session_id)) return { conflict: true }
      const cancellation = await transaction.consultationCancellationRequests.findUnique({
        where: { id: cancellationId },
        select: { id: true, session_id: true, requested_by: true, status: true },
      })
      if (!cancellation || cancellation.status !== 'pending') return { conflict: true }
      const session = await transaction.consultationSessions.findUnique({
        where: { id: cancellation.session_id },
        select: { id: true, consultation_request_id: true, assigned_consultant_id: true, status: true },
      })
      if (!session || session.status !== 'scheduled') return { conflict: true }
      const request = await transaction.consultationRequests.findUnique({
        where: { id: session.consultation_request_id },
        select: { user_id: true },
      })
      const isStudent = user.roles.includes('student') && request?.user_id === user.id
      const isConsultant = user.roles.includes('consultant') && session.assigned_consultant_id === user.id
      if ((!isStudent && !isConsultant) || cancellation.requested_by === user.id) return { forbidden: true }
      if (isConsultant) {
        const profile = await transaction.consultantProfiles.findUnique({
          where: { user_id: user.id },
          select: { active: true },
        })
        if (!profile?.active) return { forbidden: true }
      }
      const updated = await transaction.consultationCancellationRequests.updateMany({
        where: { id: cancellationId, status: 'pending' },
        data: { status: approve ? 'approved' : 'rejected', decided_by: user.id, decided_at: new Date() },
      })
      if (!updated.count) return { conflict: true }
      await refreshRequestWorkflow(transaction, session.consultation_request_id)
      if (approve) {
        const changed = await transaction.consultationSessions.updateMany({
          where: { id: session.id, status: 'scheduled' },
          data: { status: 'cancelled' },
        })
        if (!changed.count) return { conflict: true }
        await syncSessionState(transaction, session.id, 'scheduled', 'cancelled')
        await addSessionEvent(transaction, {
          sessionId: session.id,
          actorId: user.id,
          eventType: 'status_changed',
          previousStatus: 'scheduled',
          newStatus: 'cancelled',
        })
      }
      await addNotification(transaction, {
        recipient_user_id: cancellation.requested_by,
        event_key: `cancellation-decision:${cancellation.id}`,
        event_type: 'cancellation',
        request_id: session.consultation_request_id,
        session_id: session.id,
        payload: { approved: approve, session_id: session.id },
      })
      return { decided: true, status: approve ? 'approved' : 'rejected' }
    })
  }

  async completeSession(consultantId, sessionId) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { assigned_consultant_id: true },
      })
      if (!snapshot || snapshot.assigned_consultant_id !== consultantId) return { missing: true }
      await lockConsultants(transaction, [consultantId])
      if (!await lockOperationalSession(transaction, sessionId)) return { conflict: true }
      const session = await transaction.consultationSessions.findFirst({
        where: { id: sessionId, assigned_consultant_id: consultantId },
        select: { id: true, consultation_request_id: true, status: true, ends_at: true },
      })
      if (!session || session.status !== 'scheduled') return { conflict: true }
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: consultantId },
        select: { active: true },
      })
      if (!profile?.active) return { forbidden: true }
      const [nowRow] = await transaction.$queryRaw`SELECT now() AS now`
      if (session.ends_at > nowRow.now) return { tooEarly: true }
      const request = await transaction.consultationRequests.findUnique({
        where: { id: session.consultation_request_id },
        select: { user_id: true },
      })
      const changed = await transaction.consultationSessions.updateMany({
        where: { id: sessionId, status: 'scheduled' },
        data: { status: 'completed' },
      })
      if (!changed.count) return { conflict: true }
      await syncSessionState(transaction, sessionId, 'scheduled', 'completed')
      await addSessionEvent(transaction, {
        sessionId,
        actorId: consultantId,
        eventType: 'status_changed',
        previousStatus: 'scheduled',
        newStatus: 'completed',
      })
      await addNotification(transaction, {
        recipient_user_id: request.user_id,
        event_key: `consultant-completed:${sessionId}`,
        event_type: 'appointment_completed',
        request_id: session.consultation_request_id,
        session_id: sessionId,
        payload: { session_id: sessionId },
      })
      return { completed: true }
    })
  }

  async resolveScheduleConflict(consultantId, conflictId, data) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationScheduleConflicts.findUnique({
        where: { id: conflictId },
        select: { session_id: true, consultant_id: true },
      })
      if (!snapshot || snapshot.consultant_id !== consultantId) return { missing: true }
      await lockConsultants(transaction, [consultantId])
      if (!await lockOperationalSession(transaction, snapshot.session_id)) return { conflict: true }
      const conflict = await transaction.consultationScheduleConflicts.findUnique({
        where: { id: conflictId },
        select: {
          id: true,
          session_id: true,
          status: true,
          consultant_id: true,
          original_booking_at: true,
        },
      })
      if (!conflict || conflict.status !== 'needs_replacement') return { conflict: true }
      const source = await transaction.consultationSessions.findUnique({
        where: { id: conflict.session_id },
        select: {
          id: true,
          consultation_request_id: true,
          status: true,
          operational_state: true,
          starts_at: true,
        },
      })
      const [nowRow] = await transaction.$queryRaw`SELECT now() AS now`
      if (!source || source.operational_state !== 'operational'
        || !activeStatuses.includes(source.status) || source.starts_at <= nowRow.now) return { conflict: true }
      const descendants = await transaction.$queryRaw`
        WITH RECURSIVE chain(id, created_at, status, operational_state, reschedule_offer_expires_at, path) AS (
          SELECT id, created_at, status, operational_state, reschedule_offer_expires_at, ARRAY[id]::uuid[]
          FROM public.consultation_sessions
          WHERE id = ${source.id}::uuid
          UNION ALL
          SELECT child.id, child.created_at, child.status, child.operational_state,
            child.reschedule_offer_expires_at, parent.path || child.id
          FROM public.consultation_sessions AS child
          JOIN chain AS parent ON child.rescheduled_from = parent.id
          WHERE NOT child.id = ANY(parent.path)
        )
        SELECT id, created_at, status, operational_state, reschedule_offer_expires_at
        FROM chain
        WHERE id <> ${source.id}::uuid
          AND NOT EXISTS (
            SELECT 1 FROM public.consultation_sessions AS child
            WHERE child.rescheduled_from = chain.id
          )
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `
      let offerParentId = source.id
      const latestOffer = descendants[0]
      if (latestOffer) {
        if (latestOffer.operational_state !== 'operational') return { conflict: true }
        if (latestOffer.status === 'awaiting_student') {
          if (!latestOffer.reschedule_offer_expires_at
            || latestOffer.reschedule_offer_expires_at > nowRow.now) {
            return { conflict: true }
          }
          const expired = await transaction.consultationSessions.updateMany({
            where: {
              id: latestOffer.id,
            status: 'awaiting_student',
            operational_state: 'operational',
              reschedule_offer_expires_at: { lte: nowRow.now },
            },
            data: { status: 'declined' },
          })
          if (!expired.count) return { conflict: true }
          const removed = await removeConflictFromQueue(
            transaction,
            conflict,
            'offer_expired',
            null,
            latestOffer.id,
          )
          if (!removed) return { conflict: true }
          await addSessionEvent(transaction, {
            sessionId: latestOffer.id,
            eventType: 'student_response',
            previousStatus: 'awaiting_student',
            newStatus: 'declined',
          })
          await syncSessionState(transaction, latestOffer.id, 'awaiting_student', 'declined')
          await addNotification(transaction, {
            recipient_user_id: consultantId,
            event_key: `schedule-conflict-response:${conflict.id}`,
            event_type: 'schedule_conflict',
            request_id: source.consultation_request_id,
            session_id: source.id,
            payload: { conflict_id: conflict.id, resolution: 'offer_expired' },
          })
          return { expired: true }
        } else if (latestOffer.status !== 'declined') {
          return { conflict: true }
        }
        offerParentId = latestOffer.id
      }
      const preference = await transaction.consultationScheduleConflictPreferences.findUnique({
        where: { conflict_id: conflictId },
        select: { willing: true, availability: true },
      })
      if (!preference?.willing) return { notWilling: true }
      const studentAvailable = preference.availability.some((window) =>
        new Date(window.starts_at) <= data.starts_at && new Date(window.ends_at) >= data.ends_at)
      if (!studentAvailable) return { outsideAvailability: true }
      const earlierConflicts = await transaction.consultationScheduleConflicts.findMany({
        where: {
          consultant_id: consultantId,
          status: 'needs_replacement',
          placement_preference: { is: { willing: true } },
          session: {
            starts_at: { gt: nowRow.now },
            status: { in: activeStatuses },
            operational_state: 'operational',
          },
        },
        select: {
          id: true,
          original_booking_at: true,
          placement_preference: { select: { availability: true } },
        },
        orderBy: [{ original_booking_at: 'asc' }, { id: 'asc' }],
      })
      const hasHigherPriorityEligibleStudent = earlierConflicts.some((candidate) => {
        const earlier = candidate.original_booking_at < conflict.original_booking_at
          || (candidate.original_booking_at.getTime() === conflict.original_booking_at.getTime()
            && candidate.id < conflictId)
        if (!earlier) return false
        return candidate.placement_preference.availability.some((window) =>
          new Date(window.starts_at) <= data.starts_at && new Date(window.ends_at) >= data.ends_at)
      })
      if (hasHigherPriorityEligibleStudent) return { priorityConflict: true }
      const subjects = await transaction.consultationRequestSubjects.findMany({
        where: { request_id: source.consultation_request_id },
        select: { subject_id: true },
      })
      const endsAt = data.ends_at
      const valid = await validateSlot(transaction, {
        consultantId,
        startsAt: data.starts_at,
        endsAt,
        subjectIds: subjects.map(({ subject_id }) => subject_id),
        excludeSessionId: source.id,
        timeZone: data.time_zone,
        applyStagedSchedule: true,
      })
      if (!valid) return { unavailable: true }
      const replacement = await transaction.consultationSessions.create({
        data: {
          consultation_request_id: source.consultation_request_id,
          assigned_consultant_id: consultantId,
          rescheduled_from: offerParentId,
          starts_at: data.starts_at,
          ends_at: endsAt,
          time_zone: data.time_zone,
          status: 'awaiting_student',
          operational_state: 'operational',
          reschedule_offer_expires_at: new Date(nowRow.now.getTime() + 48 * 60 * 60 * 1000),
        },
        select: { id: true },
      })
      await refreshRequestWorkflow(transaction, source.consultation_request_id)
      const request = await transaction.consultationRequests.findUnique({
        where: { id: source.consultation_request_id },
        select: { user_id: true },
      })
      await addSessionEvent(transaction, {
        sessionId: source.id,
        actorId: consultantId,
        eventType: 'reschedule_proposed',
        previousStatus: source.status,
        newStatus: source.status,
        relatedSessionId: replacement.id,
      })
      await addSessionEvent(transaction, {
        sessionId: replacement.id,
        actorId: consultantId,
        eventType: 'reschedule_proposed',
        newStatus: 'awaiting_student',
        relatedSessionId: source.id,
      })
      await addNotification(transaction, {
        recipient_user_id: request.user_id,
        event_key: `schedule-conflict-proposal:${replacement.id}`,
        event_type: 'reschedule_proposed',
        request_id: source.consultation_request_id,
        session_id: replacement.id,
        payload: { session_id: replacement.id },
      })
      return { session: await getSessionForUser(transaction, replacement.id, { id: consultantId, roles: ['consultant'] }) }
    })
  }

  async adminAssignSubjects(consultantId, subjectIds, adminId) {
    return this.prisma.$transaction(async (transaction) => {
      await lockConsultants(transaction, [consultantId])
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: consultantId },
        select: { active: true },
      })
      if (!profile?.active) return { missing: true }
      const activeSubjects = await transaction.consultationSubjects.findMany({
        where: { id: { in: subjectIds }, active: true },
        select: { id: true },
      })
      if (activeSubjects.length !== subjectIds.length) return { invalidSubjects: true }
      await transaction.consultantSubjects.deleteMany({ where: { consultant_id: consultantId } })
      if (subjectIds.length) {
        await transaction.consultantSubjects.createMany({
          data: subjectIds.map((subject_id) => ({
            consultant_id: consultantId,
            subject_id,
            assigned_by: adminId,
          })),
        })
      }
      return { subjects: await transaction.consultantSubjects.findMany({
        where: { consultant_id: consultantId },
        select: { subject_id: true },
      }) }
    })
  }

  async classifyRequest(requestId, subjectIds) {
    return this.prisma.$transaction(async (transaction) => {
      const request = await transaction.consultationRequests.findUnique({
        where: { id: requestId },
        select: {
          id: true,
          sessions: {
            where: { status: { in: activeStatuses }, operational_state: 'operational' },
            select: { assigned_consultant_id: true },
          },
        },
      })
      if (!request) return { missing: true }
      await lockConsultants(transaction, request.sessions.map((session) => session.assigned_consultant_id))
      const subjects = await transaction.consultationSubjects.findMany({
        where: { id: { in: subjectIds }, active: true },
        select: { id: true },
      })
      if (subjects.length !== subjectIds.length) return { invalidSubjects: true }
      await transaction.consultationRequestSubjects.deleteMany({ where: { request_id: requestId } })
      await transaction.consultationRequestSubjects.createMany({
        data: subjectIds.map((subject_id) => ({ request_id: requestId, subject_id })),
      })
      return { updated: true }
    })
  }

  async listNotifications(userId, query) {
    const where = {
      recipient_user_id: userId,
      ...(query.unread_only ? { read_at: null } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.inAppNotifications.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          event_key: true,
          event_type: true,
          request_id: true,
          session_id: true,
          payload: true,
          created_at: true,
          read_at: true,
        },
      }),
      this.prisma.inAppNotifications.count({ where }),
    ])
    return paginatedResponse(data, total, query)
  }

  markNotificationRead(userId, notificationId) {
    return this.prisma.inAppNotifications.updateMany({
      where: { id: notificationId, recipient_user_id: userId, read_at: null },
      data: { read_at: new Date() },
    })
  }

  async expireRescheduleOffer(sessionId) {
    return this.prisma.$transaction(async (transaction) => {
      const snapshot = await transaction.consultationSessions.findUnique({
        where: { id: sessionId },
        select: { assigned_consultant_id: true },
      })
      if (!snapshot) return false

      await lockConsultationSession(transaction, sessionId)
      await lockConsultants(transaction, [snapshot.assigned_consultant_id])
      if (!await lockOperationalSession(transaction, sessionId)) return false
      const sessions = await transaction.$queryRaw`
        SELECT
          id,
          consultation_request_id,
          assigned_consultant_id,
          status,
          operational_state,
          reschedule_offer_expires_at
        FROM public.consultation_sessions
        WHERE id = ${sessionId}::uuid
          AND operational_state = 'operational'
        FOR UPDATE
      `
      const session = sessions[0]
      if (!session || session.status !== 'awaiting_student' || !session.reschedule_offer_expires_at) {
        return false
      }

      const [clock] = await transaction.$queryRaw`SELECT clock_timestamp() AS now`
      if (session.operational_state !== 'operational'
        || session.reschedule_offer_expires_at > clock.now) return false

      const conflictSource = await findPendingConflictSource(transaction, sessionId)
      const expired = await transaction.consultationSessions.updateMany({
        where: {
          id: sessionId,
          status: 'awaiting_student',
          reschedule_offer_expires_at: { lte: clock.now },
        },
        data: { status: 'declined' },
      })
      if (!expired.count) return false

      await syncSessionState(transaction, sessionId, 'awaiting_student', 'declined')
      await addSessionEvent(transaction, {
        sessionId,
        eventType: 'student_response',
        previousStatus: 'awaiting_student',
        newStatus: 'declined',
      })

      if (conflictSource) {
        const removed = await removeConflictFromQueue(
          transaction,
          conflictSource,
          'offer_expired',
          null,
          sessionId,
        )
        if (!removed) throw new Error('The expired schedule conflict could not be resolved.')
        await addNotification(transaction, {
          recipient_user_id: session.assigned_consultant_id,
          event_key: `schedule-conflict-response:${conflictSource.id}`,
          event_type: 'schedule_conflict',
          request_id: session.consultation_request_id,
          session_id: conflictSource.session_id,
          payload: { conflict_id: conflictSource.id, resolution: 'offer_expired' },
        })
      }

      return true
    })
  }
}
