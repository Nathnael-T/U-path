import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import {
  AdministratorAlreadyExistsError,
  AdministratorEmailExistsError,
  createInitialAdministrator,
  readHiddenInput,
  runAdminCreate,
  validateAdministratorInput,
} from '../prisma/admin-create.js'
import { ARGON2_OPTIONS } from '../src/modules/auth/auth.constants.js'

const validInput = {
  display_name: '  Bootstrap Admin  ',
  email: ' Admin@Example.com ',
  password: 'aValidPassword123!',
}
const validPromptInput = {
  ...validInput,
  passwordConfirmation: validInput.password,
}

function createTransaction({
  existingAdministrator = null,
  existingUser = null,
  createFailure,
  events = [],
} = {}) {
  const transaction = {
    $queryRaw: async (strings, ...values) => {
      events.push({ type: 'lock', query: strings.join('?'), values })
      return []
    },
    userRoles: {
      findFirst: async (args) => {
        events.push({ type: 'find-admin', args })
        return existingAdministrator
      },
      create: async (args) => {
        events.push({ type: 'create-role', args })
        if (createFailure) throw createFailure
        return args.data
      },
    },
    appUsers: {
      findUnique: async (args) => {
        events.push({ type: 'find-email', args })
        return existingUser
      },
      create: async (args) => {
        events.push({ type: 'create-user', args })
        return { id: 'admin-user-id' }
      },
    },
    profiles: {
      create: async (args) => {
        events.push({ type: 'create-profile', args })
        return args.data
      },
    },
  }

  return {
    transaction,
    prisma: {
      $transaction: async (callback) => {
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
      $disconnect: async () => events.push({ type: 'disconnect' }),
    },
    events,
  }
}

function createTerminal({ tty = true, raw = false } = {}) {
  const input = new PassThrough()
  input.isTTY = tty
  input.isRaw = raw
  const rawModeChanges = []
  input.setRawMode = (raw) => {
    input.isRaw = raw
    rawModeChanges.push(raw)
  }
  let outputText = ''
  let errorText = ''
  const output = {
    isTTY: tty,
    write: (text) => {
      outputText += text
    },
  }
  const errorOutput = {
    write: (text) => {
      errorText += text
    },
  }
  return {
    input,
    rawModeChanges,
    output,
    errorOutput,
    get outputText() {
      return outputText
    },
    get errorText() {
      return errorText
    },
  }
}

test('validates display name and normalizes email like registration', () => {
  assert.deepEqual(validateAdministratorInput(validInput), {
    display_name: 'Bootstrap Admin',
    email: 'Admin@Example.com',
    normalized_email: 'admin@example.com',
    password: validInput.password,
  })

  assert.throws(
    () => validateAdministratorInput({ ...validInput, email: 'not-an-email' }),
    /email/i,
  )
  assert.throws(
    () => validateAdministratorInput({ ...validInput, display_name: '   ' }),
    /display name/i,
  )
  assert.throws(
    () => validateAdministratorInput({
      ...validInput,
      display_name: 'x'.repeat(121),
    }),
    /120/,
  )
  assert.throws(
    () => validateAdministratorInput({ ...validInput, password: 'short' }),
    /12 characters/,
  )
})

test('reads password without echo and restores the original terminal mode', async () => {
  for (const originalRawMode of [false, true]) {
    const terminal = createTerminal({ raw: originalRawMode })
    const unrelatedDataListener = () => {}
    terminal.input.on('data', unrelatedDataListener)
    const pending = readHiddenInput('Password: ', terminal)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(terminal.input.isRaw, true)
    terminal.input.write('hiddenPass123!\r')

    assert.equal(await pending, 'hiddenPass123!')
    assert.equal(terminal.input.isRaw, originalRawMode)
    assert.deepEqual(terminal.rawModeChanges, [true, originalRawMode])
    assert.equal(terminal.outputText.includes('hiddenPass123!'), false)
    assert.deepEqual(terminal.input.listeners('data'), [unrelatedDataListener])
  }
})

test('input errors reject and restore the original terminal mode', async () => {
  const terminal = createTerminal()
  const pending = readHiddenInput('Password: ', terminal)
  await new Promise((resolve) => setImmediate(resolve))
  terminal.input.emit('keypress', 'partial-secret', {})
  terminal.input.emit('error', new Error('private stream detail'))

  await assert.rejects(pending, /input was interrupted/i)
  assert.equal(terminal.input.isRaw, false)
  assert.deepEqual(terminal.rawModeChanges, [true, false])
  assert.equal(terminal.outputText.includes('partial-secret'), false)
  assert.equal(terminal.outputText.includes('private stream detail'), false)
  assert.equal(terminal.input.listenerCount('keypress'), 0)
  assert.equal(terminal.input.listenerCount('error'), 0)
  assert.equal(terminal.input.listenerCount('end'), 0)
  assert.equal(terminal.input.listenerCount('close'), 0)
  assert.equal(terminal.input.listenerCount('data'), 0)
})

test('unexpected end and close both trigger idempotent cleanup', async () => {
  for (const event of ['end', 'close']) {
    const terminal = createTerminal()
    const pending = readHiddenInput('Password: ', terminal)
    await new Promise((resolve) => setImmediate(resolve))
    terminal.input.emit('keypress', 'partial-secret', {})
    const endHandler = terminal.input.listeners('end')[0]
    terminal.input.emit(event)
    await assert.rejects(pending, /unexpectedly/i)

    if (event === 'end') {
      assert.doesNotThrow(() => endHandler())
    }
    terminal.input.emit('close')
    assert.equal(terminal.input.isRaw, false)
    assert.deepEqual(terminal.rawModeChanges, [true, false])
    assert.equal(terminal.outputText.includes('partial-secret'), false)
    assert.equal(terminal.input.listenerCount('keypress'), 0)
    assert.equal(terminal.input.listenerCount('error'), 0)
    assert.equal(terminal.input.listenerCount('end'), 0)
    assert.equal(terminal.input.listenerCount('close'), 0)
    assert.equal(terminal.input.listenerCount('data'), 0)
  }
})

test('termination signals restore raw mode, remove handlers, and reject', async () => {
  const terminal = createTerminal()
  const processEvents = new EventEmitter()
  const unrelatedSignalListener = () => {}
  processEvents.on('SIGTERM', unrelatedSignalListener)
  const terminatedSignals = []
  const pending = readHiddenInput('Password: ', {
    ...terminal,
    processEvents,
    killProcess: (signal) => {
      assert.equal(terminal.input.isRaw, false)
      assert.equal(processEvents.listenerCount(signal), signal === 'SIGTERM' ? 1 : 0)
      assert.equal(processEvents.listeners('SIGTERM').includes(unrelatedSignalListener), true)
      terminatedSignals.push(signal)
    },
    exitProcess: () => assert.fail('Fallback should not run when signal delivery succeeds.'),
  })
  await new Promise((resolve) => setImmediate(resolve))
  terminal.input.emit('keypress', 'partial-secret', {})
  processEvents.emit('SIGTERM')

  await assert.rejects(pending, /cancelled/i)
  assert.deepEqual(terminatedSignals, ['SIGTERM'])
  assert.equal(terminal.input.isRaw, false)
  assert.deepEqual(terminal.rawModeChanges, [true, false])
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    assert.equal(
      processEvents.listeners(signal).filter((listener) => listener !== unrelatedSignalListener).length,
      0,
    )
  }
  assert.equal(processEvents.listenerCount('SIGTERM'), 1)
  assert.equal(terminal.outputText.includes('partial-secret'), false)
  assert.equal(terminal.input.listenerCount('keypress'), 0)
  assert.equal(terminal.input.listenerCount('error'), 0)
  assert.equal(terminal.input.listenerCount('end'), 0)
  assert.equal(terminal.input.listenerCount('close'), 0)
  assert.equal(terminal.input.listenerCount('data'), 0)
})

