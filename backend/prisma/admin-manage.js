import 'dotenv/config'
import argon2 from 'argon2'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPrismaClient } from '../src/config/database.js'
import { ARGON2_OPTIONS } from '../src/modules/auth/auth.constants.js'
import { registrationSchema } from '../src/modules/auth/auth.validation.js'
import { readHiddenInput } from './admin-create.js'

const displayNameMaximumLength = 120

export class AdministratorInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AdministratorInputError'
  }
}

export class AdministratorNotFoundError extends Error {
  constructor() {
    super('Administrator account was not found.')
    this.name = 'AdministratorNotFoundError'
  }
}

export class AdministratorEmailExistsError extends Error {
  constructor() {
    super('An account with this email already exists.')
    this.name = 'AdministratorEmailExistsError'
  }
}

export class LastAdministratorError extends Error {
  constructor() {
    super('The last active administrator cannot be removed or disabled.')
    this.name = 'LastAdministratorError'
  }
}

export class RemovalConfirmationError extends Error {
  constructor() {
    super('Removal was cancelled; no account was changed.')
    this.name = 'RemovalConfirmationError'
  }
}

export class PasswordResetConfirmationError extends Error {
  constructor() {
    super('Password reset was cancelled; no password was changed.')
    this.name = 'PasswordResetConfirmationError'
  }
}

function normalizeEmail(email) {
  const result = registrationSchema.safeParse({
    email,
    password: 'ValidPassword123!',
  })
  if (!result.success) {
    throw new AdministratorInputError(
      result.error.issues[0]?.message ?? 'Invalid email address.',
    )
  }
  return {
    email: result.data.email,
    normalized_email: result.data.email.toLowerCase(),
  }
}

export function validateAdministratorUpdate({ display_name, email }) {
  if (typeof display_name !== 'string') {
    throw new AdministratorInputError('Display name is required.')
  }
  const normalizedDisplayName = display_name.trim()
  if (!normalizedDisplayName) {
    throw new AdministratorInputError('Display name is required.')
  }
  if ([...normalizedDisplayName].length > displayNameMaximumLength) {
    throw new AdministratorInputError(
      `Display name must be at most ${displayNameMaximumLength} characters.`,
    )
  }
  return {
    display_name: normalizedDisplayName,
    ...normalizeEmail(email),
  }
}

export function validateAdministratorPassword(password) {
  const result = registrationSchema.safeParse({
    email: 'validation@example.com',
    password,
  })
  if (!result.success) {
    throw new AdministratorInputError(
      result.error.issues[0]?.message ?? 'Invalid password.',
    )
  }
  return password
}

export async function listAdministrators(prisma) {
  const accounts = await prisma.userRoles.findMany({
    where: { role: 'admin' },
    select: {
      user: {
        select: {
          id: true,
          email: true,
          disabled_at: true,
          profile: { select: { display_name: true } },
        },
      },
    },
  })

  return accounts.map(({ user }) => ({
    id: user.id,
    email: user.email,
    display_name: user.profile?.display_name ?? null,
    active: user.disabled_at === null,
  }))
}

export async function createAdditionalAdministrator({
  prisma,
  display_name,
  email,
  password,
  passwordHasher = argon2,
}) {
  const result = registrationSchema.safeParse({ email, password })
  if (!result.success) {
    throw new AdministratorInputError(
      result.error.issues[0]?.message ?? 'Invalid administrator input.',
    )
  }
  const normalizedDisplayName = typeof display_name === 'string'
    ? display_name.trim()
    : ''
  if (!normalizedDisplayName) {
    throw new AdministratorInputError('Display name is required.')
  }
  if ([...normalizedDisplayName].length > displayNameMaximumLength) {
    throw new AdministratorInputError(
      `Display name must be at most ${displayNameMaximumLength} characters.`,
    )
  }

  const normalizedEmail = result.data.email.toLowerCase()
  const passwordHash = await passwordHasher.hash(password, ARGON2_OPTIONS)

  return prisma.$transaction(async (transaction) => {
    const existing = await transaction.appUsers.findUnique({
      where: { normalized_email: normalizedEmail },
      select: { id: true },
    })
    if (existing) throw new AdministratorEmailExistsError()

    const user = await transaction.appUsers.create({
      data: {
        email: result.data.email,
        normalized_email: normalizedEmail,
        password_hash: passwordHash,
      },
      select: { id: true },
    })
    await transaction.profiles.create({
      data: { id: user.id, display_name: normalizedDisplayName },
    })
    await transaction.userRoles.create({
      data: { user_id: user.id, role: 'admin' },
    })
    return { id: user.id }
  })
}

