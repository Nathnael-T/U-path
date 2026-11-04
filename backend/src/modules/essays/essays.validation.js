import { z } from 'zod'

const locales = ['en', 'am', 'fr', 'es', 'ar']
const essayId = z.string().refine((value) => {
  const length = [...value].length
  return length >= 1 && length <= 120
}, 'Essay ID must contain between 1 and 120 characters.')

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonempty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function validateEssayState(value) {
  const issues = []
  const localizedContent = value.content_by_locale

  if (!isObject(localizedContent)) {
    issues.push({ path: ['content_by_locale'], message: 'Localized essay content must be an object.' })
    return issues
  }

  for (const locale of locales) {
    if (!Object.hasOwn(localizedContent, locale)) {
      if (value.status === 'published') {
        issues.push({ path: ['content_by_locale', locale], message: 'Published essays require every supported language.' })
      }
      continue
    }

    const content = localizedContent[locale]
    if (!isObject(content)
      || !isNonempty(content.title)
      || !isNonempty(content.topic)
      || !Array.isArray(content.essay)
      || content.essay.length < 1
      || !isObject(content.analysis)
      || !Array.isArray(content.lessons)
      || content.lessons.length < 1
      || !isNonempty(content.limitation)) {
      issues.push({ path: ['content_by_locale', locale], message: 'Each essay translation needs a title, topic, essay paragraphs, analysis, lessons, and limitation.' })
      continue
    }

    if (value.status === 'published'
      && ['centralIdea', 'structure', 'details', 'reflection'].some(
        (field) => !isNonempty(content.analysis[field]),
      )) {
      issues.push({ path: ['content_by_locale', locale, 'analysis'], message: 'Published essays require complete analysis in every supported language.' })
    }
  }

  if (!isObject(localizedContent.en)) {
    issues.push({ path: ['content_by_locale', 'en'], message: 'English essay content is required.' })
  }
  return issues
}

const essayFields = {
  id: essayId,
  sort_order: z.number().int().default(0),
  content_by_locale: z.record(z.string(), z.unknown()),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
}

export const essayIdParamsSchema = z.object({
  id: essayId,
}).strict()

export const essayListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['draft', 'published', 'archived']).optional(),
}).strict()

export const createEssaySchema = z.object(essayFields).strict().superRefine((value, context) => {
  for (const issue of validateEssayState(value)) {
    context.addIssue({ code: 'custom', ...issue })
  }
})

export const updateEssaySchema = z.object({
  sort_order: essayFields.sort_order.optional(),
  content_by_locale: essayFields.content_by_locale.optional(),
  status: essayFields.status.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one essay field is required.',
})
