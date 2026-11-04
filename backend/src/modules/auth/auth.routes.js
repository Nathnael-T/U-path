import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { authenticate } from '../../middleware/authenticate.js'
import validate from '../../middleware/validate.js'
import { createAuthController } from './auth.controller.js'
import { loginSchema, registrationSchema } from './auth.validation.js'

const rateLimitResponse = { error: 'Too many authentication attempts. Try again later.' }

function createAuthLimiter(max) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: rateLimitResponse,
  })
}

export default function createAuthRouter(authService, config) {
  const router = Router()
  const controller = createAuthController(authService, config)
  const requireAuthentication = authenticate(authService, config)

  router.post('/register', createAuthLimiter(5), validate(registrationSchema), controller.register)
  router.post('/login', createAuthLimiter(10), validate(loginSchema), controller.login)
  router.get('/me', requireAuthentication, controller.me)
  router.post('/logout', requireAuthentication, controller.logout)

  return router
}
