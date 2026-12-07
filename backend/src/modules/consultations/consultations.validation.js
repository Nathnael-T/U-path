import { z } from 'zod'

const uuid = z.string().uuid()
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/)
const subjectIds = z.array(z.string().min(1).max(64)).min(1)
  .superRefine((values, context) => {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: 'custom', message: 'Subject IDs must be unique.' })
    }
  })

export const bookingDurations = [15, 30, 45, 60, 90, 120]

const preferredScheduleEntrySchema = z.object({
  iso_weekday: z.number().int().min(1).max(7),
  starts_local: localTime,
  ends_local: localTime,
  time_zone: z.string().min(1).max(100).refine(validTimeZone, 'Choose a valid IANA time zone.'),
}).strict()

export const scheduleSchema = z.array(preferredScheduleEntrySchema).max(21)
  .superRefine((schedule, context) => {
    const zones = new Set()
    const intervals = []
    schedule.forEach((entry, index) => {
      zones.add(entry.time_zone)
      const start = localMinutes(entry.starts_local)
      const end = localMinutes(entry.ends_local)
      if (start >= end) {
        context.addIssue({
          code: 'custom',
          path: [index, 'ends_local'],
          message: 'End time must be later than start time.',
        })
      }
      intervals.push({ index, weekday: entry.iso_weekday, start, end })
    })
    if (zones.size > 1) {
      context.addIssue({ code: 'custom', message: 'Use one time zone for all working hours.' })
    }
    for (let left = 0; left < intervals.length; left += 1) {
      for (let right = left + 1; right < intervals.length; right += 1) {
        const first = intervals[left]
        const second = intervals[right]
        if (first.weekday === second.weekday && first.start < second.end && first.end > second.start) {
          context.addIssue({
            code: 'custom',
            path: [second.index],
            message: 'Working-hour ranges cannot overlap on the same weekday.',
          })
        }
      }
    }
  })

function localMinutes(value) {
  const [hours, minutes, seconds = '0'] = value.split(':')
  return Number(hours) * 60 + Number(minutes) + Number(seconds) / 60
}

function validTimeZone(value) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format(0)
    return true
  } catch {
    return false
  }
}

const timeZone = z.string().min(1).max(100).refine(validTimeZone, 'Choose a valid IANA time zone.')
const timestamp = z.string().datetime({ offset: true }).transform((value) => new Date(value))

export const bookingSchema = z.object({
  account_name: z.string().trim().min(1).max(160),
  topic: z.string().trim().min(3).max(160),
  grade_level: z.string().trim().min(1).max(100),
  intended_term: z.string().trim().min(2).max(100),
  target_countries: z.string().trim().min(2).max(1000),
  background: z.string().trim().min(20).max(3000),
  questions: z.string().trim().min(10).max(3000),
  preferred_contact_method: z.enum(['Email', 'Phone call', 'Zoom', 'Google Meet', 'Video call']),
  contact_detail: z.string().trim().max(320).nullable().optional(),
  consultant_id: uuid,
  subject_ids: subjectIds,
  starts_at: timestamp,
  duration_minutes: z.number().int().refine((value) => bookingDurations.includes(value), {
    message: 'Choose a supported consultation duration.',
  }),
  time_zone: timeZone,
}).strict().superRefine((data, context) => {
  const detail = data.contact_detail ?? ''
  if (data.preferred_contact_method === 'Phone call' && (detail.length < 3 || detail.length > 100)) {
    context.addIssue({ code: 'custom', path: ['contact_detail'], message: 'A phone number is required.' })
  }
  if (data.preferred_contact_method === 'Zoom' && (detail.length < 2 || detail.length > 160)) {
    context.addIssue({ code: 'custom', path: ['contact_detail'], message: 'A Zoom account identifier is required.' })
  }
  if (
    data.preferred_contact_method === 'Google Meet'
    && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(detail)
  ) {
    context.addIssue({ code: 'custom', path: ['contact_detail'], message: 'A Google account email is required.' })
  }
  if (data.starts_at.getTime() % 900_000 !== 0) {
    context.addIssue({ code: 'custom', path: ['starts_at'], message: 'Start times must fall on a 15-minute boundary.' })
  }
})

