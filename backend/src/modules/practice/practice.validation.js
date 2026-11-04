import { z } from 'zod'

export const attemptsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  subject: z.enum(['reading-writing', 'math']).optional(),
}).strict()

export const attemptIdParamsSchema = z.object({
  id: z.string().uuid(),
}).strict()

export const submitAttemptSchema = z.object({
  subject: z.enum(['reading-writing', 'math']),
  answers: z.array(z.object({
    question_id: z.string().min(1),
    choice: z.enum(['A', 'B', 'C', 'D']),
  }).passthrough()).min(1).max(100),
}).strict()