export async function updateAdministrator({
  prisma,
  userId,
  display_name,
  email,
}) {
  const input = validateAdministratorUpdate({ display_name, email })
  return prisma.$transaction(async (transaction) => {
    const role = await transaction.userRoles.findUnique({
      where: { user_id: userId },
      select: {
        role: true,
        user: { select: { id: true, disabled_at: true } },
      },
    })
    if (!role || role.role !== 'admin' || role.user.disabled_at !== null) {
      throw new AdministratorNotFoundError()
    }

    const duplicate = await transaction.appUsers.findUnique({
      where: { normalized_email: input.normalized_email },
      select: { id: true },
    })
    if (duplicate && duplicate.id !== userId) {
      throw new AdministratorEmailExistsError()
    }

    await transaction.appUsers.update({
      where: { id: userId },
      data: {
        email: input.email,
        normalized_email: input.normalized_email,
      },
    })
    await transaction.profiles.update({
      where: { id: userId },
      data: { display_name: input.display_name },
    })
    return { id: userId }
  })
}

export async function resetAdministratorPassword({
  prisma,
  userId,
  password,
  confirmed = false,
  passwordHasher = argon2,
}) {
  if (!confirmed) throw new PasswordResetConfirmationError()
  validateAdministratorPassword(password)
  const passwordHash = await passwordHasher.hash(password, ARGON2_OPTIONS)

  return prisma.$transaction(async (transaction) => {
    const role = await transaction.userRoles.findUnique({
      where: { user_id: userId },
      select: {
        role: true,
        user: { select: { id: true, disabled_at: true } },
      },
    })
    if (!role || role.role !== 'admin' || role.user.disabled_at !== null) {
      throw new AdministratorNotFoundError()
    }
    await transaction.appUsers.update({
      where: { id: userId },
      data: { password_hash: passwordHash },
    })
    return { id: userId }
  })
}

export async function removeAdministrator({
  prisma,
  userId,
  confirmed = false,
  clock = () => new Date(),
}) {
  if (!confirmed) throw new RemovalConfirmationError()

  return prisma.$transaction(async (transaction) => {
    const targetRole = await transaction.userRoles.findUnique({
      where: { user_id: userId },
      select: {
        role: true,
        user: { select: { id: true, disabled_at: true } },
      },
    })
    if (!targetRole || targetRole.role !== 'admin') {
      throw new AdministratorNotFoundError()
    }

    if (targetRole.user.disabled_at === null) {
      const activeAdmins = await transaction.userRoles.findMany({
        where: { role: 'admin', user: { disabled_at: null } },
        select: { user_id: true },
      })
      if (activeAdmins.length <= 1) throw new LastAdministratorError()
    }

    await transaction.appUsers.update({
      where: { id: userId },
      data: { disabled_at: clock() },
    })
    await transaction.userRoles.delete({
      where: { user_id: userId },
    })
    if (transaction.authSessions?.updateMany) {
      await transaction.authSessions.updateMany({
        where: { user_id: userId, revoked_at: null },
        data: { revoked_at: clock() },
      })
    }
    return { id: userId, disabled: true, adminRoleRemoved: true }
  })
}

function safeFailureMessage(error) {
  if (error instanceof AdministratorInputError
    || error instanceof AdministratorNotFoundError
    || error instanceof AdministratorEmailExistsError
    || error instanceof LastAdministratorError
    || error instanceof RemovalConfirmationError
    || error instanceof PasswordResetConfirmationError) {
    return error.message
  }
  if (error?.code === 'P2002') {
    return 'A uniqueness conflict prevented the operation.'
  }
  return 'Administrator operation failed. Check database state before retrying; sensitive details were not printed.'
}

async function promptVisible(terminal, prompt) {
  return (await terminal.question(prompt)).trim()
}

async function selectAdministrator(input, output) {
  const terminal = createInterface({ input, output })
  try {
    const id = await promptVisible(terminal, 'Administrator ID: ')
    return id
  } finally {
    terminal.close()
  }
}

