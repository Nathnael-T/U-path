import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AdministratorEmailExistsError,
  AdministratorNotFoundError,
  LastAdministratorError,
  RemovalConfirmationError,
  PasswordResetConfirmationError,
  createAdditionalAdministrator,
  listAdministrators,
  removeAdministrator,
  resetAdministratorPassword,
  updateAdministrator,
  validateAdministratorUpdate,
} from '../prisma/admin-manage.js'
import { ARGON2_OPTIONS } from '../src/modules/auth/auth.constants.js'

function createPrisma({
  adminRows = [],
  existingUser = null,
  targetRole = null,
  activeAdminCount = 2,
  passwordHash = 'sensitive-password-hash',
} = {}) {
  const events = []
  const transaction = {
    appUsers: {
      async findUnique(args) {
        events.push({ type: 'find-user', args })
        return existingUser
      },
      async create(args) {
        events.push({ type: 'create-user', args })
        return { id: 'new-admin-id' }
      },
      async update(args) {
        events.push({ type: 'update-user', args })
        return args
      },
    },
    profiles: {
      async create(args) {
        events.push({ type: 'create-profile', args })
        return args.data
      },
      async update(args) {
        events.push({ type: 'update-profile', args })
        return args
      },
    },
    userRoles: {
      async findMany(args) {
        events.push({ type: 'find-roles', args })
        if (Object.hasOwn(args, 'where') && args.where.role === 'admin') {
          if (args.where.user) {
            return Array.from({ length: activeAdminCount }, (_, index) => ({
              user_id: index === 0 ? 'target-admin' : `active-admin-${index}`,
            }))
          }
          return adminRows
        }
        return []
      },
      async findUnique(args) {
        events.push({ type: 'find-role', args })
        return targetRole
      },
      async create(args) {
        events.push({ type: 'create-role', args })
        return args.data
      },
      async delete(args) {
        events.push({ type: 'delete-role', args })
        return args
      },
    },
    authSessions: {
      async updateMany(args) {
        events.push({ type: 'revoke-sessions', args })
        return { count: 1 }
      },
    },
  }

  return {
    events,
    prisma: {
      userRoles: {
        async findMany(args) {
          events.push({ type: 'list-admins', args })
          return adminRows
        },
      },
      async $transaction(callback) {
        events.push({ type: 'transaction-start' })
        try {
          const result = await callback(transaction)
          events.push({ type: 'transaction-commit' })
          return result
        } catch (error) {
          events.push({ type: 'transaction-rollback' })
          throw error
        }
      },
      async $disconnect() {
        events.push({ type: 'disconnect' })
      },
    },
  }
}

test('lists only safe administrator fields and never password data', async () => {
  const { prisma, events } = createPrisma({
    adminRows: [{
      user: {
        id: 'admin-id',
        email: 'admin@example.com',
        disabled_at: null,
        profile: { display_name: 'Administrator' },
      },
    }],
  })

  const accounts = await listAdministrators(prisma)
  assert.deepEqual(accounts, [{
    id: 'admin-id',
    email: 'admin@example.com',
    display_name: 'Administrator',
    active: true,
  }])
  const serialized = JSON.stringify(accounts)
  assert.equal(serialized.includes('password'), false)
  assert.equal(serialized.includes('hash'), false)
  assert.equal(events.find(({ type }) => type === 'list-admins').args.select.user.select.password_hash, undefined)
})

test('creating an additional administrator rejects an existing account instead of promoting it', async () => {
  const { prisma, events } = createPrisma({
    existingUser: { id: 'existing-user-id' },
  })
  const passwordHasher = {
    async hash(password, options) {
      events.push({ type: 'hash', password, options })
      return 'sensitive-password-hash'
    },
  }

  await assert.rejects(
    createAdditionalAdministrator({
      prisma,
      display_name: 'New Admin',
      email: 'existing@example.com',
      password: 'valid password 123!',
      passwordHasher,
    }),
    AdministratorEmailExistsError,
  )
  assert.equal(events.some(({ type }) => type === 'create-role'), false)
  assert.equal(events.some(({ type }) => type === 'update-user'), false)
})

test('creates a new independent administrator account with validated duplicate protection', async () => {
  const { prisma, events } = createPrisma()
  const passwordHasher = {
    async hash(password, options) {
      events.push({ type: 'hash', password, options })
      return 'sensitive-password-hash'
    },
  }

  const result = await createAdditionalAdministrator({
    prisma,
    display_name: '  New Admin  ',
    email: ' Admin@Example.com ',
    password: 'valid password 123!',
    passwordHasher,
  })

  assert.deepEqual(result, { id: 'new-admin-id' })
  assert.equal(events.find(({ type }) => type === 'create-user').args.data.password_hash,
    'sensitive-password-hash')
  assert.deepEqual(events.find(({ type }) => type === 'create-profile').args.data, {
    id: 'new-admin-id',
    display_name: 'New Admin',
  })
  assert.deepEqual(events.find(({ type }) => type === 'create-role').args.data, {
    user_id: 'new-admin-id',
    role: 'admin',
  })
  assert.equal(events.find(({ type }) => type === 'hash').options, ARGON2_OPTIONS)
})

