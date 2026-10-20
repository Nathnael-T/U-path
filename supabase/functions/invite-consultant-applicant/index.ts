import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const response = (status: number, body: Record<string, string>) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
})

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return response(405, { error: 'The invitation could not be sent.' })

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const redirectValue = Deno.env.get('CONSULTANT_INVITE_REDIRECT_URL')
  if (!supabaseUrl || !serviceRoleKey || !anonKey || !redirectValue) {
    return response(503, { error: 'Consultant invitations are temporarily unavailable.' })
  }

  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) return response(401, { error: 'Sign in as an administrator to send an invitation.' })

  let body: Record<string, unknown>
  try {
    body = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request')
  } catch {
    return response(400, { error: 'The invitation could not be sent.' })
  }

  const applicationId = typeof body.applicationId === 'string' ? body.applicationId.trim() : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(applicationId)) {
    return response(400, { error: 'Choose a valid application.' })
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const { data: userData, error: userError } = await serviceClient.auth.getUser(token)
  if (userError || !userData.user) return response(401, { error: 'Sign in as an administrator to send an invitation.' })

  // This request remains under the caller's JWT so admin_prepare... checks
  // public.is_admin() against auth.uid(), rather than trusting a browser flag.
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const { data: preparedRows, error: prepareError } = await callerClient.rpc('admin_prepare_consultant_invitation', {
    p_application_id: applicationId,
  })
  if (prepareError) {
    const message = prepareError.message.toLowerCase()
    if (message.includes('already uses this email')) {
      return response(409, { code: 'email_exists', error: 'Existing accounts cannot be converted.' })
    }
    if (message.includes('already active or being prepared')) {
      return response(409, { code: 'invitation_active', error: 'An invitation is already active.' })
    }
    if (message.includes('administrator access is required')) {
      return response(403, { error: 'Administrator access is required.' })
    }
    return response(400, { error: 'Only an approved application without an existing account can be invited.' })
  }

  const prepared = Array.isArray(preparedRows) ? preparedRows[0] : null
  const invitationId = prepared?.invitation_id
  const email = prepared?.invited_email
  if (typeof invitationId !== 'string' || typeof email !== 'string') {
    return response(500, { error: 'The invitation could not be prepared. Please try again.' })
  }

  let redirectTo: string
  try {
    const redirectUrl = new URL(redirectValue)
    redirectUrl.searchParams.set('auth', 'consultant-invite')
    redirectTo = redirectUrl.toString()
  } catch {
    await serviceClient.rpc('fail_consultant_invitation', { p_invitation_id: invitationId })
    return response(503, { error: 'Consultant invitations are temporarily unavailable.' })
  }

  const { data: inviteData, error: inviteError } = await serviceClient.auth.admin.inviteUserByEmail(email, { redirectTo })
  if (inviteError || !inviteData.user) {
    await serviceClient.rpc('fail_consultant_invitation', { p_invitation_id: invitationId })
    const detail = inviteError?.message.toLowerCase() ?? ''
    if (detail.includes('already registered') || detail.includes('already exists')) {
      return response(409, { code: 'email_exists', error: 'Existing accounts cannot be converted.' })
    }
    return response(502, { error: 'The invitation email could not be sent. Check the Supabase Auth email configuration and try again.' })
  }

  const { error: finalizeError } = await serviceClient.rpc('finalize_consultant_invitation', {
    p_invitation_id: invitationId,
    p_invited_user_id: inviteData.user.id,
  })
  if (finalizeError) {
    // Auth has just created this invite-only user. Remove it if we cannot bind
    // it to the approved application, so an untracked link cannot remain valid.
    await serviceClient.auth.admin.deleteUser(inviteData.user.id)
    await serviceClient.rpc('fail_consultant_invitation', { p_invitation_id: invitationId })
    return response(500, { error: 'The invitation could not be finalized. No consultant access was granted.' })
  }

  return response(200, { status: 'sent', expiresInMinutes: '60' })
})
