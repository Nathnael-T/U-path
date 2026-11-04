import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import test from 'node:test'
import { createApp } from '../src/app.js'
import { authenticate } from '../src/middleware/authenticate.js'
import { requireAdmin } from '../src/middleware/authorize.js'

const config = {
  frontendOrigin: 'https://frontend.example.test',
  sessionCookieName: 'upath_session',
  sessionCookiePath: '/api',
  sessionMaxAgeSeconds: 3_600,
  sessionSameSite: 'lax',
  secureCookies: true,
}

function makeAuthService(overrides = {}) {
  return {
    async register() {
      return {
        id: 'user-id',
        email: 'learner@example.test',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        emailVerifiedAt: null,
        roles: ['student'],
      }
    },
    async login() {
      return {
        user: {
          id: 'user-id',
          email: 'learner@example.test',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          emailVerifiedAt: null,
          roles: ['student'],
        },
        sessionToken: 'raw-session-token-for-test',
      }
    },
    async authenticateSession(token) {
      if (token !== 'raw-session-token-for-test') return null
      return {
        sessionId: 'session-id',
        user: {
          id: 'user-id',
          email: 'learner@example.test',
          roles: ['student'],
        },
      }
    },
    async logout(token) {
      this.loggedOutToken = token
    },
    ...overrides,
  }
}

async function withServer(app, callback) {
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

function csrfHeaders() {
  return {
    Origin: config.frontendOrigin,
    'X-CSRF-Protection': '1',
    'Content-Type': 'application/json',
  }
}

test('register validates input and returns no password fields', async () => {
  const authService = makeAuthService()
  const app = createApp({ authService, config })

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        email: 'learner@example.test',
        password: 'a secure password 7',
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json()
    assert.deepEqual(body.user.roles, ['student'])
    assert.equal(JSON.stringify(body).includes('password'), false)

    const invalid = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        email: 'learner@example.test',
        password: 'short',
        administrator: true,
      }),
    })
    assert.equal(invalid.status, 400)
  })
})

test('login sets an HTTP-only cookie and never returns its token', async () => {
  const app = createApp({ authService: makeAuthService(), config })

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({
        email: 'learner@example.test',
        password: 'a secure password 7',
      }),
    })

    assert.equal(response.status, 200)
    const body = await response.text()
    assert.equal(body.includes('raw-session-token-for-test'), false)

    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /Secure/i)
    assert.match(cookie, /SameSite=lax/i)
    assert.match(cookie, /Path=\/api/i)
    assert.match(cookie, /Max-Age=3600/i)
  })
})

test('me requires a session and logout revokes it and clears the cookie', async () => {
  const authService = makeAuthService()
  const app = createApp({ authService, config })

  await withServer(app, async (baseUrl) => {
    const unauthenticated = await fetch(`${baseUrl}/api/auth/me`)
    assert.equal(unauthenticated.status, 401)

    const current = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: 'upath_session=raw-session-token-for-test' },
    })
    assert.equal(current.status, 200)
    assert.deepEqual((await current.json()).user.roles, ['student'])

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        ...csrfHeaders(),
        Cookie: 'upath_session=raw-session-token-for-test',
      },
    })

    assert.equal(logout.status, 204)
    assert.equal(authService.loggedOutToken, 'raw-session-token-for-test')
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/i)
  })
})

test('unsafe requests require the configured Origin and CSRF header', async () => {
  const authService = makeAuthService()
  const app = createApp({ authService, config })

  await withServer(app, async (baseUrl) => {
    const noOrigin = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.test', password: 'a secure password 7' }),
    })
    assert.equal(noOrigin.status, 403)

    const noCsrfHeader = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { Origin: config.frontendOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.test', password: 'a secure password 7' }),
    })
    assert.equal(noCsrfHeader.status, 403)
  })
})

test('CORS reflects only the configured origin and handles preflight safely', async () => {
  const app = createApp({ authService: makeAuthService(), config })

  await withServer(app, async (baseUrl) => {
    const allowed = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: config.frontendOrigin },
    })
    assert.equal(allowed.headers.get('access-control-allow-origin'), config.frontendOrigin)
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true')

    const rejectedPreflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.example.test',
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(rejectedPreflight.status, 403)
    assert.equal(rejectedPreflight.headers.get('access-control-allow-origin'), null)

    const acceptedPreflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: config.frontendOrigin,
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(acceptedPreflight.status, 204)
    assert.equal(acceptedPreflight.headers.get('access-control-allow-origin'), config.frontendOrigin)
    const allowedMethods = acceptedPreflight.headers.get('access-control-allow-methods')
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.ok(allowedMethods.split(',').map((value) => value.trim()).includes(method))
    }
  })
})

test('role authorization denies students and permits administrators', async () => {
  const service = makeAuthService()
  const app = express()
  app.get('/admin', authenticate(service, config), requireAdmin, (_request, response) => {
    response.json({ allowed: true })
  })
  app.use((error, _request, response, _next) => {
    response.status(500).json({ error: 'Unexpected error' })
  })

  await withServer(app, async (baseUrl) => {
    const denied = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: 'upath_session=raw-session-token-for-test' },
    })
    assert.equal(denied.status, 403)

    service.authenticateSession = async () => ({
      sessionId: 'session-id',
      user: { id: 'admin-id', email: 'admin@example.test', roles: ['admin'] },
    })
    const allowed = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: 'upath_session=raw-session-token-for-test' },
    })
    assert.equal(allowed.status, 200)
    assert.deepEqual(await allowed.json(), { allowed: true })
  })
})

test('login endpoint rate-limits repeated failures', async () => {
  const authService = makeAuthService({
    async login() {
      const error = new Error('Invalid email or password.')
      error.status = 401
      throw error
    },
  })
  const app = createApp({ authService, config })

  await withServer(app, async (baseUrl) => {
    let response
    for (let attempt = 0; attempt < 11; attempt += 1) {
      response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({
          email: 'learner@example.test',
          password: 'a secure password 7',
        }),
      })
    }
    assert.equal(response.status, 429)
  })
})
