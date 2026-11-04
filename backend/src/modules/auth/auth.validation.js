import { z } from 'zod'
import { MAXIMUM_PASSWORD_LENGTH, MINIMUM_PASSWORD_LENGTH } from './auth.constants.js'

const passwordSchema = z.string()
  .refine((value) => [...value].length >= MINIMUM_PASSWORD_LENGTH, {
    message: `Password must be at least ${MINIMUM_PASSWORD_LENGTH} characters.`,
  })
  .refine((value) => [...value].length <= MAXIMUM_PASSWORD_LENGTH, {
    message: `Password must be no more than ${MAXIMUM_PASSWORD_LENGTH} characters.`,
  })
  .refine((value) => /[^\p{L}\s]/u.test(value), {
    message: 'Password must include at least one number or symbol.',
  })

const emailSchema = z.string().trim().email().max(320)

export const registrationSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
}).strict()

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(MAXIMUM_PASSWORD_LENGTH),
}).strict()