export const availabilityQuerySchema = z.object({
  subject_ids: z.preprocess(
    (value) => typeof value === 'string' ? value.split(',') : value,
    subjectIds,
  ),
  from: timestamp,
  through: timestamp,
  duration_minutes: z.coerce.number().int().refine((value) => bookingDurations.includes(value), {
    message: 'Choose a supported consultation duration.',
  }).default(60),
}).strict().refine((query) => query.through > query.from, {
  path: ['through'],
  message: 'The end of the range must be after its start.',
})

const mondayWeekStart = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime())
    && date.toISOString().slice(0, 10) === value
    && date.getUTCDay() === 1
}, 'Choose a Monday as the start of the schedule week.')

export const scheduleChangeSchema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('recurring'),
    schedule: scheduleSchema,
  }).strict(),
  z.object({
    scope: z.literal('weekly_exception'),
    week_start: mondayWeekStart,
    schedule: scheduleSchema,
  }).strict(),
])

const availabilityWindowSchema = z.object({
  starts_at: timestamp,
  ends_at: timestamp,
}).strict().refine((value) => value.ends_at > value.starts_at, {
  path: ['ends_at'],
  message: 'Availability must end after it starts.',
})

export const scheduleConflictPreferenceSchema = z.object({
  willing: z.boolean(),
  availability: z.array(availabilityWindowSchema).max(32),
}).strict().superRefine((value, context) => {
  if (value.willing && value.availability.length === 0) {
    context.addIssue({
      code: 'custom',
      path: ['availability'],
      message: 'Provide at least one availability window when willing to reschedule.',
    })
  }
  const windows = [...value.availability].sort((a, b) => a.starts_at - b.starts_at)
  for (let index = 1; index < windows.length; index += 1) {
    if (windows[index].starts_at < windows[index - 1].ends_at) {
      context.addIssue({
        code: 'custom',
        path: ['availability'],
        message: 'Availability windows cannot overlap.',
      })
      break
    }
  }
})

export const bookingSettingsSchema = z.object({
  booking_window_days: z.number().int().min(1).max(90),
  minimum_notice_minutes: z.number().int().min(720).max(10_080),
  break_minutes: z.number().int().min(15).max(120),
}).strict()

export const scheduleDecisionSchema = z.object({
  approve: z.boolean(),
  rejection_reason: z.string().max(2000).nullable().optional(),
}).strict()

export const subjectAssignmentSchema = z.object({
  subject_ids: z.array(z.string().min(1).max(64)),
}).strict().superRefine((data, context) => {
  if (new Set(data.subject_ids).size !== data.subject_ids.length) {
    context.addIssue({ code: 'custom', path: ['subject_ids'], message: 'Subject IDs must be unique.' })
  }
})

export const adminClassificationSchema = z.object({
  subject_ids: subjectIds,
}).strict()

export const consultantDecisionSchema = z.object({
  decision: z.enum(['accept', 'decline', 'propose']),
  starts_at: timestamp.optional(),
  ends_at: timestamp.optional(),
  time_zone: timeZone.optional(),
}).strict().superRefine((data, context) => {
  if (data.decision === 'propose') {
    if (!data.starts_at) context.addIssue({ code: 'custom', path: ['starts_at'], message: 'A proposed start time is required.' })
    if (!data.ends_at) context.addIssue({ code: 'custom', path: ['ends_at'], message: 'A proposed end time is required.' })
    if (!data.time_zone) context.addIssue({ code: 'custom', path: ['time_zone'], message: 'A valid time zone is required.' })
    if (data.starts_at && data.ends_at) {
      const duration = data.ends_at.getTime() - data.starts_at.getTime()
      if (duration <= 0 || duration % 60_000 !== 0) {
        context.addIssue({ code: 'custom', path: ['ends_at'], message: 'Proposed times must have a positive whole-minute duration.' })
      }
    }
  } else if (data.starts_at || data.ends_at || data.time_zone) {
    context.addIssue({ code: 'custom', message: 'Only time proposals accept replacement details.' })
  }
})

