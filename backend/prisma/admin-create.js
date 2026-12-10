import 'dotenv/config'
import argon2 from 'argon2'
import { createInterface, emitKeypressEvents } from 'node:readline'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPrismaClient } from '../src/config/database.js'
import { ARGON2_OPTIONS } from '../src/modules/auth/auth.constants.js'
import { registrationSchema } from '../src/modules/auth/auth.validation.js'

const ADMIN_BOOTSTRAP_LOCK_ID = 720_250_953_401
const displayNameMaximumLength = 120

export class AdministratorAlreadyExistsError extends Error {
  constructor() {
    super('An administrator already exists. No account was changed.')
    this.name = 'AdministratorAlreadyExistsError'
  }
}

export class AdministratorEmailExistsError extends Error {
  constructor() {
    super('An account with this email already exists. No account was changed.')
    this.name = 'AdministratorEmailExistsError'
  }
}

class AdministratorInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AdministratorInputError'
  }
}

class AdministratorConfigurationError extends Error {
  constructor() {
    super('DIRECT_DATABASE_URL is required.')
    this.name = 'AdministratorConfigurationError'
  }
}

class PromptCancelledError extends Error {
  constructor() {
    super('Administrator creation was cancelled.')
    this.name = 'PromptCancelledError'
  }
}

export function validateAdministratorInput({ display_name, email, password }) {
  const credentials = registrationSchema.safeParse({ email, password })
  if (!credentials.success) {
    const message = credentials.error.issues[0]?.message ?? 'Invalid administrator input.'
    throw new AdministratorInputError(message)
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
    email: credentials.data.email,
    normalized_email: credentials.data.email.toLowerCase(),
    password: credentials.data.password,
  }
}

export async function createInitialAdministrator({
  prisma,
  display_name,
  email,
  password,
  passwordHasher = argon2,
}) {
  const input = validateAdministratorInput({ display_name, email, password })
  const password_hash = await passwordHasher.hash(input.password, ARGON2_OPTIONS)

  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`
      SELECT pg_catalog.pg_advisory_xact_lock(${ADMIN_BOOTSTRAP_LOCK_ID}::bigint)
    `

    const existingAdministrator = await transaction.userRoles.findFirst({
      where: { role: 'admin' },
      select: { user_id: true },
    })
    if (existingAdministrator) {
      throw new AdministratorAlreadyExistsError()
    }

    const existingUser = await transaction.appUsers.findUnique({
      where: { normalized_email: input.normalized_email },
      select: { id: true },
    })
    if (existingUser) {
      throw new AdministratorEmailExistsError()
    }

    const user = await transaction.appUsers.create({
      data: {
        email: input.email,
        normalized_email: input.normalized_email,
        password_hash,
      },
      select: { id: true },
    })
    await transaction.profiles.create({
      data: {
        id: user.id,
        display_name: input.display_name,
      },
    })
    await transaction.userRoles.create({
      data: {
        user_id: user.id,
        role: 'admin',
      },
    })

    return { id: user.id }
  })
}

