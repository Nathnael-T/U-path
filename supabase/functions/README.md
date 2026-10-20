# Consultant application function deployment

The browser calls only `submit-consultant-application`. It never receives the service-role key. The Edge Function needs Supabase's server-provided `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, plus a private HMAC key used to hash network addresses for the submission throttle.

1. Link the Supabase CLI to the existing project:

   ```sh
   supabase link --project-ref <project-ref>
   ```

2. Apply the new database migration after the existing project migrations:

   ```sh
   supabase db push
   ```

3. Create a private HMAC secret and store it as an Edge Function secret. For a POSIX shell:

   ```sh
   supabase secrets set CONSULTANT_RATE_LIMIT_HMAC_SECRET="$(openssl rand -hex 32)" --project-ref <project-ref>
   ```

   Set the same named secret in Supabase Project Settings → Edge Functions → Secrets if using the Dashboard. Do not add the service-role key or this HMAC secret to a `VITE_` variable or frontend environment file.

4. Deploy the public submission function:

   ```sh
   supabase functions deploy submit-consultant-application --project-ref <project-ref>
   ```

   `supabase/config.toml` disables JWT verification for this one public function so signed-out visitors can apply. The function itself validates fields and rate-limits requests; all other privileged database functions still enforce service-role or `is_admin()` authorization.

5. Deploy the frontend with the existing public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` values. Then verify signed-out submission, duplicate handling, essay limits, rate limiting, and admin-only review in the target project.

## Consultant invitation and separate account setup

The admin-only `invite-consultant-applicant` Edge Function sends Supabase Auth's one-time invitation email to the approved application address. It requires the existing `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` Edge Function environment values, plus `CONSULTANT_INVITE_REDIRECT_URL` (the exact CollegePrep site URL, for example `https://collegeprep.example/?auth=consultant-invite`). Add that exact redirect URL to Supabase Auth's allowed Redirect URLs. The project's Invite user email template and SMTP delivery must be configured.

Set the Auth Email OTP Expiration to 3600 seconds to match the database's one-hour invitation expiry. Supabase Auth invitation links expire according to that setting; the app database independently refuses activation after one hour. [Supabase documents the invite link lifetime and redirect allow-list behavior](https://supabase.com/docs/guides/auth/users).

After opening the emailed link, the invitee chooses a password on the `?auth=consultant-invite` page. The authenticated `complete_consultant_invitation` RPC checks the invitee's verified email, exact invited Auth user ID, approved application, invitation expiry, and current `student` role before changing that newly created account to `consultant`. Regular signups still receive `student`; existing accounts are refused by the invite path and are never converted. The invitation table stores no reusable token; Supabase Auth handles the one-time email link.

Deploy the new function after applying migrations:

```sh
supabase functions deploy invite-consultant-applicant --project-ref <project-ref>
```

`supabase/config.toml` keeps JWT verification enabled for this admin function. The public application submission function remains the only function with gateway JWT verification disabled.

This phase does not add a consultant dashboard or scheduling. Invitation expiry, SMTP delivery, the allowed redirect URL, and the invite acceptance flow must be verified in the target Supabase project before production use.
