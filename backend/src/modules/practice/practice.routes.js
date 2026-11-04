import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import validate from '../../middleware/validate.js'
import { createPracticeController } from './practice.controller.js'
import {
  attemptIdParamsSchema,
  attemptsQuerySchema,
  submitAttemptSchema,
} from './practice.validation.js'

export default function createPracticeRouter(service, authService, config) {
  const router = Router()
  const requireAuthentication = authenticate(authService, config)
  const controller = createPracticeController(service)

  router.post('/attempts', requireAuthentication, validate(submitAttemptSchema), controller.submitAttempt)
  router.get('/attempts', requireAuthentication, validate(attemptsQuerySchema, 'query'), controller.listAttempts)
  router.get('/attempts/:id', requireAuthentication, validate(attemptIdParamsSchema, 'params'), controller.getAttempt)
  return router
}
