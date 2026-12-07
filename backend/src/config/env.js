import { z } from 'zod'

function isPostgreSqlUrl(value) {
  return URL.canParse(value)
    && ['postgres:', 'postgresql:'].includes(new URL(value).protocol)
}

function isOrigin(value) {
  return URL.canParse(value) && new URL(value).origin === value
}

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().url().refine(isPostgreSqlUrl, 'DATABASE_URL must use PostgreSQL'),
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

export function parseEnvironment(environment) {
  const result = environmentSchema.safeParse(environment)

  if (!result.success) {
    throw new Error('Invalid environment configuration. Check the required backend environment variables.')
  }

  const values = result.data

  if (values.SESSION_SAME_SITE === 'none' && values.NODE_ENV !== 'production') {
    throw new Error('SESSION_SAME_SITE=none requires NODE_ENV=production and secure cookies.')
  }

  const smtpResult = smtpEnvironmentSchema.safeParse(environment)
  const smtpValues = smtpResult.success ? smtpResult.data : null
  const smtpAuthIsComplete = smtpValues
    && Boolean(smtpValues.SMTP_USER) === Boolean(smtpValues.SMTP_PASSWORD)
  const smtp = smtpValues?.SMTP_HOST
    && smtpValues.SMTP_FROM
    && smtpAuthIsComplete
    ? {
        host: smtpValues.SMTP_HOST,
        port: smtpValues.SMTP_PORT,
        secure: smtpValues.SMTP_SECURE === 'true',
        user: smtpValues.SMTP_USER,
        password: smtpValues.SMTP_PASSWORD,
        from: smtpValues.SMTP_FROM,
      }
    : null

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
    smtp,
  }
}

export function loadEnvironment(environment = process.env) {
  return parseEnvironment(environment)
}
