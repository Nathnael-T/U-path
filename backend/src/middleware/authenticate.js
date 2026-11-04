import { readSessionCookie } from '../utils/cookies.js'

export function authenticate(authService, config) {
  return async (request, response, next) => {
    const token = readSessionCookie(request, config.sessionCookieName)

    if (!token) {
      response.status(401).json({ error: 'Authentication required.' })
      return
    }

    try {
      const auth = await authService.authenticateSession(token)

      if (!auth) {
        response.status(401).json({ error: 'Authentication required.' })
        return
      }

      request.auth = auth
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function optionalAuthenticate(authService, config) {
  return async (request, _response, next) => {
    const token = readSessionCookie(request, config.sessionCookieName)
    if (!token) {
      next()
      return
    }

    try {
      const auth = await authService.authenticateSession(token)
      if (!auth) {
        next()
        return
      }
      request.auth = auth
      next()
    } catch (error) {
      next(error)
    }
  }
}
