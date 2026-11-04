import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import { requireAdmin } from '../../middleware/authorize.js'
import validate from '../../middleware/validate.js'
import { createOpportunitiesController } from './opportunities.controller.js'
import {
  adminOpportunityQuerySchema,
  applicationCreateSchema,
  applicationIdParamsSchema,
  applicationListQuerySchema,
  applicationStatusSchema,
  bookmarkParamsSchema,
  createOpportunitySchema,
  opportunityIdParamsSchema,
  opportunityListQuerySchema,
  updateOpportunitySchema,
} from './opportunities.validation.js'

export default function createOpportunitiesRouter(service, authService, config) {
  const router = Router()
  const controller = createOpportunitiesController(service)
  const requireAuthentication = authenticate(authService, config)
  const requireAdministrator = [requireAuthentication, requireAdmin]

  router.get('/admin', ...requireAdministrator, validate(adminOpportunityQuerySchema, 'query'), controller.listAdmin)
  router.post('/', ...requireAdministrator, validate(createOpportunitySchema), controller.createOpportunity)
  router.patch('/:id', ...requireAdministrator, validate(opportunityIdParamsSchema, 'params'), validate(updateOpportunitySchema), controller.updateOpportunity)

  router.post('/applications', requireAuthentication, validate(applicationCreateSchema), controller.submitApplication)
  router.get('/applications', requireAuthentication, validate(applicationListQuerySchema, 'query'), controller.listApplications)
  router.get('/applications/:id', requireAuthentication, validate(applicationIdParamsSchema, 'params'), controller.getApplication)
  router.patch('/applications/:id/status', ...requireAdministrator, validate(applicationIdParamsSchema, 'params'), validate(applicationStatusSchema), controller.updateApplicationStatus)

  router.get('/bookmarks', requireAuthentication, validate(applicationListQuerySchema.omit({ status: true }), 'query'), controller.listBookmarks)
  router.post('/bookmarks/:opportunityId', requireAuthentication, validate(bookmarkParamsSchema, 'params'), controller.addBookmark)
  router.delete('/bookmarks/:opportunityId', requireAuthentication, validate(bookmarkParamsSchema, 'params'), controller.removeBookmark)

  router.get('/', validate(opportunityListQuerySchema, 'query'), controller.listPublished)
  router.get('/:id', validate(opportunityIdParamsSchema, 'params'), controller.getPublished)
  return router
}