export function readHiddenInput(prompt, {
  input = process.stdin,
  output = process.stdout,
  processEvents = process,
  killProcess = (signal) => process.kill(process.pid, signal),
  exitProcess = (exitCode) => process.exit(exitCode),
} = {}) {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('Hidden password input requires an interactive terminal.'))
  }

  const wasRaw = Boolean(input.isRaw)
  return new Promise((resolveInput, rejectInput) => {
    let value = ''
    let settled = false
    const parserDataListeners = new Set()
    const originalDataListeners = new Set(input.listeners('data'))

    const finish = (error) => {
      if (settled) return
      settled = true

      let cleanupError = error
      const safely = (operation, message) => {
        try {
          operation()
        } catch {
          if (!cleanupError) cleanupError = new Error(message)
        }
      }

      safely(() => input.removeListener('keypress', onKeypress), 'Unable to remove hidden input listeners.')
      safely(() => input.removeListener('error', onInputError), 'Unable to remove hidden input listeners.')
      safely(() => input.removeListener('end', onInputEnd), 'Unable to remove hidden input listeners.')
      safely(() => input.removeListener('close', onInputClose), 'Unable to remove hidden input listeners.')
      for (const listener of parserDataListeners) {
        safely(() => input.removeListener('data', listener), 'Unable to remove hidden input listeners.')
      }
      for (const [signal, handler] of signalHandlers) {
        safely(
          () => processEvents.removeListener(signal, handler),
          'Unable to remove hidden input signal handlers.',
        )
      }

      safely(() => input.setRawMode(wasRaw), 'Unable to restore terminal input mode.')
      safely(() => output.write('\n'), 'Unable to finish hidden terminal input.')
      if (cleanupError) value = ''

      if (cleanupError) rejectInput(cleanupError)
      else resolveInput(value)
    }

    const captureParserDataListeners = () => {
      for (const listener of input.listeners('data')) {
        if (!originalDataListeners.has(listener)) parserDataListeners.add(listener)
      }
    }

    const onInputError = () => finish(new Error('Hidden password input was interrupted.'))
    const onInputEnd = () => finish(new Error('Hidden password input ended unexpectedly.'))
    const onInputClose = () => finish(new Error('Hidden password input closed unexpectedly.'))
    const terminationSignals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    const onSignal = (signal) => {
      finish(new PromptCancelledError())
      try {
        killProcess(signal)
      } catch {
        const signalNumbers = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }
        exitProcess(128 + signalNumbers[signal])
      }
    }
    const signalHandlers = new Map(
      terminationSignals.map((signal) => [signal, () => onSignal(signal)]),
    )

    const onKeypress = (sequence, key = {}) => {
      if (key.ctrl && key.name === 'c') {
        finish(new PromptCancelledError())
        return
      }
      if (key.ctrl && key.name === 'd') {
        finish(new PromptCancelledError())
        return
      }
      if (key.name === 'return' || key.name === 'enter') {
        finish()
        return
      }
      if (key.name === 'backspace') {
        value = [...value].slice(0, -1).join('')
        return
      }
      if (key.ctrl && key.name === 'u') {
        value = ''
        return
      }
      if (!key.ctrl && !key.meta && typeof sequence === 'string' && !/[\u0000-\u001f\u007f]/u.test(sequence)) {
        value += sequence
      }
    }

    try {
      input.on('keypress', onKeypress)
      input.on('error', onInputError)
      input.on('end', onInputEnd)
      input.on('close', onInputClose)
      for (const [signal, handler] of signalHandlers) {
        processEvents.on(signal, handler)
      }

      input.setRawMode(true)
      try {
        emitKeypressEvents(input)
      } finally {
        captureParserDataListeners()
      }
      input.resume()
      output.write(prompt)
    } catch {
      finish(new Error('Unable to safely read hidden terminal input.'))
    }
  })
}

async function promptForAdministrator(input, output) {
  const terminal = createInterface({ input, output })
  let display_name
  let email
  try {
    display_name = await terminal.question('Administrator display name: ')
    email = await terminal.question('Administrator email: ')
  } finally {
    terminal.close()
  }

  const password = await readHiddenInput('Password: ', { input, output })
  const confirmation = await readHiddenInput('Confirm password: ', { input, output })
  if (password !== confirmation) {
    throw new AdministratorInputError('Passwords do not match.')
  }

  return {
    display_name,
    email,
    password,
    passwordConfirmation: confirmation,
  }
}

function safeFailureMessage(error) {
  if (
    error instanceof AdministratorAlreadyExistsError
    || error instanceof AdministratorEmailExistsError
    || error instanceof AdministratorInputError
    || error instanceof AdministratorConfigurationError
    || error instanceof PromptCancelledError
  ) {
    return error.message
  }
  if (error?.code === 'P2002') {
    return 'A uniqueness conflict prevented administrator creation. No existing account was changed.'
  }
  return 'Administrator creation failed. Check database state before retrying; sensitive details were not printed.'
}

export async function runAdminCreate({
  input = process.stdin,
  output = process.stdout,
  errorOutput = process.stderr,
  prompt = promptForAdministrator,
  prismaFactory = createPrismaClient,
  passwordHasher = argon2,
  clock = () => new Date(),
  args = process.argv.slice(2),
  databaseUrl = process.env.DIRECT_DATABASE_URL,
} = {}) {
  if (args.length > 0) {
    errorOutput.write('This command does not accept command-line arguments.\n')
    return false
  }
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    errorOutput.write('Administrator creation requires an interactive terminal.\n')
    return false
  }

  let prisma
  let succeeded = false
  try {
    const credentials = await prompt(input, output)
    if (credentials.password !== credentials.passwordConfirmation) {
      throw new AdministratorInputError('Passwords do not match.')
    }
    const validated = validateAdministratorInput(credentials)
    if (!databaseUrl) {
      throw new AdministratorConfigurationError()
    }

    prisma = prismaFactory(databaseUrl)
    const administrator = await createInitialAdministrator({
      prisma,
      ...validated,
      passwordHasher,
    })

    output.write(`${JSON.stringify({
      event: 'initial_administrator_created',
      timestamp: clock().toISOString(),
      accountId: administrator.id,
    })}\n`)
    succeeded = true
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
  process.exitCode = (await runAdminCreate()) ? 0 : 1
}
