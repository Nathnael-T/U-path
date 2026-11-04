import { z } from 'zod'

const publicationStatus = z.enum(['draft', 'published', 'archived'])
const applicationStatus = z.enum(['new', 'under_review', 'accepted', 'rejected'])
function pgText(minimum, maximum) {
  return z.string().refine((value) => {
    const length = [...value].length
    return length >= minimum && length <= maximum
  }, `Text must contain between ${minimum} and ${maximum} characters.`)
}

const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  }, 'Deadline must be a valid calendar date.')
  .nullable()
  .transform((value) => value === null ? null : new Date(`${value}T00:00:00.000Z`))

export const opportunityIdParamsSchema = z.object({
  id: z.string().uuid(),
}).strict()

export const opportunityListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  opportunity_type: z.enum(['volunteering', 'internship']).optional(),
  location_scope: z.enum(['ethiopia', 'international', 'remote']).optional(),
  work_arrangement: z.enum(['remote', 'in_person', 'hybrid']).optional(),
  compensation_type: z.enum(['paid', 'voluntary_unpaid', 'expenses_stipend']).optional(),
  field_of_interest: z.enum([
    'technology',
    'education',
    'environment_community',
    'business_entrepreneurship',
    'health_science',
    'other',
  ]).optional(),
}).strict()

export const adminOpportunityQuerySchema = opportunityListQuerySchema.extend({
  publication_status: publicationStatus.optional(),
})

const opportunityFields = {
  title: pgText(3, 160),
  organization: pgText(2, 160),
  summary: pgText(20, 2000),
  eligibility: pgText(10, 2000),
  deadline: dateField.optional(),
  official_url: z.string().regex(/^https:\/\//),
  publication_status: publicationStatus,
  application_questions: z.array(z.unknown()),
  opportunity_type: z.enum(['volunteering', 'internship']).nullable().optional(),
  location_scope: z.enum(['ethiopia', 'international', 'remote']).nullable().optional(),
  location_details: pgText(0, 240).nullable().optional(),
  work_arrangement: z.enum(['remote', 'in_person', 'hybrid']).nullable().optional(),
  compensation_type: z.enum(['paid', 'voluntary_unpaid', 'expenses_stipend']).nullable().optional(),
  field_of_interest: z.enum([
    'technology',
    'education',
    'environment_community',
    'business_entrepreneurship',
    'health_science',
    'other',
  ]).nullable().optional(),
}

export const createOpportunitySchema = z.object({
  ...opportunityFields,
  publication_status: publicationStatus.default('draft'),
  application_questions: z.array(z.unknown()).default([]),
}).strict()

export const updateOpportunitySchema = z.object(opportunityFields).partial().strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one opportunity field is required.',
  })

export const applicationCreateSchema = z.object({
  opportunity_id: z.string().uuid(),
  grade_level: pgText(1, 100),
  motivation: pgText(20, 3000),
  relevant_experience: pgText(0, 3000).nullable().optional(),
  skills: pgText(0, 2000).nullable().optional(),
  achievements: pgText(0, 2000).nullable().optional(),
  availability: pgText(3, 1500),
  responses: z.record(z.string(), z.unknown()).default({}),
}).strict().refine((value) => Object.keys(value.responses).length <= 10, {
  message: 'Responses may contain no more than 10 entries.',
  path: ['responses'],
})

export const applicationListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: applicationStatus.optional(),
}).strict()

export const applicationIdParamsSchema = z.object({
  id: z.string().uuid(),
}).strict()

export const bookmarkParamsSchema = z.object({
  opportunityId: z.string().uuid(),
}).strict()

export const applicationStatusSchema = z.object({
  status: applicationStatus,
}).strict()
