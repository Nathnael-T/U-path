import { readSessionCookie, setSessionCookie, clearSessionCookie } from '../../utils/cookies.js'

export function createAuthController(authService, config) {
  return {
    register: async (request, response) => {
      const user = await authService.register(request.validatedBody)
      response.status(201).json({ user })
    },

    login: async (request, response) => {
      const { user, sessionToken } = await authService.login(request.validatedBody)
      setSessionCookie(response, sessionToken, config)
      response.json({ user })
    },

    me: (request, response) => {
      response.json({ user: request.auth.user })
    },

    logout: async (request, response) => {
      const token = readSessionCookie(request, config.sessionCookieName)
      try {
        await authService.logout(token)
      } finally {
        clearSessionCookie(response, config)
      }
      response.status(204).end()
    },
  }
}
