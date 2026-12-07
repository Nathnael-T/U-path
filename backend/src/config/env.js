import { z } from 'zod'

function isPostgreSqlUrl(value) {
  return URL.canParse(value)
    && ['postgres:', 'postgresql:'].includes(new URL(value).protocol)
}

function isOrigin(value) {
  return URL.canParse(value) && new URL(value).origin === value
}

const databaseEnvironmentSchema = z.object({
  DATABASE_URL: z.string().url().refine(isPostgreSqlUrl, 'DATABASE_URL must use PostgreSQL'),
})

const apiEnvironmentSchema = databaseEnvironmentSchema.extend({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  FRONTEND_ORIGIN: z.string().url().refine(isOrigin, 'FRONTEND_ORIGIN must be an origin without a path'),
  SESSION_SECRET: z.string().min(32),
  SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).default('upath_session'),
  SESSION_MAX_AGE_SECONDS: z.coerce.number().int().min(300).max(2_592_000).default(604_800),
  SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(60).max(604_800).default(1_800),
  SESSION_TOUCH_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(3_600).default(300),
  SESSION_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('lax'),
})

const smtpEnvironmentSchema = z.object({
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().trim().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.string().email().optional(),
})

function parseSmtpConfiguration(environment) {
  const result = smtpEnvironmentSchema.safeParse(environment)
  const values = result.success ? result.data : null
  const authIsComplete = values
    && Boolean(values.SMTP_USER) === Boolean(values.SMTP_PASSWORD)
  return values?.SMTP_HOST
    && values.SMTP_FROM
    && authIsComplete
    ? {
        host: values.SMTP_HOST,
        port: values.SMTP_PORT,
        secure: values.SMTP_SECURE === 'true',
        user: values.SMTP_USER,
        password: values.SMTP_PASSWORD,
        from: values.SMTP_FROM,
      }
    : null
}

export function parseEnvironment(environment) {
  const result = apiEnvironmentSchema.safeParse(environment)

  if (!result.success) {
    throw new Error('Invalid environment configuration. Check the required backend environment variables.')
  }

  const values = result.data

  if (values.SESSION_SAME_SITE === 'none' && values.NODE_ENV !== 'production') {
    throw new Error('SESSION_SAME_SITE=none requires NODE_ENV=production and secure cookies.')
  }

  return {
    nodeEnv: values.NODE_ENV,
    port: values.PORT,
    databaseUrl: values.DATABASE_URL,
    frontendOrigin: values.FRONTEND_ORIGIN,
    sessionSecret: values.SESSION_SECRET,
    sessionCookieName: values.SESSION_COOKIE_NAME,
    sessionMaxAgeSeconds: values.SESSION_MAX_AGE_SECONDS,
    sessionIdleTimeoutSeconds: values.SESSION_IDLE_TIMEOUT_SECONDS,
    sessionTouchIntervalSeconds: values.SESSION_TOUCH_INTERVAL_SECONDS,
    sessionSameSite: values.SESSION_SAME_SITE,
    secureCookies: values.NODE_ENV === 'production' || values.SESSION_SAME_SITE === 'none',
    sessionCookiePath: '/api',
    smtp: parseSmtpConfiguration(environment),
  }
}

export function loadEnvironment(environment = process.env) {
  return parseEnvironment(environment)
}

export function parseWorkerEnvironment(environment) {
  const result = databaseEnvironmentSchema.safeParse(environment)

  if (!result.success) {
    throw new Error('Invalid worker environment configuration. Check DATABASE_URL.')
  }

  return {
    databaseUrl: result.data.DATABASE_URL,
    smtp: parseSmtpConfiguration(environment),
  }
}

export function loadWorkerEnvironment(environment = process.env) {
  return parseWorkerEnvironment(environment)
}
