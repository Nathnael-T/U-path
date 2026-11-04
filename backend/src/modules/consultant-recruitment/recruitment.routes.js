import { Router } from 'express'
import { z } from 'zod'
import { authenticate, optionalAuthenticate } from '../../middleware/authenticate.js'
import { requireAdmin } from '../../middleware/authorize.js'
import validate from '../../middleware/validate.js'
import { createConsultantRecruitmentController } from './recruitment.controller.js'
import {
  applicationIdParamsSchema,
  applicationListQuerySchema,
  invitationIdParamsSchema,
  invitationTokenSchema,
  reviewApplicationSchema,
  submitApplicationSchema,
} from './recruitment.validation.js'

const invitationListQuerySchema = z.object({
  application_id: applicationIdParamsSchema.shape.id.optional(),
}).strict()

function createApplicationRateLimiter(service) {
  return async (request, response, next) => {
    try {
      const result = await service.consumeSubmissionRateLimit(request.socket.remoteAddress)
      if (!result.allowed) {
        response.set('Retry-After', String(result.retryAfterSeconds))
        response.status(429).json({ error: 'Too many consultant application attempts. Try again later.' })
        return
      }
      next()
    } catch (error) {
      next(error)
    }
  }
}

export default function createConsultantRecruitmentRouter(service, authService, config) {
  const router = Router()
  const controller = createConsultantRecruitmentController(service)
  const requireAuthentication = authenticate(authService, config)
  const requireAdministrator = [requireAuthentication, requireAdmin]

  router.get('/subjects', controller.listSubjects)
  router.post(
    '/applications',
    createApplicationRateLimiter(service),
    optionalAuthenticate(authService, config),
    validate(submitApplicationSchema),
    controller.submitApplication,
  )
  router.get('/applications/:id', requireAuthentication, validate(applicationIdParamsSchema, 'params'), controller.getOwnApplication)

  router.get('/admin/applications', ...requireAdministrator, validate(applicationListQuerySchema, 'query'), controller.listAdminApplications)
  router.get('/admin/applications/:id', ...requireAdministrator, validate(applicationIdParamsSchema, 'params'), controller.getAdminApplication)
  router.patch('/admin/applications/:id/review', ...requireAdministrator, validate(applicationIdParamsSchema, 'params'), validate(reviewApplicationSchema), controller.reviewApplication)
  router.post('/admin/applications/:id/invitations', ...requireAdministrator, validate(applicationIdParamsSchema, 'params'), controller.prepareInvitation)

  router.get('/admin/invitations', ...requireAdministrator, validate(invitationListQuerySchema, 'query'), controller.listInvitations)
  router.patch('/admin/invitations/:id/sent', ...requireAdministrator, validate(invitationIdParamsSchema, 'params'), controller.markInvitationSent)
  router.patch('/admin/invitations/:id/failed', ...requireAdministrator, validate(invitationIdParamsSchema, 'params'), controller.failInvitation)

  router.post('/invitations/accept', requireAuthentication, validate(invitationTokenSchema), controller.acceptInvitation)
  return router
}
