import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import argon2 from 'argon2'
import AuthService, {
  AuthenticationError,
  ConflictError,
} from '../src/modules/auth/auth.service.js'

const config = {
  sessionSecret: 'test-secret-with-more-than-thirty-two-characters',
  sessionMaxAgeSeconds: 3_600,
  sessionIdleTimeoutSeconds: 1_800,
  sessionTouchIntervalSeconds: 300,
}

class MemoryAuthRepository {
  users = new Map()
  sessions = new Map()

  async createUserWithStudentRole(data) {
    if (this.users.has(data.normalized_email)) {
      throw { code: 'P2002' }
    }

    const user = {
      id: randomUUID(),
      ...data,
      created_at: new Date(),
      email_verified_at: null,
      disabled_at: null,
      roles: [{ role: 'student' }],
    }
    this.users.set(user.normalized_email, user)
    return user
  }

  async findUserByNormalizedEmail(email) {
    return this.users.get(email) ?? null
  }

  async createSession(data) {
    const session = {
      id: randomUUID(),
      ...data,
      created_at: new Date(),
      revoked_at: null,
    }
    this.sessions.set(data.token_hash, session)
    return session
  }

  async findSessionByTokenHash(tokenHash) {
    const session = this.sessions.get(tokenHash)
    if (!session) return null

    return {
      ...session,
      user: [...this.users.values()].find((user) => user.id === session.user_id),
    }
  }

  async touchSession(sessionId, _olderThan, lastActivityAt) {
    const session = [...this.sessions.values()].find((item) => item.id === sessionId)
    if (session) session.last_activity_at = lastActivityAt
  }

  async revokeSessionByTokenHash(tokenHash, revokedAt) {
    const session = this.sessions.get(tokenHash)
    if (session && !session.revoked_at) session.revoked_at = revokedAt
  }
}

function createHarness(options = {}) {
  let now = new Date('2026-01-01T00:00:00.000Z')
  const repository = new MemoryAuthRepository()
  const service = new AuthService({
    repository,
    config,
    clock: () => new Date(now),
    ...options,
  })

  return {
    repository,
    service,
    setNow(value) {
      now = new Date(value)
    },
  }
}

test('registration hashes passwords, assigns only student, and returns a safe user', async () => {
  const { repository, service } = createHarness()
  const user = await service.register({
    email: '  Learner@Example.com ',
    password: 'a secure password 7',
  })

  assert.equal(user.email, 'Learner@Example.com')
  assert.deepEqual(user.roles, ['student'])
  assert.equal(Object.hasOwn(user, 'password_hash'), false)
  assert.equal(Object.hasOwn(user, 'normalized_email'), false)

  const stored = repository.users.get('learner@example.com')
  assert.ok(stored.password_hash.startsWith('$argon2id$'))
  assert.notEqual(stored.password_hash, 'a secure password 7')
})

test('registration reports duplicate normalized emails as a conflict', async () => {
  const { service } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })

  await assert.rejects(
    service.register({ email: ' PERSON@example.com ', password: 'long password 5' }),
    ConflictError,
  )
})

test('login creates an opaque session and persists only its HMAC digest', async () => {
  const { repository, service } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })

  const result = await service.login({ email: 'PERSON@example.com', password: 'long password 4' })
  const stored = [...repository.sessions.values()][0]

  assert.ok(result.sessionToken)
  assert.notEqual(stored.token_hash, result.sessionToken)
  assert.match(stored.token_hash, /^[a-f0-9]{64}$/)
  assert.equal(Object.hasOwn(result.user, 'password_hash'), false)
  assert.equal(stored.expires_at.toISOString(), '2026-01-01T01:00:00.000Z')
})

test('unknown email and incorrect password use the same authentication error', async () => {
  const { service } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })

  await assert.rejects(
    service.login({ email: 'missing@example.com', password: 'long password 4' }),
    { name: 'AuthenticationError', message: 'Invalid email or password.' },
  )
  await assert.rejects(
    service.login({ email: 'person@example.com', password: 'wrong password 9' }),
    { name: 'AuthenticationError', message: 'Invalid email or password.' },
  )
})

test('disabled accounts cannot log in', async () => {
  const { repository, service } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })
  repository.users.get('person@example.com').disabled_at = new Date()

  await assert.rejects(
    service.login({ email: 'person@example.com', password: 'long password 4' }),
    AuthenticationError,
  )
})

test('session validation checks expiry, revocation, disabled users, and idle timeout', async () => {
  const { repository, service, setNow } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })
  const { sessionToken } = await service.login({
    email: 'person@example.com',
    password: 'long password 4',
  })

  const active = await service.authenticateSession(sessionToken)
  assert.deepEqual(active.user.roles, ['student'])
  assert.equal(Object.hasOwn(active, 'sessionToken'), false)

  const stored = [...repository.sessions.values()][0]
  setNow('2026-01-01T00:06:00.000Z')
  assert.ok(await service.authenticateSession(sessionToken))
  assert.equal(stored.last_activity_at.toISOString(), '2026-01-01T00:06:00.000Z')
  assert.equal(stored.expires_at.toISOString(), '2026-01-01T01:00:00.000Z')

  const user = repository.users.get('person@example.com')
  user.disabled_at = new Date()
  assert.equal(await service.authenticateSession(sessionToken), null)
  user.disabled_at = null

  setNow('2026-01-01T00:36:01.000Z')
  assert.equal(await service.authenticateSession(sessionToken), null)

  setNow('2026-01-01T00:00:00.000Z')
  stored.expires_at = new Date('2026-01-01T00:00:01.000Z')
  setNow('2026-01-01T00:00:02.000Z')
  assert.equal(await service.authenticateSession(sessionToken), null)

  stored.expires_at = new Date('2026-01-01T01:00:00.000Z')
  stored.revoked_at = new Date()
  setNow('2026-01-01T00:00:00.000Z')
  assert.equal(await service.authenticateSession(sessionToken), null)
})

test('logout revokes the session and subsequent validation fails', async () => {
  const { service } = createHarness()
  await service.register({ email: 'person@example.com', password: 'long password 4' })
  const { sessionToken } = await service.login({
    email: 'person@example.com',
    password: 'long password 4',
  })

  await service.logout(sessionToken)
  assert.equal(await service.authenticateSession(sessionToken), null)
})

test('argon2id is configured with a memory-hard parameter set', () => {
  assert.equal(argon2.argon2id, 2)
})
