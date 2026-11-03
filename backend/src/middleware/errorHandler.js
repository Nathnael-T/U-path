export default function errorHandler(error, _request, response, _next) {
  console.error(error)

  const statusCode = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
    ? error.status
    : 500

  response.status(statusCode).json({
    error: process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : error.message || 'Internal server error',
  })
}