test('signal delivery failures invoke conventional signal exit fallback', async () => {
  for (const [signal, expectedExitCode] of [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ]) {
    const terminal = createTerminal()
    const processEvents = new EventEmitter()
    const unrelatedListener = () => {}
    processEvents.on(signal, unrelatedListener)
    const exitCodes = []
    const pending = readHiddenInput('Password: ', {
      ...terminal,
      processEvents,
      killProcess: (receivedSignal) => {
        assert.equal(receivedSignal, signal)
        assert.equal(terminal.input.isRaw, false)
        assert.deepEqual(processEvents.listeners(signal), [unrelatedListener])
        throw new Error('private process error')
      },
      exitProcess: (exitCode) => exitCodes.push(exitCode),
    })
    await new Promise((resolve) => setImmediate(resolve))
    terminal.input.emit('keypress', 'partial-secret', {})
    processEvents.emit(signal)

    await assert.rejects(pending, /cancelled/i)
    assert.deepEqual(exitCodes, [expectedExitCode])
    assert.equal(terminal.outputText.includes('partial-secret'), false)
    assert.equal(processEvents.listeners(signal).includes(unrelatedListener), true)
    assert.equal(terminal.input.listenerCount('keypress'), 0)
  }
})

test('setup failures restore mode and remove partial input and signal listeners', async () => {
  for (const failAt of ['raw-mode', 'signal-registration']) {
    const terminal = createTerminal()
    const processEvents = new EventEmitter()
    const unrelatedListener = () => {}
    processEvents.on('SIGTERM', unrelatedListener)

    if (failAt === 'raw-mode') {
      let firstCall = true
      terminal.input.setRawMode = (raw) => {
        terminal.input.isRaw = raw
        terminal.rawModeChanges.push(raw)
        if (firstCall) {
          firstCall = false
          throw new Error('private terminal setup error')
        }
      }
    } else {
      const originalOn = processEvents.on.bind(processEvents)
      processEvents.on = (event, listener) => {
        if (event === 'SIGHUP') throw new Error('private signal setup error')
        return originalOn(event, listener)
      }
    }

    await assert.rejects(
      readHiddenInput('Password: ', {
        ...terminal,
        processEvents,
        killProcess: () => assert.fail('No signal should be delivered during setup.'),
        exitProcess: () => assert.fail('No fallback should run during setup.'),
      }),
      /safely read hidden terminal input/i,
    )

    assert.equal(terminal.input.isRaw, false)
    assert.equal(terminal.input.listenerCount('keypress'), 0)
    assert.equal(terminal.input.listenerCount('error'), 0)
    assert.equal(terminal.input.listenerCount('end'), 0)
    assert.equal(terminal.input.listenerCount('close'), 0)
    assert.equal(terminal.input.listenerCount('data'), 0)
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const remainingPromptHandlers = processEvents.listeners(signal)
        .filter((listener) => !(signal === 'SIGTERM' && listener === unrelatedListener))
      assert.equal(remainingPromptHandlers.length, 0)
    }
    assert.equal(processEvents.listeners('SIGTERM').includes(unrelatedListener), true)
  }
})