export async function runAdminManage({
  input = process.stdin,
  output = process.stdout,
  errorOutput = process.stderr,
  prismaFactory = createPrismaClient,
  passwordHasher = argon2,
  clock = () => new Date(),
  args = process.argv.slice(2),
  databaseUrl = process.env.DIRECT_DATABASE_URL,
  caCertificatePath = process.env.DATABASE_CA_CERT_PATH,
  caCertificateBase64 = process.env.DATABASE_CA_CERT_PEM_BASE64,
} = {}) {
  if (args.length > 0) {
    errorOutput.write('This command does not accept command-line arguments.\n')
    return false
  }
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    errorOutput.write('Administrator management requires an interactive terminal.\n')
    return false
  }
  if (!databaseUrl) {
    errorOutput.write('DIRECT_DATABASE_URL is required.\n')
    return false
  }

  let prisma
  let succeeded = false
  try {
    prisma = prismaFactory(databaseUrl, caCertificatePath
      || caCertificateBase64
      ? {
          caCertificatePath: caCertificatePath || undefined,
          caCertificateBase64: caCertificateBase64 || undefined,
        }
      : undefined)
    const terminal = createInterface({ input, output })

    try {
      while (true) {
        output.write('\nUPath administrator management\n')
        output.write('1. List existing admin accounts\n')
        output.write('2. Create additional admin account\n')
        output.write('3. Update admin display name or email\n')
        output.write('4. Reset admin password\n')
        output.write('5. Remove admin account\n')
        output.write('0. Exit\n')

        const choice = await promptVisible(terminal, 'Choose an option: ')
        if (choice === '0') break

        if (choice === '1') {
          const accounts = await listAdministrators(prisma)
          if (!accounts.length) {
            output.write('No administrator accounts found.\n')
          } else {
            for (const account of accounts) {
              output.write([
                `ID: ${account.id}`,
                `Email: ${account.email}`,
                `Display name: ${account.display_name ?? '(not set)'}`,
                `Status: ${account.active ? 'active' : 'disabled'}`,
              ].join(' | ') + '\n')
            }
          }
          continue
        }

        if (choice === '2') {
          const display_name = await promptVisible(terminal, 'Administrator display name: ')
          const email = await promptVisible(terminal, 'Administrator email: ')
          const password = await readHiddenInput('Password: ', { input, output })
          const confirmation = await readHiddenInput('Confirm password: ', { input, output })
          if (password !== confirmation) {
            throw new AdministratorInputError('Passwords do not match.')
          }
          const result = await createAdditionalAdministrator({
            prisma,
            display_name,
            email,
            password,
            passwordHasher,
          })
          output.write(`Administrator created. ID: ${result.id}\n`)
          continue
        }

        if (choice === '3') {
          const userId = await promptVisible(terminal, 'Administrator ID: ')
          const display_name = await promptVisible(terminal, 'New display name (blank to keep current): ')
          const email = await promptVisible(terminal, 'New email (blank to keep current): ')

          const accounts = await listAdministrators(prisma)
          const account = accounts.find((item) => item.id === userId)
          if (!account) throw new AdministratorNotFoundError()
          const result = await updateAdministrator({
            prisma,
            userId,
            display_name: display_name || account.display_name || '',
            email: email || account.email,
          })
          output.write(`Administrator updated. ID: ${result.id}\n`)
          continue
        }

        if (choice === '4') {
          const userId = await promptVisible(terminal, 'Administrator ID: ')
          const confirm = await promptVisible(terminal, 'Reset this administrator password? (yes/no): ')
          if (confirm.toLowerCase() !== 'yes') {
            throw new PasswordResetConfirmationError()
          }
          const password = await readHiddenInput('New password: ', { input, output })
          const confirmation = await readHiddenInput('Confirm new password: ', { input, output })
          if (password !== confirmation) {
            throw new AdministratorInputError('Passwords do not match.')
          }
          const result = await resetAdministratorPassword({
            prisma,
            userId,
            password,
            confirmed: true,
            passwordHasher,
          })
          output.write(`Administrator password reset. ID: ${result.id}\n`)
          continue
        }

        if (choice === '5') {
          const userId = await promptVisible(terminal, 'Administrator ID: ')
          const confirm = await promptVisible(terminal, 'Disable account and remove admin access? (yes/no): ')
          if (confirm.toLowerCase() !== 'yes') {
            throw new RemovalConfirmationError()
          }
          const result = await removeAdministrator({
            prisma,
            userId,
            confirmed: true,
            clock,
          })
          output.write(`Administrator disabled and admin access removed. ID: ${result.id}\n`)
          continue
        }

        output.write('Invalid option. Choose 0-5.\n')
      }
      succeeded = true
    } finally {
      terminal.close()
    }
  } catch (error) {
    errorOutput.write(`${safeFailureMessage(error)}\n`)
  } finally {
    if (prisma) {
      try {
        await prisma.$disconnect()
      } catch {
        errorOutput.write('Prisma Client disconnect failed.\n')
        succeeded = false
      }
    }
  }

  return succeeded
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = (await runAdminManage()) ? 0 : 1
}
