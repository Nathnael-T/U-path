# CollegePrep

CollegePrep is a React website foundation for Ethiopian students preparing for international college applications.

## Run locally

Requirements: Node.js 18+ and npm.

```bash
npm install
npm run dev
```

Open the local URL shown by Vite, usually `http://localhost:5173`.

## Supabase setup

1. Create a project at [supabase.com](https://supabase.com).
2. In the Supabase dashboard, open the SQL Editor and run `supabase/migrations/202610140001_initial_profiles_and_roles.sql`.
3. After that, run `supabase/migrations/202610140002_practice_attempts.sql` to enable secure saved SAT practice attempts.
4. Copy `.env.example` to `.env` and fill in the project URL and publishable anon key from the project settings:

```bash
copy .env.example .env
```

The browser uses only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Never put a service-role key or OAuth client secret in `.env` or frontend code. Restart Vite after changing `.env`.

## Authentication setup

In Supabase Dashboard:

- Under Authentication Ã¢â€ â€™ Providers Ã¢â€ â€™ Email, keep email verification enabled.
- Under Authentication Ã¢â€ â€™ URL Configuration, add your local site URL (usually `http://localhost:5173`) to the allowed redirect URLs.
- Under Authentication Ã¢â€ â€™ Providers Ã¢â€ â€™ Google, enable Google and enter the Google OAuth client ID and client secret in Supabase Dashboard only. Add the Supabase callback URL shown there to the Google Cloud OAuth client configuration.

Google sign-in will not work until both Google Cloud and Supabase OAuth settings are configured. The app does not create or store OAuth secrets.

To check a production build:

```bash
npm run build
```

The project currently includes the public homepage, authentication foundation, independent SAT-style practice, and a Common App guide. Dashboards, opportunities, consultations, and admin tools remain placeholders.
