import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import validate from '../../middleware/validate.js'
import { createProfilesController } from './profiles.controller.js'
import { updateProfileSchema } from './profiles.validation.js'

export default function createProfilesRouter(service, authService, config) {
  const router = Router()
  const requireAuthentication = authenticate(authService, config)
  const controller = createProfilesController(service)

  router.get('/me', requireAuthentication, controller.getMe)
  router.patch('/me', requireAuthentication, validate(updateProfileSchema), controller.updateMe)
  return router
}
