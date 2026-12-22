import assert from 'node:assert/strict'
import test from 'node:test'
import { parseEnvironment, parseWorkerEnvironment } from '../src/config/env.js'

const requiredEnvironment = {
  API_DATABASE_URL: 'postgresql://api:test@127.0.0.1:5432/test',
  WORKER_DATABASE_URL: 'postgresql://worker:test@127.0.0.1:5432/test',
  FRONTEND_ORIGIN: 'https://frontend.example.test',
  SESSION_SECRET: 'test-secret-with-more-than-thirty-two-characters',
}

test('environment parsing applies safe session defaults without exposing values', () => {
  const config = parseEnvironment(requiredEnvironment)

  assert.equal(config.port, 3001)
  assert.equal(config.sessionCookieName, 'upath_session')
  assert.equal(config.sessionCookiePath, '/api')
  assert.equal(config.sessionMaxAgeSeconds, 604_800)
  assert.equal(config.sessionIdleTimeoutSeconds, 1_800)
  assert.equal(config.secureCookies, false)
  assert.equal(Object.hasOwn(config, 'sessionSecret'), true)
})

test('database CA certificate path is parsed for API and worker runtime', () => {
  const caCertificatePath = 'C:\\certificates\\supabase-root-ca.crt'
  assert.equal(
    parseEnvironment({ ...requiredEnvironment, DATABASE_CA_CERT_PATH: caCertificatePath })
      .databaseCaCertificatePath,
    caCertificatePath,
  )
  assert.equal(
    parseWorkerEnvironment({ ...requiredEnvironment, DATABASE_CA_CERT_PATH: caCertificatePath })
      .databaseCaCertificatePath,
    caCertificatePath,
  )
})

test('database CA base64 PEM is parsed for API and worker runtime', () => {
  const caCertificateBase64 = 'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t'
  assert.equal(
    parseEnvironment({
      ...requiredEnvironment,
      DATABASE_CA_CERT_PEM_BASE64: caCertificateBase64,
    }).databaseCaCertificateBase64,
    caCertificateBase64,
  )
  assert.equal(
    parseWorkerEnvironment({
      ...requiredEnvironment,
      DATABASE_CA_CERT_PEM_BASE64: caCertificateBase64,
    }).databaseCaCertificateBase64,
    caCertificateBase64,
  )
})

test('production cookies are secure, including SameSite=None', () => {
  const config = parseEnvironment({
    ...requiredEnvironment,
    NODE_ENV: 'production',
    SESSION_SAME_SITE: 'none',
  })

  assert.equal(config.secureCookies, true)
})

test('invalid configuration fails with a generic message', () => {
  assert.throws(
    () => parseEnvironment({
      ...requiredEnvironment,
      API_DATABASE_URL: 'not-a-database-url',
    }),
    {
      message: 'Invalid environment configuration. Check API_DATABASE_URL and the required backend environment variables.',
    },
  )

  assert.throws(
    () => parseEnvironment({
      ...requiredEnvironment,
      SESSION_SECRET: 'short',
    }),
    {
      message: 'Invalid environment configuration. Check API_DATABASE_URL and the required backend environment variables.',
    },
  )
})

test('API and worker database identities cannot silently share a credential', () => {
  assert.throws(
    () => parseEnvironment({
      FRONTEND_ORIGIN: requiredEnvironment.FRONTEND_ORIGIN,
      SESSION_SECRET: requiredEnvironment.SESSION_SECRET,
    }),
    /API_DATABASE_URL/,
  )
  assert.throws(
    () => parseWorkerEnvironment({}),
    /WORKER_DATABASE_URL/,
  )
  assert.equal(
    parseEnvironment(requiredEnvironment).databaseUrl,
    requiredEnvironment.API_DATABASE_URL,
  )
  assert.equal(
    parseWorkerEnvironment(requiredEnvironment).databaseUrl,
    requiredEnvironment.WORKER_DATABASE_URL,
  )
})

test('SameSite=None is rejected outside production', () => {
  assert.throws(
    () => parseEnvironment({
      ...requiredEnvironment,
      SESSION_SAME_SITE: 'none',
    }),
    { message: 'SESSION_SAME_SITE=none requires NODE_ENV=production and secure cookies.' },
  )
})

test('SMTP remains optional and incomplete SMTP settings are not treated as configured', () => {
  assert.equal(parseEnvironment(requiredEnvironment).smtp, null)
  assert.equal(parseEnvironment({
    ...requiredEnvironment,
    SMTP_HOST: 'smtp.example.test',
    SMTP_FROM: 'reminders@example.test',
    SMTP_USER: 'reminder-user',
  }).smtp, null)
})

test('complete SMTP settings are parsed for the reminder worker', () => {
  const config = parseEnvironment({
    ...requiredEnvironment,
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'reminder-user',
    SMTP_PASSWORD: 'test-password',
    SMTP_FROM: 'reminders@example.test',
  })

  assert.deepEqual(config.smtp, {
    host: 'smtp.example.test',
    port: 465,
    secure: true,
    user: 'reminder-user',
    password: 'test-password',
    from: 'reminders@example.test',
  })
})