test('updates administrator display name and email with duplicate email protection', async () => {
  const { prisma, events } = createPrisma({
    targetRole: {
      role: 'admin',
      user: { id: 'admin-id', disabled_at: null },
    },
  })

  assert.deepEqual(
    validateAdministratorUpdate({
      display_name: '  Updated Admin ',
      email: ' Updated@Example.com ',
    }),
    {
      display_name: 'Updated Admin',
      email: 'Updated@Example.com',
      normalized_email: 'updated@example.com',
    },
  )

  const result = await updateAdministrator({
    prisma,
    userId: 'admin-id',
    display_name: 'Updated Admin',
    email: 'Updated@Example.com',
  })
  assert.deepEqual(result, { id: 'admin-id' })
  assert.deepEqual(events.find(({ type }) => type === 'update-profile').args.data, {
    display_name: 'Updated Admin',
  })
  assert.deepEqual(events.find(({ type }) => type === 'update-user').args.data, {
    email: 'Updated@Example.com',
    normalized_email: 'updated@example.com',
  })

  const duplicate = createPrisma({
    targetRole: {
      role: 'admin',
      user: { id: 'admin-id', disabled_at: null },
    },
    existingUser: { id: 'another-user-id' },
  })
  await assert.rejects(
    updateAdministrator({
      prisma: duplicate.prisma,
      userId: 'admin-id',
      display_name: 'Updated Admin',
      email: 'other@example.com',
    }),
    AdministratorEmailExistsError,
  )
})

test('password reset hashes a confirmed replacement and never prints it', async () => {
  const { prisma, events } = createPrisma({
    targetRole: {
      role: 'admin',
      user: { id: 'admin-id', disabled_at: null },
    },
  })
  const passwordHasher = {
    async hash(password, options) {
      events.push({ type: 'hash', password, options })
      return 'replacement-sensitive-hash'
    },
  }

  await assert.rejects(
    resetAdministratorPassword({
      prisma,
      userId: 'admin-id',
      password: 'replacement password 123!',
      confirmed: false,
      passwordHasher,
    }),
    PasswordResetConfirmationError,
  )

  const result = await resetAdministratorPassword({
    prisma,
    userId: 'admin-id',
    password: 'replacement password 123!',
    confirmed: true,
    passwordHasher,
  })
  assert.deepEqual(result, { id: 'admin-id' })
  assert.equal(events.find(({ type }) => type === 'update-user').args.data.password_hash,
    'replacement-sensitive-hash')
  assert.equal(events.find(({ type }) => type === 'hash').options, ARGON2_OPTIONS)
})

test('removal requires confirmation and protects the last active administrator', async () => {
  const { prisma } = createPrisma()
  await assert.rejects(
    removeAdministrator({ prisma, userId: 'target-admin', confirmed: false }),
    RemovalConfirmationError,
  )

  await assert.rejects(
    removeAdministrator({
      prisma: createPrisma({
        targetRole: {
          role: 'admin',
          user: { id: 'target-admin', disabled_at: null },
        },
        activeAdminCount: 1,
      }).prisma,
      userId: 'target-admin',
      confirmed: true,
    }),
    LastAdministratorError,
  )
})

test('removal safely disables an account, revokes sessions, and removes admin access', async () => {
  const { prisma, events } = createPrisma({
    targetRole: {
      role: 'admin',
      user: { id: 'target-admin', disabled_at: null },
    },
    activeAdminCount: 2,
  })

  const result = await removeAdministrator({
    prisma,
    userId: 'target-admin',
    confirmed: true,
    clock: () => new Date('2026-12-22T23:30:00.000Z'),
  })

  assert.deepEqual(result, {
    id: 'target-admin',
    disabled: true,
    adminRoleRemoved: true,
  })
  assert.equal(events.find(({ type }) => type === 'update-user').args.data.disabled_at.toISOString(),
    '2026-12-22T23:30:00.000Z')
  assert.deepEqual(events.find(({ type }) => type === 'delete-role').args, {
    where: { user_id: 'target-admin' },
  })
  assert.deepEqual(events.find(({ type }) => type === 'revoke-sessions').args, {
    where: { user_id: 'target-admin', revoked_at: null },
    data: { revoked_at: new Date('2026-12-22T23:30:00.000Z') },
  })
})

test('removal rejects accounts that are not administrators', async () => {
  const { prisma } = createPrisma({
    targetRole: {
      role: 'student',
      user: { id: 'student-id', disabled_at: null },
    },
  })
  await assert.rejects(
    removeAdministrator({
      prisma,
      userId: 'student-id',
      confirmed: true,
    }),
    AdministratorNotFoundError,
  )
})
