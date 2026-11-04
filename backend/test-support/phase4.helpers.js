import { once } from 'node:events'
import { createApp } from '../src/app.js'

export const config = {
  frontendOrigin: 'https://frontend.example.test',
  sessionCookieName: 'upath_session',
  sessionCookiePath: '/api',
  sessionMaxAgeSeconds: 3_600,
  sessionSameSite: 'lax',
  secureCookies: true,
}

export function createTestAuthService() {
  const users = {
    'student-session': { id: 'student-id', email: 'student@example.test', roles: ['student'] },
    'consultant-session': { id: 'consultant-id', email: 'consultant@example.test', roles: ['consultant'] },
    'admin-session': { id: 'admin-id', email: 'admin@example.test', roles: ['admin'] },
  }
  return {
    async authenticateSession(token) {
      const user = users[token]
      return user ? { sessionId: `session-${user.id}`, user } : null
    },
  }
}

export function createPhase4App(services) {
  return createApp({ authService: createTestAuthService(), config, services })
}

export async function withServer(app, callback) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()

  try {
    await callback(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
  }
}

export function authenticatedHeaders(role = 'student', json = false) {
  const headers = {
    Cookie: `upath_session=${role}-session`,
    Origin: config.frontendOrigin,
    'X-CSRF-Protection': '1',
  }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}
