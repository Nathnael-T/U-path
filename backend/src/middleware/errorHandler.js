export default function errorHandler(error, _request, response, _next) {
  const databaseStatus = {
    P2000: 400,
    P2002: 409,
    P2003: 409,
    P2034: 409,
    P2025: 404,
  }[error.code]
  const statusCode = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
    ? error.status
    : databaseStatus || 500

  if (statusCode >= 500) {
    console.error('Request failed.', { name: error.name || 'Error' })
  }

  const body = {
    error: statusCode >= 500
      ? 'Internal server error'
      : databaseStatus
        ? databaseStatus === 404
          ? 'Resource not found.'
          : databaseStatus === 409
            ? 'Resource conflict.'
            : 'Invalid request.'
        : error.message || 'Request failed.',
  }

  if (statusCode === 400 && Array.isArray(error.details)) body.details = error.details
  response.status(statusCode).json(body)
}
