import { Router } from 'express'

const safeDatabaseDetailKeys = [
  'code', 'severity', 'message', 'database_error', 'databaseError', 'detail', 'hint',
  'schema', 'table', 'column', 'constraint', 'routine', 'modelName',
]

function sanitizeDiagnosticText(value) {
  return value
    .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s'"<>]+/gi, '[REDACTED_CONNECTION_URI]')
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|(?:api[_-]?)?database[_-]?url|connection[_-]?string)\s*[:=]\s*(['"]?)[^\s,'";}]+/gi, '$1=[REDACTED]')
    .slice(0, 500)
}

function pickSafeDatabaseDetails(source) {
  if (!source || typeof source !== 'object') return undefined
  const details = {}
  for (const key of safeDatabaseDetailKeys) {
    const value = source[key]
    if (typeof value === 'string') details[key] = sanitizeDiagnosticText(value)
    else if (typeof value === 'number' || typeof value === 'boolean') details[key] = value
  }
  return Object.keys(details).length ? details : undefined
}

function safeDatabaseError(error, depth = 0) {
  if (!error || typeof error !== 'object') return { message: sanitizeDiagnosticText(String(error)) }
  const details = { name: typeof error.name === 'string' ? error.name : 'Error' }
  if (typeof error.code === 'string') details.code = sanitizeDiagnosticText(error.code)
  if (typeof error.clientVersion === 'string') details.clientVersion = sanitizeDiagnosticText(error.clientVersion)
  if (typeof error.message === 'string') details.message = sanitizeDiagnosticText(error.message)
  const metadata = pickSafeDatabaseDetails(error.meta)
  if (metadata) details.meta = metadata
  const databaseDetails = pickSafeDatabaseDetails(error)
  if (databaseDetails) details.database = databaseDetails
  if (depth < 2 && error.cause && error.cause !== error) {
    details.cause = safeDatabaseError(error.cause, depth + 1)
  }
  return details
}

export default function createHealthRouter(prisma) {
  const router = Router()

  router.get('/', (_request, response) => {
    response.json({ status: 'ok', message: 'API is running' })
  })

  router.get('/ready', async (_request, response) => {
    if (!prisma) {
      response.status(503).json({ status: 'unavailable' })
      return
    }

    try {
      await prisma.$queryRaw`SELECT 1`
      response.json({ status: 'ready' })
    } catch (error) {
      console.error('Database readiness check failed.', safeDatabaseError(error))
      response.status(503).json({ status: 'unavailable' })
    }
  })

  return router
}
