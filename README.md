# U-Path

U-Path is a React frontend backed by a standalone Express 5 API and PostgreSQL.
The backend uses Prisma and application-owned authentication. PostgreSQL may be
hosted by the dedicated UPath testing/demo Supabase project; the application
does not use Supabase Auth, the Data API, or a Supabase client SDK.

## Local development

Requirements:

- Node.js 24
- npm
- A PostgreSQL database initialized with the checked-in Prisma migrations

Frontend:

```sh
cp .env.example .env
npm install
npm run dev
```

Set `VITE_API_BASE_URL` to the API origin without a path suffix. The frontend
adds `/api/...` to requests and sends the HTTP-only session cookie with
credentialed requests.

API:

```sh
cd backend
cp .env.example .env
npm install
npm start
```

The API listens on `PORT` and requires `API_DATABASE_URL`,
`FRONTEND_ORIGIN`, and `SESSION_SECRET`. It also accepts the session settings
documented in [backend/.env.example](backend/.env.example).

Worker:

```sh
cd backend
npm run worker:consultation-reminders
```

The worker requires `WORKER_DATABASE_URL`. SMTP settings are optional; if SMTP
is omitted, the worker still processes offer expiry and records email delivery
failures.

## Database connections

Use separate PostgreSQL credentials and connection endpoints:

- `API_DATABASE_URL`: pooled runtime connection for the Express API.
- `WORKER_DATABASE_URL`: pooled runtime connection for the reminder worker.
- `DIRECT_DATABASE_URL`: direct connection for Prisma migration tooling.

Do not use the direct migration credential for API or worker runtime. Do not
configure `DATABASE_URL` as a runtime fallback.

For UPath testing/demo hosting, these variables may point to a **new, separate
Supabase PostgreSQL project**. In that project's Connect panel, use the
Supavisor session-pooler connection for the API and worker when pooled IPv4
access is needed; use distinct PostgreSQL LOGIN roles and each role's
project-specific pooler username for those services. Use
the direct connection for migrations from an IPv6-capable environment or a
project with Supabase's IPv4 add-on. Keep TLS certificate and hostname
verification enabled (`sslmode=verify-full`, with the provider CA configured
if needed). Never use `rejectUnauthorized: false`.

Do not use the project's default `postgres` login for API, worker, and
migrations alike. The checked-in role-provisioning script does not set
passwords or grant all application table privileges to API/worker roles; a
database administrator must configure distinct credentials and narrowly scoped
grants. Keep migration DDL rights away from runtime roles. The historical
import role script also requires an administrator able to create roles and
change object ownership; verify that this is supported by the new managed
project before relying on it.

The migration history is PostgreSQL-native and requires PostgreSQL 14 or newer.
The authorization migration additionally requires specific `pgcrypto`
functions in `public`; Supabase extension tooling may place extensions in the
`extensions` schema, so verify the required function schema before any
migration. Never use the existing hosted Supabase project for this target.

Apply the complete checked-in migration history in timestamp order with:

```sh
cd backend
npx prisma migrate deploy
```

Migration execution does not run the seed. Seed a fresh target explicitly:

```sh
cd backend
npx prisma db seed
```

Create the initial administrator separately with:

```sh
cd backend
npm run admin:create
```

These operations are operator-controlled and must be run only against the
intended target database. The repository does not contain a verified production
database initialization, data migration, or deployment.

## Vercel frontend settings

Create a Vercel project from this repository with:

- Framework preset: Vite
- Root Directory: repository root
- Install Command: `npm install`
- Build Command: `npm run build`
- Output Directory: `dist`
- Environment variable: `VITE_API_BASE_URL`

`VITE_API_BASE_URL` must be the exact Render API origin without a path suffix.
The repository does not currently include a `vercel.json`; no SPA rewrite is
required by the current hash/query-based routing, but a deployment
configuration should be added if routing changes.

## Render API settings

Create a Render Web Service with:

- Root Directory: `backend`
- Runtime: Node
- Node version: 24, using `backend/.node-version`
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/api/health`

Required environment variables:

- `API_DATABASE_URL`
- `FRONTEND_ORIGIN`
- `SESSION_SECRET`
- `NODE_ENV=production`

Use the new project's pooled session-mode PostgreSQL connection for
`API_DATABASE_URL`, with the dedicated API LOGIN and the required SSL
verification settings. Set
`FRONTEND_ORIGIN` to the exact Vercel origin. For a cross-site frontend/API
deployment, set `SESSION_SAME_SITE=none`; the API then sets secure cookies.
The API requires the browser to send `X-CSRF-Protection: 1` for unsafe
requests.

Optional API settings are listed in [backend/.env.example](backend/.env.example).

## Render worker settings

Create a separate Render Background Worker with:

- Root Directory: `backend`
- Runtime: Node
- Node version: 24, using `backend/.node-version`
- Build Command: `npm install`
- Start Command: `npm run worker:consultation-reminders`

Required environment variable:

- `WORKER_DATABASE_URL`

Use the new project's pooled session-mode PostgreSQL connection for
`WORKER_DATABASE_URL`, with the separate worker LOGIN and required SSL
verification settings. SMTP settings are optional;
when email delivery is desired, configure `SMTP_HOST`, `SMTP_PORT`,
`SMTP_SECURE`, `SMTP_FROM`, and either both `SMTP_USER` and `SMTP_PASSWORD`
or neither.

Worker tuning variables are listed in [backend/.env.example](backend/.env.example).

The worker runs a read-only `SELECT 1` before polling. Confirm Render logs show
`outcome: "database-ready"`; a `database-unavailable` outcome includes only a
safe error name/code and exits with failure. Verify the API separately with
`GET /api/health/ready`.

## Deployment blockers and unresolved work

- No tracked Vercel or Render configuration exists; the settings above are
  manual deployment requirements, not a deployed configuration.
- A production PostgreSQL target has not been initialized or verified.
- The complete migration history has not been executed against a production
  database.
- The initial administrator and seed data have not been provisioned.
- Supabase source data has not been mapped or migrated to PostgreSQL.
- Production cookie behavior, CORS, database roles, migrations, and worker
  operation require external verification.
- Email verification, password reset, session cleanup, distributed rate
  limiting, and invitation email delivery remain incomplete.

See [backend/docs/BACKEND_READINESS.md](backend/docs/BACKEND_READINESS.md) for
the current backend limitations and operator sequence.
