import { z } from 'zod'

function pgText(minimum, maximum) {
  return z.string().refine((value) => {
    const length = [...value].length
    return value.trim().length > 0 && length >= minimum && length <= maximum
  }, `Text must contain between ${minimum} and ${maximum} characters.`)
}

const emailSchema = z.string().trim().email().max(320)
const subjectIdsSchema = z.array(z.string().min(1)).min(1).superRefine((ids, context) => {
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate consultation subjects are not allowed.' })
  }
})

const scheduleEntrySchema = z.object({
  iso_weekday: z.number().int().min(1).max(7),
  starts_local: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/),
  ends_local: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/),
  time_zone: z.string().min(1).max(100),
}).strict()

const preferredScheduleSchema = z.array(scheduleEntrySchema).min(1).max(21)
  .superRefine((schedule, context) => {
    const zones = new Set()
    const intervals = []
    schedule.forEach((entry, index) => {
      zones.add(entry.time_zone)
      try {
        new Intl.DateTimeFormat('en', { timeZone: entry.time_zone }).format(0)
      } catch {
        context.addIssue({
          code: 'custom',
          path: [index, 'time_zone'],
          message: 'Choose a valid IANA time zone.',
        })
      }

      const start = entry.starts_local.split(':').reduce((total, part) => total * 60 + Number(part), 0)
      const end = entry.ends_local.split(':').reduce((total, part) => total * 60 + Number(part), 0)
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
      context.addIssue({ code: 'custom', message: 'Use one time zone for all preferred schedule entries.' })
    }

    for (let left = 0; left < intervals.length; left += 1) {
      for (let right = left + 1; right < intervals.length; right += 1) {
        const first = intervals[left]
        const second = intervals[right]
        if (first.weekday === second.weekday && first.start < second.end && first.end > second.start) {
          context.addIssue({
            code: 'custom',
            path: [second.index],
            message: 'Preferred schedule entries cannot overlap on the same weekday.',
          })
        }
      }
    }
  })

export const submitApplicationSchema = z.object({
  full_name: pgText(1, 120),
  email: emailSchema,
  phone_number: pgText(3, 40).refine(
    (value) => /^[+()0-9 .-]{7,40}$/.test(value.trim())
      && (value.match(/[0-9]/g) ?? []).length >= 7
      && (value.match(/[0-9]/g) ?? []).length <= 15,
    'Enter a valid phone number.',
  ),
  grade: pgText(1, 80),
  personal_essay: pgText(1, 12_000).refine(
    (value) => value.trim().split(/\s+/u).length <= 400,
    'The personal essay may contain no more than 400 words.',
  ),
  age: z.number().int().min(18).max(120),
  subject_ids: subjectIdsSchema,
  preferred_schedule: preferredScheduleSchema,
}).strict()

export const applicationListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
}).strict()

export const applicationIdParamsSchema = z.object({
  id: z.string().uuid(),
}).strict()

export const reviewApplicationSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  public_rejection_reason: z.string().refine((value) => [...value].length <= 2000, {
    message: 'Rejection reason must be at most 2000 characters.',
  }).nullable().optional(),
  admin_notes: z.string().refine((value) => [...value].length <= 4000, {
    message: 'Admin notes must be at most 4000 characters.',
  }).nullable().optional(),
}).strict()

export const invitationIdParamsSchema = z.object({
  id: z.string().uuid(),
}).strict()

export const invitationTokenSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict()