test('refuses non-interactive execution and command-line arguments', async () => {
  const nonTty = createTerminal({ tty: false })
  let promptCalled = false
  assert.equal(await runAdminCreate({
    ...nonTty,
    prompt: async () => {
      promptCalled = true
    },
    args: [],
  }), false)
  assert.equal(promptCalled, false)
  assert.match(nonTty.errorText, /interactive terminal/i)

  const terminal = createTerminal()
  assert.equal(await runAdminCreate({
    ...terminal,
    prompt: async () => {
      promptCalled = true
    },
    args: ['password-from-argv'],
  }), false)
  assert.equal(promptCalled, false)
  assert.match(terminal.errorText, /does not accept command-line arguments/i)
})

test('rejects password confirmation mismatch before creating a client', async () => {
  const terminal = createTerminal()
  let clientCreated = false
  const success = await runAdminCreate({
    ...terminal,
    prompt: async () => ({
      ...validInput,
      password: 'firstPassword1!',
      passwordConfirmation: 'differentPassword2!',
    }),
    prismaFactory: () => {
      clientCreated = true
    },
    databaseUrl: 'not-used',
  })

  assert.equal(success, false)
  assert.equal(clientCreated, false)
  assert.match(terminal.errorText, /passwords do not match/i)
  assert.equal(terminal.errorText.includes('firstPassword1!'), false)
})

test('hashes with shared Argon2id options before transaction and creates only user, profile, and admin role', async () => {
  const events = []
  const { prisma } = createTransaction({ events })
  const passwordHasher = {
    hash: async (password, options) => {
      events.push({ type: 'hash', password, options })
      return 'sensitive-password-hash'
    },
  }

  const administrator = await createInitialAdministrator({
    prisma,
    ...validInput,
    passwordHasher,
  })

  assert.deepEqual(administrator, { id: 'admin-user-id' })
  assert.deepEqual(events[0], {
    type: 'hash',
    password: validInput.password,
    options: ARGON2_OPTIONS,
  })
  assert.equal(events[1].type, 'transaction-start')
  assert.equal(events[2].type, 'lock')
  assert.equal(events[2].values[0], 720_250_953_401)
  assert.match(events[2].query, /pg_advisory_xact_lock/)
  assert.deepEqual(events.find(({ type }) => type === 'create-user').args.data, {
    email: 'Admin@Example.com',
    normalized_email: 'admin@example.com',
    password_hash: 'sensitive-password-hash',
  })
  assert.deepEqual(events.find(({ type }) => type === 'create-profile').args.data, {
    id: 'admin-user-id',
    display_name: 'Bootstrap Admin',
  })
  assert.deepEqual(events.find(({ type }) => type === 'create-role').args.data, {
    user_id: 'admin-user-id',
    role: 'admin',
  })
  assert.equal(events.some(({ type }) => type.includes('session')), false)
  assert.equal(events.at(-1).type, 'transaction-commit')
})

