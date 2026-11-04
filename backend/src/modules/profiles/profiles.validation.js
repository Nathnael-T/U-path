import { z } from 'zod'

export const updateProfileSchema = z.object({
  display_name: z.string().refine((value) => [...value].length <= 120, {
    message: 'Display name must be at most 120 characters.',
  }).nullable(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one permitted profile field is required.',
})
