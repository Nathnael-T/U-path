import { paginatedResponse, paginationWindow } from '../../utils/pagination.js'

const activeStatuses = ['scheduled', 'awaiting_consultant', 'awaiting_student']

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
async function lockConsultants(transaction, consultantIds) {
  for (const consultantId of orderedUnique(consultantIds)) {
    await transaction.$queryRaw`
      SELECT pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(${consultantId}::text, 321)
      )
    `
  }
}

async function addNotification(transaction, data) {
  await transaction.inAppNotifications.createMany({
    data: [data],
    skipDuplicates: true,
  })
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

  return { ...session, request }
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
        AND (
            EXISTS (
              SELECT 1
              FROM public.consultant_schedule_periods AS period
              CROSS JOIN LATERAL jsonb_array_elements(period.schedule) AS entry(value)
              WHERE period.consultant_id = ${consultantId}::uuid
                AND period.time_zone = ${timeZone}::text
                AND ((${startsAt}::timestamptz AT TIME ZONE period.time_zone)::date) = period.week_start
                  + (extract(isodow FROM ${startsAt}::timestamptz AT TIME ZONE period.time_zone)::integer - 1)
                AND (entry.value->>'iso_weekday')::integer
                  = extract(isodow FROM ${startsAt}::timestamptz AT TIME ZONE period.time_zone)::integer
                AND ${startsAt}::timestamptz AT TIME ZONE period.time_zone
                  >= ((${startsAt}::timestamptz AT TIME ZONE period.time_zone)::date + (entry.value->>'starts_local')::time)
                AND ${endsAt}::timestamptz AT TIME ZONE period.time_zone
                  <= ((${startsAt}::timestamptz AT TIME ZONE period.time_zone)::date + (entry.value->>'ends_local')::time)
                AND ${endsAt}::timestamptz AT TIME ZONE period.time_zone
                  >= ${startsAt}::timestamptz AT TIME ZONE period.time_zone
            )
            OR (
              NOT EXISTS (
                SELECT 1 FROM public.consultant_schedule_periods AS period
                WHERE period.consultant_id = ${consultantId}::uuid
                  AND ((${startsAt}::timestamptz AT TIME ZONE period.time_zone)::date) = period.week_start
                    + (extract(isodow FROM ${startsAt}::timestamptz AT TIME ZONE period.time_zone)::integer - 1)
              )
              AND EXISTS (
                SELECT 1 FROM public.consultant_working_hours AS hours
                WHERE hours.consultant_id = ${consultantId}::uuid
                  AND hours.time_zone = ${timeZone}::text
                  AND extract(isodow FROM ${startsAt}::timestamptz AT TIME ZONE hours.time_zone) = hours.iso_weekday
                  AND ${startsAt}::timestamptz AT TIME ZONE hours.time_zone
                    >= (${startsAt}::timestamptz AT TIME ZONE hours.time_zone)::date + hours.starts_local
                  AND ${endsAt}::timestamptz AT TIME ZONE hours.time_zone
                    <= (${startsAt}::timestamptz AT TIME ZONE hours.time_zone)::date + hours.ends_local
                  AND ${endsAt}::timestamptz AT TIME ZONE hours.time_zone
                    >= ${startsAt}::timestamptz AT TIME ZONE hours.time_zone
              )
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.consultation_sessions AS existing
          WHERE existing.assigned_consultant_id = ${consultantId}::uuid
            AND existing.id IS DISTINCT FROM ${excludeSessionId}::uuid
            AND NOT (existing.id = ANY(${additionalExcludedSessionIds}::uuid[]))
            AND existing.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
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
            AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
        ) AS has_active,
        (
          SELECT session.status
          FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
          ORDER BY session.created_at DESC, session.id DESC
          LIMIT 1
        ) AS latest_status,
        EXISTS (
          SELECT 1
          FROM public.consultation_schedule_conflicts AS conflict
          JOIN public.consultation_sessions AS session ON session.id = conflict.session_id
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND conflict.status = 'needs_replacement'
            AND session.starts_at > now()
        ) AS has_schedule_conflict,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.status = 'awaiting_student'
        ) AS awaits_student,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND session.status = 'awaiting_consultant'
        ) AS awaits_consultant,
        EXISTS (
          SELECT 1
          FROM public.consultation_cancellation_requests AS cancellation
          JOIN public.consultation_sessions AS session ON session.id = cancellation.session_id
          WHERE session.consultation_request_id = ${requestId}::uuid
            AND cancellation.status = 'pending'
        ) AS has_pending_cancellation,
        EXISTS (
          SELECT 1 FROM public.consultation_sessions AS session
          WHERE session.consultation_request_id = ${requestId}::uuid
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
  if (previousStatus !== newStatus && ['cancelled', 'completed', 'rescheduled'].includes(newStatus)) {
    await transaction.consultationScheduleConflicts.updateMany({
      where: { session_id: sessionId, status: 'needs_replacement' },
      data: {
        status: newStatus === 'rescheduled' ? 'resolved' : 'cancelled',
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
    SELECT conflict.session_id
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN lineage ON lineage.session_id = conflict.session_id
    WHERE conflict.status = 'needs_replacement'
    ORDER BY conflict.created_at
    LIMIT 1
  `
  return rows[0]?.session_id ?? null
}

async function findScheduleConflictSources(transaction, sessionId) {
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
    SELECT conflict.session_id, conflict.status, source.status AS session_status
    FROM public.consultation_schedule_conflicts AS conflict
    JOIN lineage ON lineage.session_id = conflict.session_id
    JOIN public.consultation_sessions AS source ON source.id = conflict.session_id
    WHERE conflict.status = 'needs_replacement'
    ORDER BY conflict.created_at DESC, conflict.id
    FOR UPDATE OF conflict, source
  `
  return rows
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
    FOR UPDATE OF ancestor
  `
  return rows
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

  async submitScheduleChange(consultantId, weekStart, schedule) {
    return this.prisma.$transaction(async (transaction) => {
      await lockConsultants(transaction, [consultantId])
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: consultantId },
        select: { active: true },
      })
      if (!profile?.active) return null
      const currentSchedule = await transaction.$queryRaw`
        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'iso_weekday', iso_weekday,
              'starts_local', to_char(starts_local, 'HH24:MI:SS.US'),
              'ends_local', to_char(ends_local, 'HH24:MI:SS.US'),
              'time_zone', time_zone
            ) ORDER BY iso_weekday, starts_local
          ),
          '[]'::jsonb
        ) AS schedule,
        (SELECT time_zone FROM public.consultant_working_hours
         WHERE consultant_id = ${consultantId}::uuid ORDER BY iso_weekday, starts_local LIMIT 1) AS time_zone
        FROM public.consultant_working_hours
        WHERE consultant_id = ${consultantId}::uuid
      `
      const period = await transaction.consultantSchedulePeriods.upsert({
        where: {
          consultant_id_week_start: {
            consultant_id: consultantId,
            week_start: new Date(`${weekStart}T00:00:00.000Z`),
          },
        },
        create: {
          consultant_id: consultantId,
          week_start: new Date(`${weekStart}T00:00:00.000Z`),
          time_zone: currentSchedule[0]?.time_zone ?? schedule[0]?.time_zone ?? 'UTC',
          schedule: currentSchedule[0].schedule,
        },
        update: {},
        select: { id: true, revision: true },
      })
      const request = await transaction.consultantScheduleChangeRequests.create({
        data: {
          consultant_id: consultantId,
          schedule_period_id: period.id,
          proposed_schedule: schedule,
          base_schedule_revision: period.revision,
        },
        select: {
          id: true,
          status: true,
          schedule_period_id: true,
          proposed_schedule: true,
          base_schedule_revision: true,
          requested_at: true,
          schedule_period: {
            select: { week_start: true, time_zone: true, revision: true },
          },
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
        base_schedule_revision: request.base_schedule_revision.toString(),
        schedule_period: {
          ...request.schedule_period,
          week_start: request.schedule_period.week_start.toISOString().slice(0, 10),
          revision: request.schedule_period.revision.toString(),
        },
      }
    })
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
      if (!change || change.status !== 'pending') return { conflict: true }
      const profile = await transaction.consultantProfiles.findUnique({
        where: { user_id: change.consultant_id },
        select: { schedule_revision: true },
      })
      if (!profile) return { conflict: true }
      const period = change.schedule_period_id
        ? await transaction.consultantSchedulePeriods.findUnique({
          where: { id: change.schedule_period_id },
          select: { id: true, week_start: true, time_zone: true, schedule: true, revision: true },
        })
        : null
      if (change.schedule_period_id && !period) return { conflict: true }
      const previousSchedule = period ? null : await transaction.$queryRaw`
        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'iso_weekday', iso_weekday,
              'starts_local', to_char(starts_local, 'HH24:MI:SS.US'),
              'ends_local', to_char(ends_local, 'HH24:MI:SS.US'),
              'time_zone', time_zone
            ) ORDER BY iso_weekday, starts_local
          ),
          '[]'::jsonb
        ) AS schedule
        FROM public.consultant_working_hours
        WHERE consultant_id = ${change.consultant_id}::uuid
      `
      const oldSchedule = period?.schedule ?? previousSchedule[0].schedule
      const periodTimeZone = change.proposed_schedule[0]?.time_zone ?? period?.time_zone ?? 'UTC'
      const currentRevision = period?.revision ?? profile.schedule_revision
      if (currentRevision !== change.base_schedule_revision) {
        await transaction.consultantScheduleChangeRequests.update({
          where: { id: requestId },
          data: { status: 'stale', reviewed_by: adminId, reviewed_at: new Date() },
        })
        await transaction.consultantScheduleHistory.create({
          data: {
            consultant_id: change.consultant_id,
            request_id: requestId,
            actor_user_id: adminId,
            action: 'stale',
            previous_schedule: oldSchedule,
            next_schedule: oldSchedule,
          },
        })
        await addNotification(transaction, {
          recipient_user_id: change.consultant_id,
          event_key: `schedule-change-decision:${requestId}`,
          event_type: 'schedule_change_decision',
          payload: { request_id: requestId, decision: 'stale' },
        })
        return { stale: true }
      }

      if (approve) {
        if (period) {
          await transaction.consultantSchedulePeriods.update({
            where: { id: period.id },
            data: {
              time_zone: change.proposed_schedule[0]?.time_zone ?? period.time_zone,
              schedule: change.proposed_schedule,
              revision: { increment: 1 },
              updated_at: new Date(),
            },
          })
        } else {
          await transaction.consultantWorkingHours.deleteMany({
            where: { consultant_id: change.consultant_id },
          })
          if (change.proposed_schedule.length) {
            await transaction.consultantWorkingHours.createMany({
              data: change.proposed_schedule.map((entry) => ({
                consultant_id: change.consultant_id,
                iso_weekday: entry.iso_weekday,
                starts_local: new Date(`1970-01-01T${entry.starts_local}Z`),
                ends_local: new Date(`1970-01-01T${entry.ends_local}Z`),
                time_zone: entry.time_zone,
              })),
            })
          }
        }
        await transaction.consultantProfiles.update({
          where: { user_id: change.consultant_id },
          data: { schedule_revision: { increment: 1 }, updated_at: new Date() },
        })
        if (period) {
          await transaction.$executeRaw`
            UPDATE public.consultation_schedule_conflicts AS conflict
            SET status = 'resolved', resolved_at = now()
            FROM public.consultation_sessions AS session
            WHERE conflict.session_id = session.id
              AND conflict.consultant_id = ${change.consultant_id}::uuid
              AND conflict.status = 'needs_replacement'
              AND session.starts_at > now()
              AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
              AND (session.starts_at AT TIME ZONE ${periodTimeZone}::text)::date >= ${period.week_start}::date
              AND (session.starts_at AT TIME ZONE ${periodTimeZone}::text)::date < ${period.week_start}::date + 7
              AND NOT EXISTS (
                WITH RECURSIVE descendants(id) AS (
                  SELECT child.id
                  FROM public.consultation_sessions AS child
                  WHERE child.rescheduled_from = session.id
                  UNION
                  SELECT child.id
                  FROM public.consultation_sessions AS child
                  JOIN descendants AS parent ON child.rescheduled_from = parent.id
                )
                SELECT 1
                FROM public.consultation_sessions AS proposal
                JOIN descendants ON descendants.id = proposal.id
                WHERE proposal.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
              )
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(${JSON.stringify(change.proposed_schedule)}::jsonb) AS entry(value)
                WHERE extract(isodow FROM session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::integer
                  = (entry.value->>'iso_weekday')::integer
                  AND session.starts_at AT TIME ZONE (entry.value->>'time_zone')
                    >= (session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::date + (entry.value->>'starts_local')::time
                  AND session.ends_at AT TIME ZONE (entry.value->>'time_zone')
                    <= (session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::date + (entry.value->>'ends_local')::time
              )
          `
        }
        const insertedConflicts = await transaction.$queryRaw`
          INSERT INTO public.consultation_schedule_conflicts
            (consultant_id, session_id, schedule_change_request_id)
          SELECT session.assigned_consultant_id, session.id, ${requestId}::uuid
          FROM public.consultation_sessions AS session
          WHERE session.assigned_consultant_id = ${change.consultant_id}::uuid
            AND session.starts_at > now()
            AND session.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
            AND (
              ${period?.week_start ?? null}::date IS NULL
              OR (
                (session.starts_at AT TIME ZONE ${periodTimeZone}::text)::date >= ${period?.week_start ?? null}::date
                AND (session.starts_at AT TIME ZONE ${periodTimeZone}::text)::date < ${period?.week_start ?? null}::date + 7
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(${JSON.stringify(change.proposed_schedule)}::jsonb) AS entry(value)
              WHERE extract(isodow FROM session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::integer
                = (entry.value->>'iso_weekday')::integer
                AND session.starts_at AT TIME ZONE (entry.value->>'time_zone')
                  >= (session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::date + (entry.value->>'starts_local')::time
                AND session.ends_at AT TIME ZONE (entry.value->>'time_zone')
                  <= (session.starts_at AT TIME ZONE (entry.value->>'time_zone'))::date + (entry.value->>'ends_local')::time
            )
          ON CONFLICT (session_id, schedule_change_request_id) DO NOTHING
          RETURNING session_id
        `
        for (const row of insertedConflicts) {
          const session = await getSessionRow(transaction, row.session_id)
          if (!session) continue
          const requestOwner = await transaction.consultationRequests.findUnique({
            where: { id: session.consultation_request_id },
            select: { user_id: true },
          })
          for (const recipientId of orderedUnique([requestOwner?.user_id, change.consultant_id].filter(Boolean))) {
            const eventKey = `schedule-conflict:${requestId}:${session.id}:${recipientId}`
            await addNotification(transaction, {
              recipient_user_id: recipientId,
              event_key: eventKey,
              event_type: 'schedule_conflict',
              session_id: session.id,
              request_id: session.consultation_request_id,
              payload: { session_id: session.id },
            })
          }
          await refreshRequestWorkflow(transaction, session.consultation_request_id)
        }
        const affectedRequests = await transaction.$queryRaw`
          SELECT DISTINCT consultation_request_id
          FROM public.consultation_sessions
          WHERE assigned_consultant_id = ${change.consultant_id}::uuid
            AND starts_at > now()
            AND status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
            AND (
              ${period?.week_start ?? null}::date IS NULL
              OR (
                (starts_at AT TIME ZONE ${periodTimeZone}::text)::date >= ${period?.week_start ?? null}::date
                AND (starts_at AT TIME ZONE ${periodTimeZone}::text)::date < ${period?.week_start ?? null}::date + 7
              )
            )
        `
        for (const affected of affectedRequests) {
          await refreshRequestWorkflow(transaction, affected.consultation_request_id)
        }
      }

      await transaction.consultantScheduleChangeRequests.update({
        where: { id: requestId },
        data: {
          status: approve ? 'approved' : 'rejected',
          rejection_reason: approve ? null : rejectionReason?.trim() || null,
          reviewed_by: adminId,
          reviewed_at: new Date(),
        },
      })
      await transaction.consultantScheduleHistory.create({
        data: {
          consultant_id: change.consultant_id,
          request_id: requestId,
          actor_user_id: adminId,
          action: approve ? 'approved' : 'rejected',
          previous_schedule: oldSchedule,
          next_schedule: approve ? change.proposed_schedule : oldSchedule,
          reason: rejectionReason?.trim() || null,
        },
      })
      await addNotification(transaction, {
        recipient_user_id: change.consultant_id,
        event_key: `schedule-change-decision:${requestId}`,
        event_type: 'schedule_change_decision',
        payload: { request_id: requestId, decision: approve ? 'approved' : 'rejected' },
      })
      return { decided: true }
    })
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
        hours.time_zone
      FROM candidates
      JOIN public.consultant_profiles AS profile ON profile.active
      JOIN LATERAL (
        SELECT period.time_zone,
          (entry.value->>'iso_weekday')::integer AS iso_weekday,
          (entry.value->>'starts_local')::time AS starts_local,
          (entry.value->>'ends_local')::time AS ends_local
        FROM public.consultant_schedule_periods AS period
        CROSS JOIN LATERAL jsonb_array_elements(period.schedule) AS entry(value)
        WHERE period.consultant_id = profile.user_id
          AND period.week_start = date_trunc('week', candidates.starts_at AT TIME ZONE period.time_zone)::date
        UNION ALL
        SELECT legacy.time_zone, legacy.iso_weekday, legacy.starts_local, legacy.ends_local
        FROM public.consultant_working_hours AS legacy
        WHERE legacy.consultant_id = profile.user_id
          AND NOT EXISTS (
            SELECT 1
            FROM public.consultant_schedule_periods AS period
            WHERE period.consultant_id = profile.user_id
              AND period.week_start = date_trunc('week', candidates.starts_at AT TIME ZONE period.time_zone)::date
          )
      ) AS hours ON true
      WHERE extract(isodow FROM candidates.starts_at AT TIME ZONE hours.time_zone) = hours.iso_weekday
        AND candidates.starts_at AT TIME ZONE hours.time_zone
          >= (candidates.starts_at AT TIME ZONE hours.time_zone)::date + hours.starts_local
        AND (candidates.starts_at + make_interval(mins => ${durationMinutes})) AT TIME ZONE hours.time_zone
          <= (candidates.starts_at AT TIME ZONE hours.time_zone)::date + hours.ends_local
        AND cardinality(${subjectIds}::text[]) = (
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
            AND existing.status IN ('scheduled', 'awaiting_consultant', 'awaiting_student')
            AND existing.starts_at < candidates.starts_at
              + make_interval(mins => ${durationMinutes} + candidates.break_minutes)
            AND existing.ends_at + make_interval(mins => candidates.break_minutes) > candidates.starts_at
        )
      ORDER BY candidates.starts_at, profile.full_name, hours.time_zone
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
          sessions: { orderBy: [{ created_at: 'desc' }], select: { id: true, assigned_consultant_id: true, starts_at: true, ends_at: true, status: true } },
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
              assigned_at: true,
              consultant_responded_at: true,
              rescheduled_from: true,
              assigned_consultant: {
                select: { full_name: true, active: true },
              },
              cancellation_requests: {
                where: { status: 'pending' },
                select: {
                  id: true,
                  requested_by: true,
                  reason: true,
                  requested_at: true,
                  status: true,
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
        sessions: { orderBy: [{ created_at: 'asc' }], select: { id: true, assigned_consultant_id: true, starts_at: true, ends_at: true, status: true, time_zone: true } },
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
          ? { assigned_consultant_id: user.id, assigned_consultant: { active: true } }
          : { request: { user_id: user.id } }),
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
      ...(isAdmin ? {} : { consultant_id: consultantId, consultant: { active: true } }),
      ...(query.status ? { status: query.status } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationScheduleConflicts.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ session: { created_at: 'asc' } }, { id: 'asc' }],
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
      },
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultationScheduleConflicts.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ session: { created_at: 'asc' } }, { id: 'asc' }],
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
          },
        },
        select: { consultant_id: true },
      })
      if (!snapshot) return { missing: true }
      await lockConsultants(transaction, [snapshot.consultant_id])
      const conflict = await transaction.consultationScheduleConflicts.findFirst({
        where: {
          id: conflictId,
          status: 'needs_replacement',
          session: {
            request: { user_id: studentId },
            starts_at: { gt: new Date() },
            status: { in: activeStatuses },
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
      const session = await transaction.consultationSessions.findFirst({
        where: { id: sessionId, assigned_consultant_id: consultantId },
        select: { id: true, consultation_request_id: true, starts_at: true, ends_at: true, status: true, rescheduled_from: true },
      })
      if (!session || session.status !== 'awaiting_consultant') return { conflict: true }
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
        const subjects = await transaction.consultationRequestSubjects.findMany({
          where: { request_id: session.consultation_request_id },
          select: { subject_id: true },
        })
        const activeAncestors = session.rescheduled_from
          ? await findActiveRescheduleAncestors(transaction, session.id)
          : []
        const conflicts = session.rescheduled_from
          ? await findScheduleConflictSources(transaction, session.id)
          : []
        let conflictSource = null
        if (conflicts.length) {
          const conflictSourceIds = [...new Set(conflicts.map(({ session_id }) => session_id))]
          const activeConflictSourceIds = [...new Set(conflicts
            .filter(({ session_status }) => activeStatuses.includes(session_status))
            .map(({ session_id }) => session_id))]
          const activeAncestorIds = [...new Set(activeAncestors.map(({ session_id }) => session_id))]
          if (conflictSourceIds.length !== 1
            || activeConflictSourceIds.length !== 1
            || activeAncestorIds.length !== 1
            || conflictSourceIds[0] !== activeConflictSourceIds[0]
            || conflictSourceIds[0] !== activeAncestorIds[0]) {
            return { conflict: true }
          }
          conflictSource = await getSessionRow(transaction, conflictSourceIds[0])
          if (!conflictSource
            || !activeStatuses.includes(conflictSource.status)
            || conflictSource.assigned_consultant_id !== consultantId
            || conflictSource.consultation_request_id !== session.consultation_request_id) {
            return { conflict: true }
          }
        } else if (activeAncestors.length) {
          return { conflict: true }
        }
        const valid = await validateSlot(transaction, {
          consultantId,
          startsAt: session.starts_at,
          endsAt: session.ends_at,
          subjectIds: subjects.map(({ subject_id }) => subject_id),
          excludeSessionId: session.id,
          additionalExcludedSessionIds: conflictSource ? [conflictSource.id] : [],
          timeZone: (await getSessionRow(transaction, session.id)).time_zone,
        })
        if (!valid) return { unavailable: true }
        if (conflictSource) {
          const retired = await transaction.consultationSessions.updateMany({
            where: { id: conflictSource.id, status: { in: activeStatuses } },
            data: { status: 'rescheduled' },
          })
          if (!retired.count) return { conflict: true }

          const accepted = await transaction.consultationSessions.updateMany({
            where: { id: session.id, status: 'awaiting_consultant' },
            data: { status: 'scheduled', consultant_responded_at: new Date() },
          })
          if (!accepted.count) throw staleCounterproposalAcceptance

          await addSessionEvent(transaction, {
            sessionId: conflictSource.id,
            actorId: consultantId,
            eventType: 'rescheduled',
            previousStatus: conflictSource.status,
            newStatus: 'rescheduled',
            relatedSessionId: session.id,
          })
          await syncSessionState(
            transaction,
            conflictSource.id,
            conflictSource.status,
            'rescheduled',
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
      }

      const nextStatus = decision.decision === 'accept' ? 'scheduled' : 'declined'
      const changed = await transaction.consultationSessions.updateMany({
        where: { id: session.id, status: 'awaiting_consultant' },
        data: { status: nextStatus, consultant_responded_at: new Date() },
      })
      if (!changed.count) return { conflict: true }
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
      await lockConsultants(transaction, [snapshot.assigned_consultant_id])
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
          rescheduled_from: true,
          reschedule_offer_expires_at: true,
        },
      })
      if (!session || session.status !== 'awaiting_student') return { conflict: true }
      const request = await transaction.consultationRequests.findFirst({
        where: { id: session.consultation_request_id, user_id: studentId },
        select: { id: true },
      })
      if (!request) return { missing: true }
      if (session.reschedule_offer_expires_at && session.reschedule_offer_expires_at <= new Date()) {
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
        return { expired: true }
      }
      if (!response.accept) {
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
      const conflictSourceId = await findPendingConflictSource(transaction, session.id)
      const valid = await validateSlot(transaction, {
        consultantId: session.assigned_consultant_id,
        startsAt: session.starts_at,
        endsAt: session.ends_at,
        subjectIds: subjects.map(({ subject_id }) => subject_id),
        excludeSessionId: session.id,
        additionalExcludedSessionIds: conflictSourceId ? [conflictSourceId] : [],
        timeZone: rawSession.time_zone,
      })
      if (!valid) return { unavailable: true }
      if (conflictSourceId) {
        const source = await getSessionRow(transaction, conflictSourceId)
        if (source && activeStatuses.includes(source.status)) {
          await transaction.consultationSessions.updateMany({
            where: { id: conflictSourceId, status: { in: activeStatuses } },
            data: { status: 'rescheduled' },
          })
          await addSessionEvent(transaction, {
            sessionId: conflictSourceId,
            actorId: studentId,
            eventType: 'rescheduled',
            previousStatus: source.status,
            newStatus: 'rescheduled',
            relatedSessionId: session.id,
          })
          await transaction.consultationScheduleConflicts.updateMany({
            where: { session_id: conflictSourceId, status: 'needs_replacement' },
            data: { status: 'resolved', resolved_at: new Date() },
          })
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
      const conflict = await transaction.consultationScheduleConflicts.findUnique({
        where: { id: conflictId },
        select: { id: true, session_id: true, status: true, consultant_id: true },
      })
      if (!conflict || conflict.status !== 'needs_replacement') return { conflict: true }
      const source = await transaction.consultationSessions.findUnique({
        where: { id: conflict.session_id },
        select: {
          id: true,
          consultation_request_id: true,
          status: true,
          starts_at: true,
          created_at: true,
        },
      })
      const [nowRow] = await transaction.$queryRaw`SELECT now() AS now`
      if (!source || !activeStatuses.includes(source.status) || source.starts_at <= nowRow.now) return { conflict: true }
      const descendants = await transaction.$queryRaw`
        WITH RECURSIVE chain(id, created_at, status, reschedule_offer_expires_at) AS (
          SELECT id, created_at, status, reschedule_offer_expires_at
          FROM public.consultation_sessions
          WHERE id = ${source.id}::uuid
          UNION ALL
          SELECT child.id, child.created_at, child.status, child.reschedule_offer_expires_at
          FROM public.consultation_sessions AS child
          JOIN chain AS parent ON child.rescheduled_from = parent.id
        )
        SELECT id, created_at, status, reschedule_offer_expires_at
        FROM chain
        WHERE id <> ${source.id}::uuid
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `
      let offerParentId = source.id
      const latestOffer = descendants[0]
      if (latestOffer) {
        if (latestOffer.status === 'awaiting_student') {
          if (!latestOffer.reschedule_offer_expires_at
            || latestOffer.reschedule_offer_expires_at > nowRow.now) {
            return { conflict: true }
          }
          const expired = await transaction.consultationSessions.updateMany({
            where: {
              id: latestOffer.id,
              status: 'awaiting_student',
              reschedule_offer_expires_at: { lte: nowRow.now },
            },
            data: { status: 'declined' },
          })
          if (!expired.count) return { conflict: true }
          await addSessionEvent(transaction, {
            sessionId: latestOffer.id,
            eventType: 'student_response',
            previousStatus: 'awaiting_student',
            newStatus: 'declined',
          })
          await syncSessionState(transaction, latestOffer.id, 'awaiting_student', 'declined')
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
          },
        },
        select: {
          id: true,
          session: { select: { created_at: true } },
          placement_preference: { select: { availability: true } },
        },
        orderBy: [{ session: { created_at: 'asc' } }, { id: 'asc' }],
      })
      const hasHigherPriorityEligibleStudent = earlierConflicts.some((candidate) => {
        const earlier = candidate.session.created_at < source.created_at
          || (candidate.session.created_at.getTime() === source.created_at.getTime() && candidate.id < conflictId)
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
            where: { status: { in: activeStatuses } },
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
}
