import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { authenticate } from '../../middleware/authenticate.js'
import { requireAdmin, requireStudent } from '../../middleware/authorize.js'
import validate from '../../middleware/validate.js'
import { createLearningController } from './learning.controller.js'
import {
  questionIdParamsSchema,
  questionListQuerySchema,
  answerBodySchema,
  saveQuestionSchema,
} from './learning.validation.js'

export default function createLearningRouter(service, authService, config) {
  const router = Router()
  const controller = createLearningController(service)
  const requireAuthentication = authenticate(authService, config)
  const requireAdministrator = [requireAuthentication, requireAdmin]
  const limitAnswerReveals = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many answer checks. Try again later.' },
  })

  router.get('/admin/questions', ...requireAdministrator, validate(questionListQuerySchema, 'query'), controller.listAdminQuestions)
  router.post('/admin/questions', ...requireAdministrator, validate(saveQuestionSchema), controller.saveQuestion)
  router.put('/admin/questions/:questionId', ...requireAdministrator, validate(questionIdParamsSchema, 'params'), validate(saveQuestionSchema), controller.saveQuestion)
  router.post('/admin/questions/:questionId/archive', ...requireAdministrator, validate(questionIdParamsSchema, 'params'), controller.archiveQuestion)

  router.get('/questions', validate(questionListQuerySchema, 'query'), controller.listQuestions)
  router.get('/questions/:questionId', validate(questionIdParamsSchema, 'params'), validate(questionListQuerySchema, 'query'), controller.getQuestion)
  router.post(
    '/questions/:questionId/answer',
    requireAuthentication,
    requireStudent,
    limitAnswerReveals,
    validate(questionIdParamsSchema, 'params'),
    validate(answerBodySchema),
    controller.revealAnswer,
  )

  return router
}
