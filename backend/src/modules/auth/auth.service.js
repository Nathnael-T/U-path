import { createHmac, randomBytes } from 'node:crypto'
import argon2 from 'argon2'
import {
  ARGON2_OPTIONS,
  GENERIC_AUTHENTICATION_ERROR,
} from './auth.constants.js'

export class AuthenticationError extends Error {
  constructor(message = GENERIC_AUTHENTICATION_ERROR) {
    super(message)
    this.name = 'AuthenticationError'
    this.status = 401
  }
}

export class ConflictError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConflictError'
    this.status = 409
  }
}

function normalizedEmail(email) {
  return email.trim().toLowerCase()
}

function safeUser(user) {
  return {
    id: user.id,
    email: user.email,
    createdAt: user.created_at,
    emailVerifiedAt: user.email_verified_at,
    roles: user.roles.map(({ role }) => role),
  }
}

export default class AuthService {
  constructor({
    repository,
    config,
    passwordHasher = argon2,
    clock = () => new Date(),
    randomToken = () => randomBytes(32).toString('base64url'),
  }) {
    this.repository = repository
    this.config = config
    this.passwordHasher = passwordHasher
    this.clock = clock
    this.randomToken = randomToken
  }

  hashSessionToken(token) {
    return createHmac('sha256', this.config.sessionSecret)
      .update(token)
      .digest('hex')
  }

  async register({ email, password }) {
    const normalized = normalizedEmail(email)
    const password_hash = await this.passwordHasher.hash(password, ARGON2_OPTIONS)

    try {
      const user = await this.repository.createUserWithStudentRole({
        email: email.trim(),
        normalized_email: normalized,
        password_hash,
      })
      return safeUser(user)
    } catch (error) {
      if (error?.code === 'P2002') {
        throw new ConflictError('An account with that email already exists.')
      }
      throw error
    }
  }

  async login({ email, password }) {
    const user = await this.repository.findUserByNormalizedEmail(normalizedEmail(email))

    if (!user) {
      await this.passwordHasher.hash(password, ARGON2_OPTIONS)
      throw new AuthenticationError()
    }

    const passwordMatches = await this.passwordHasher.verify(user.password_hash, password)

    if (!passwordMatches || user.disabled_at) {
      throw new AuthenticationError()
    }

    const token = this.randomToken()
    const now = this.clock()
    const expiresAt = new Date(now.getTime() + this.config.sessionMaxAgeSeconds * 1000)

    await this.repository.createSession({
      user_id: user.id,
      token_hash: this.hashSessionToken(token),
      expires_at: expiresAt,
      last_activity_at: now,
    })

    return { user: safeUser(user), sessionToken: token }
  }

  async authenticateSession(token) {
    if (!token || token.length > 256) {
      return null
    }

    const session = await this.repository.findSessionByTokenHash(this.hashSessionToken(token))
    const now = this.clock()

    if (
      !session
      || session.revoked_at
      || session.expires_at <= now
      || session.last_activity_at <= new Date(now.getTime() - this.config.sessionIdleTimeoutSeconds * 1000)
      || session.user.disabled_at
    ) {
      return null
    }

    const touchBefore = new Date(now.getTime() - this.config.sessionTouchIntervalSeconds * 1000)
    if (session.last_activity_at < touchBefore) {
      await this.repository.touchSession(session.id, touchBefore, now)
    }

    return { user: safeUser(session.user), sessionId: session.id }
  }

  async logout(token) {
    if (!token || token.length > 256) {
      return
    }

    await this.repository.revokeSessionByTokenHash(this.hashSessionToken(token), this.clock())
  }
}
