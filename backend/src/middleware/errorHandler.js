const sensitiveMetadataKeys = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'sessionsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'apikey',
  'databaseurl',
  'connectionstring',
])

function sanitizeDiagnosticText(value) {
  return String(value)
    .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s'"<>]+/gi, '[REDACTED_CONNECTION_URI]')
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|(?:api[_-]?)?database[_-]?url|connection[_-]?string)\s*[:=]\s*(["']?)[^\s,'";}]+/gi, '$1=[REDACTED]')
    .slice(0, 500)
}

function isSensitiveMetadataKey(key) {
  const normalized = String(key).toLowerCase().replace(/[_-]/g, '')
  return sensitiveMetadataKeys.has(normalized)
    || normalized.includes('password')
    || normalized.includes('secret')
    || normalized.includes('token')
}

function sanitizeMetadata(value, depth = 0, seen = new WeakSet()) {
  if (value === null) return null
  if (typeof value === 'string') return sanitizeDiagnosticText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= 4 || typeof value !== 'object') return undefined
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)

  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item) => sanitizeMetadata(item, depth + 1, seen))
  }

  const result = {}
  for (const [key, item] of Object.entries(value).slice(0, 50)) {
    result[key] = isSensitiveMetadataKey(key)
      ? '[REDACTED]'
      : sanitizeMetadata(item, depth + 1, seen)
  }
  return result
}

export default function errorHandler(error, _request, response, _next, options = {}) {
  const configurationMessage = error.code === 'CONSULTATION_BOOKING_SETTINGS_MISSING'
    ? 'Consultation booking settings are not initialized.'
    : null
  const databaseStatus = {
    P2000: 400,
    P2002: 409,
    P2003: 409,
    P2034: 409,
    P2025: 404,
  }[error.code]
  const statusCode = configurationMessage
    ? 500
    : Number.isInteger(error.status) && error.status >= 400 && error.status < 500
      ? error.status
      : databaseStatus || 500

  if (statusCode >= 500) {
    if (options.nodeEnv === 'development') {
      const logger = options.logger || console
      logger.error('Request failed.', {
        name: error.name || 'Error',
        code: typeof error.code === 'string' ? error.code : undefined,
        meta: sanitizeMetadata(error.meta),
        message: typeof error.message === 'string'
          ? sanitizeDiagnosticText(error.message)
          : undefined,
        stack: typeof error.stack === 'string'
          ? sanitizeDiagnosticText(error.stack)
          : undefined,
      })
    } else {
      console.error('Request failed.', { name: error.name || 'Error' })
    }
  }

  const message = configurationMessage || (statusCode >= 500
      ? 'Internal server error'
      : databaseStatus
        ? databaseStatus === 404
          ? 'Resource not found.'
          : databaseStatus === 409
            ? 'Resource conflict.'
            : 'Invalid request.'
        : error.message || 'Request failed.')

  const body = { error: message }
  if (statusCode === 400 && Array.isArray(error.details)) body.details = error.details
  response.status(statusCode).json(body)
}
