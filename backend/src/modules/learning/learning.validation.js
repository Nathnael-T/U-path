import { z } from 'zod'

const pageFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}
const locales = ['en', 'am', 'fr', 'es', 'ar']

export const questionListQuerySchema = z.object({
  ...pageFields,
  subject: z.enum(['reading-writing', 'math']).optional(),
  locale: z.enum(locales).default('en'),
}).strict()

export const questionIdParamsSchema = z.object({
  questionId: z.string().min(1),
}).strict()

export const answerBodySchema = z.object({
  choice: z.enum(['A', 'B', 'C', 'D']),
  locale: z.string().nullable().default('en'),
}).strict()

const localizedNonemptyText = z.object(
  Object.fromEntries(locales.map((locale) => [locale, z.string().trim().min(1)])),
).strict()

const localizedChoices = z.object(
  Object.fromEntries(locales.map((locale) => [
    locale,
    z.object({
      A: z.string().trim().min(1),
      B: z.string().trim().min(1),
      C: z.string().trim().min(1),
      D: z.string().trim().min(1),
    }).strict(),
  ])),
).strict()

export const saveQuestionSchema = z.object({
  question_id: z.string().trim().nullable().optional(),
  subject: z.enum(['reading-writing', 'math']),
  category_by_locale: localizedNonemptyText,
  question_by_locale: localizedNonemptyText,
  choices_by_locale: localizedChoices,
  explanation_by_locale: localizedNonemptyText,
  correct_option: z.enum(['A', 'B', 'C', 'D']),
  status: z.enum(['draft', 'published', 'archived']),
}).strict()
