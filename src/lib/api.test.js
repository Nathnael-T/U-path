import test from 'node:test'
import assert from 'node:assert/strict'
import { createHttpApiError, createNetworkApiError, parseApiResponse } from './api.js'

test('maps authentication failures without exposing account or backend details', () => {
  assert.equal(createHttpApiError(401, '/api/auth/login', 'POST', {
    error: 'Internal database detail',
  }).message, 'The email or password is incorrect.')
  assert.equal(createHttpApiError(409, '/api/auth/register', 'POST', {
    error: 'An account with that email already exists.',
  }).message, "We couldn't create this account with the information provided. Review your details and try again.")
})

test('maps session expiry, authorization, conflicts, and server errors to safe messages', () => {
  assert.equal(createHttpApiError(401, '/api/profiles/me', 'GET').message, 'Your session has expired. Please sign in again.')
  assert.equal(createHttpApiError(403, '/api/admin', 'POST').message, "You don't have permission to perform this action.")
  assert.equal(createHttpApiError(409, '/api/consultations/bookings', 'POST').message, 'This time slot is no longer available. Please select another time.')
  assert.equal(createHttpApiError(500, '/api/admin', 'POST', { error: 'SQL and stack trace' }).message, 'Something went wrong on our end. Please try again later.')
})

test('supports multiple safe field errors and suppresses raw validator text', () => {
  const error = createHttpApiError(400, '/api/auth/register', 'POST', {
    error: 'Invalid request.',
    details: [
      { path: 'email', message: 'Invalid email address.' },
      { path: 'password', message: 'Password must be at least 12 characters.' },
      { path: 'displayName', message: 'Internal validator diagnostic with secret data.' },
    ],
  })

  assert.deepEqual(error.fieldErrors, [
    { path: 'email', message: 'Enter a valid email address.' },
    { path: 'password', message: 'Your password must contain at least 12 characters.' },
    { path: 'displayName', message: 'Please check this value and try again.' },
  ])
  assert.equal(error.message, 'Please check the highlighted information and try again. email: Enter a valid email address. password: Your password must contain at least 12 characters. displayName: Please check this value and try again.')
  assert.equal(error.message.includes('secret'), false)
})

test('network and malformed response errors have safe fallback messages', async () => {
  const networkError = createNetworkApiError(new TypeError('socket credentials and URL'), '/api/auth/login', 'POST')
  assert.equal(networkError.kind, 'network')
  assert.equal(networkError.message, 'Unable to connect. Check your internet connection and try again.')
  assert.equal(networkError.message.includes('credentials'), false)
  assert.equal(createNetworkApiError({ name: 'AbortError' }).kind, 'cancelled')

  await assert.rejects(
    parseApiResponse(new Response('', { status: 200, headers: { 'content-type': 'application/json' } })),
    (error) => error.kind === 'invalid-response' && !error.message.includes('credentials'),
  )
  await assert.rejects(
    parseApiResponse(new Response('<html>stack trace</html>', { status: 200, headers: { 'content-type': 'text/html' } })),
    (error) => error.kind === 'invalid-response' && !error.message.includes('stack trace'),
  )
  assert.equal(await parseApiResponse(new Response(null, { status: 204 })), null)
})
