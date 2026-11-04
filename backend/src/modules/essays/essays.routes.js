import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import { requireAdmin } from '../../middleware/authorize.js'
import validate from '../../middleware/validate.js'
import { createEssaysController } from './essays.controller.js'
import {
  createEssaySchema,
  essayIdParamsSchema,
  essayListQuerySchema,
  updateEssaySchema,
} from './essays.validation.js'

export default function createEssaysRouter(service, authService, config) {
  const router = Router()
  const controller = createEssaysController(service)
  const requireAdministrator = [authenticate(authService, config), requireAdmin]

  router.get('/admin', ...requireAdministrator, validate(essayListQuerySchema, 'query'), controller.listAdmin)
  router.post('/', ...requireAdministrator, validate(createEssaySchema), controller.create)
  router.patch('/:id', ...requireAdministrator, validate(essayIdParamsSchema, 'params'), validate(updateEssaySchema), controller.update)
  router.delete('/:id', ...requireAdministrator, validate(essayIdParamsSchema, 'params'), controller.delete)
  router.get('/', validate(essayListQuerySchema.omit({ status: true }), 'query'), controller.listPublished)
  router.get('/:id', validate(essayIdParamsSchema, 'params'), controller.getPublished)
  return router
}
