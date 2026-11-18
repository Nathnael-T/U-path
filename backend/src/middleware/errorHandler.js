export default function errorHandler(error, _request, response, _next) {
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
    console.error('Request failed.', { name: error.name || 'Error' })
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