test('rejects existing administrator before checking email or creating records', async () => {
  const events = []
  const { prisma } = createTransaction({
    existingAdministrator: { user_id: 'old-admin' },
    events,
  })

  await assert.rejects(
    createInitialAdministrator({
      prisma,
      ...validInput,
      passwordHasher: { hash: async () => 'hash' },
    }),
    AdministratorAlreadyExistsError,
  )
  assert.equal(events.some(({ type }) => type === 'find-email'), false)
  assert.equal(events.some(({ type }) => type.startsWith('create-')), false)
  assert.equal(events.at(-1).type, 'transaction-rollback')
})

test('rejects existing email without promoting or changing that account', async () => {
  const events = []
  const { prisma } = createTransaction({
    existingUser: { id: 'existing-user' },
    events,
  })

  await assert.rejects(
    createInitialAdministrator({
      prisma,
      ...validInput,
      passwordHasher: { hash: async () => 'hash' },
    }),
    AdministratorEmailExistsError,
  )
  assert.equal(events.some(({ type }) => type.startsWith('create-')), false)
  assert.equal(events.at(-1).type, 'transaction-rollback')
})

test('transaction failure rolls back, reports no sensitive details, and disconnects', async () => {
  const events = []
  const secretError = new Error('database connection credential private-error')
  const { prisma } = createTransaction({ createFailure: secretError, events })
  const terminal = createTerminal()

  const success = await runAdminCreate({
    ...terminal,
    prompt: async () => validPromptInput,
    prismaFactory: () => prisma,
    passwordHasher: { hash: async () => 'private-hash' },
    databaseUrl: 'private-database-url',
  })

  assert.equal(success, false)
  assert.equal(events.at(-1).type, 'disconnect')
  assert.equal(events.some(({ type }) => type === 'transaction-rollback'), true)
  assert.equal(terminal.errorText.includes('credential'), false)
  assert.equal(terminal.errorText.includes('private-error'), false)
  assert.equal(terminal.outputText.includes('private-hash'), false)
})

test('successful CLI writes a non-secret operational event and disconnects', async () => {
  const events = []
  const { prisma } = createTransaction({ events })
  const terminal = createTerminal()
  const success = await runAdminCreate({
    ...terminal,
    prompt: async () => validPromptInput,
    prismaFactory: (databaseUrl) => {
      assert.equal(databaseUrl, 'not-a-real-connection-string')
      return prisma
    },
    passwordHasher: { hash: async () => 'private-hash' },
    databaseUrl: 'not-a-real-connection-string',
    clock: () => new Date('2026-01-02T03:04:05.000Z'),
  })

  assert.equal(success, true)
  const operationalRecord = JSON.parse(terminal.outputText)
  assert.deepEqual(operationalRecord, {
    event: 'initial_administrator_created',
    timestamp: '2026-01-02T03:04:05.000Z',
    accountId: 'admin-user-id',
  })
  assert.equal(terminal.outputText.includes(validInput.password), false)
  assert.equal(terminal.outputText.includes('private-hash'), false)
  assert.equal(events.at(-1).type, 'disconnect')
  assert.equal(terminal.errorText, '')
})

test('reports disconnect failure without exposing the underlying error', async () => {
  const { prisma } = createTransaction()
  prisma.$disconnect = async () => {
    throw new Error('database secret')
  }
  const terminal = createTerminal()

  assert.equal(await runAdminCreate({
    ...terminal,
    prompt: async () => validPromptInput,
    prismaFactory: () => prisma,
    passwordHasher: { hash: async () => 'hash' },
    databaseUrl: 'not-a-real-connection-string',
  }), false)
  assert.match(terminal.errorText, /disconnect failed/i)
  assert.equal(terminal.errorText.includes('database secret'), false)
})