export const studentRescheduleSchema = z.object({
  accept: z.boolean(),
  starts_at: timestamp.optional(),
  ends_at: timestamp.optional(),
  time_zone: timeZone.optional(),
}).strict().superRefine((data, context) => {
  if (data.accept && (data.starts_at || data.ends_at || data.time_zone)) {
    context.addIssue({ code: 'custom', message: 'Do not include a replacement time when accepting.' })
  }
  const hasReplacementDetails = Boolean(data.starts_at || data.ends_at || data.time_zone)
  if (!data.accept && hasReplacementDetails
    && (!data.starts_at || !data.ends_at || !data.time_zone)) {
    context.addIssue({ code: 'custom', message: 'Provide all replacement details when proposing another time.' })
  }
  if (!data.accept && data.starts_at && data.ends_at) {
    const duration = data.ends_at.getTime() - data.starts_at.getTime()
    if (duration <= 0 || duration % 60_000 !== 0) {
      context.addIssue({ code: 'custom', path: ['ends_at'], message: 'Replacement times must have a positive whole-minute duration.' })
    }
  }
})

export const replacementSlotSchema = z.object({
  starts_at: timestamp,
  ends_at: timestamp,
  time_zone: timeZone,
}).strict().superRefine((data, context) => {
  const duration = data.ends_at.getTime() - data.starts_at.getTime()
  if (duration <= 0 || duration % 60_000 !== 0) {
    context.addIssue({ code: 'custom', path: ['ends_at'], message: 'Replacement times must have a positive whole-minute duration.' })
  }
})

export const cancellationRequestSchema = z.object({
  reason: z.string().max(2000).nullable().optional(),
}).strict()

export const cancellationDecisionSchema = z.object({
  approve: z.boolean(),
}).strict()

export const uuidParamsSchema = z.object({ id: uuid }).strict()
export const consultantIdParamsSchema = z.object({ consultantId: uuid }).strict()

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict()

export const notificationListSchema = paginationSchema.extend({
  unread_only: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
}).strict()

export const sessionListSchema = paginationSchema.extend({
  status: z.enum(['scheduled', 'completed', 'cancelled', 'rescheduled', 'awaiting_consultant', 'awaiting_student', 'declined']).optional(),
}).strict()

export const requestListSchema = paginationSchema.extend({
  status: z.enum(['new', 'under_review', 'completed']).optional(),
  workflow_status: z.enum([
    'legacy',
    'awaiting_consultant',
    'awaiting_student',
    'confirmed',
    'declined',
    'cancellation_requested',
    'cancelled',
    'completed',
    'schedule_conflict',
  ]).optional(),
}).strict()

export const scheduleChangeListSchema = paginationSchema.extend({
  status: z.enum([
    'pending_admin',
    'approved_pending_resolution',
    'rejected',
    'stale',
    'activated',
  ]).optional(),
}).strict()

export const cancellationListSchema = paginationSchema.extend({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
}).strict()

export const conflictListSchema = paginationSchema.extend({
  status: z.enum(['needs_replacement', 'resolved', 'cancelled']).optional(),
}).strict()

const requestStatus = z.enum(['new', 'under_review', 'completed'])
const workflowStatus = z.enum([
  'legacy',
  'awaiting_consultant',
  'awaiting_student',
  'confirmed',
  'declined',
  'cancellation_requested',
  'cancelled',
  'completed',
  'schedule_conflict',
])
const consultationSessionStatus = z.enum([
  'scheduled',
  'completed',
  'cancelled',
  'rescheduled',
  'awaiting_consultant',
  'awaiting_student',
  'declined',
])
const optionalTimestamp = z.string().datetime({ offset: true }).transform((value) => new Date(value)).optional()

export const adminConsultationListSchema = paginationSchema.extend({
  consultant_id: uuid.optional(),
  status: requestStatus.optional(),
  workflow_status: workflowStatus.optional(),
  session_status: consultationSessionStatus.optional(),
  from: optionalTimestamp,
  through: optionalTimestamp,
  session_from: optionalTimestamp,
  session_through: optionalTimestamp,
}).strict().superRefine((query, context) => {
  for (const [startKey, endKey] of [
    ['from', 'through'],
    ['session_from', 'session_through'],
  ]) {
    if (query[startKey] && query[endKey] && query[startKey] >= query[endKey]) {
      context.addIssue({
        code: 'custom',
        path: [endKey],
        message: `${endKey} must be later than ${startKey}.`,
      })
    }
  }
})

export const consultationMessageSchema = z.object({
  content: z.string().trim().min(1).max(10_000),
}).strict()
