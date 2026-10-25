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

function cleanField(value: unknown, max: number) {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '').trim()
  return cleaned.length <= max ? cleaned : ''
}

function countWords(value: string) {
  const trimmed = value.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

function getClientIp(request: Request) {
  // Supabase's gateway supplies this value. Do not fall back to x-forwarded-for:
  // callers can forge that header and evade the per-IP submission throttle.
  return request.headers.get('cf-connecting-ip')?.trim() || ''
}

async function fingerprintIp(ip: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return response(405, { error: 'This request could not be processed.' })

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const hmacSecret = Deno.env.get('CONSULTANT_RATE_LIMIT_HMAC_SECRET')
  if (!supabaseUrl || !serviceRoleKey || !hmacSecret) return response(503, { error: 'Applications are temporarily unavailable. Please try again later.' })

  const ip = getClientIp(request)
  if (!ip) return response(503, { error: 'Applications are temporarily unavailable. Please try again later.' })
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })

  try {
    const fingerprint = await fingerprintIp(ip, hmacSecret)
    const { data: allowed, error: rateLimitError } = await supabase.rpc('consume_consultant_application_rate_limit', { p_fingerprint: fingerprint })
    if (rateLimitError || allowed !== true) return response(429, { error: 'This request could not be processed. Please review the form and try again later.' })

    let body: Record<string, unknown>
    try {
      body = await request.json()
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request')
    } catch {
      return response(400, { error: 'This request could not be processed. Please review the form and try again.' })
    }

    const fullName = cleanField(body.fullName, 120)
    const email = cleanField(body.email, 320).toLowerCase()
    const phoneNumber = cleanField(body.phoneNumber, 40)
    // The database RPC still requires its legacy grade column; use a neutral value when clients omit the removed form field.
    const grade = cleanField(body.grade, 80) || 'Not provided'
    const age = Number(body.age)
    const subjectIds = Array.isArray(body.subjectIds) && body.subjectIds.every((value) => typeof value === 'string')
      ? body.subjectIds.map((value) => value.trim())
      : []
    const preferredSchedule = Array.isArray(body.preferredSchedule) ? body.preferredSchedule : null
    const personalEssay = typeof body.personalEssay === 'string'
      ? body.personalEssay.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '').trim()
      : ''
    const emailIsValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(email)
    const phoneDigits = phoneNumber.replace(/\D/gu, '')
    if (!fullName || fullName.length > 120 || !emailIsValid || email.length > 320 || phoneNumber.length < 3 || phoneNumber.length > 40
      || !/^[+()\d\s.-]{7,40}$/u.test(phoneNumber) || phoneDigits.length < 7 || phoneDigits.length > 15
      || !grade || grade.length > 80 || !Number.isInteger(age) || age < 18 || age > 120
      || subjectIds.length === 0 || subjectIds.some((value) => !value) || preferredSchedule === null || preferredSchedule.length === 0
      || !personalEssay || personalEssay.length > 12000 || countWords(personalEssay) > 400) {
      return response(400, { error: 'This request could not be processed. Please review the form and try again.' })
    }

    let applicantUserId: string | null = null
    const authorization = request.headers.get('authorization')
    const bearerToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (bearerToken) {
      const { data: authData } = await supabase.auth.getUser(bearerToken)
      applicantUserId = authData.user?.id ?? null
    }

    const { data: submitted, error: submissionError } = await supabase.rpc('submit_consultant_application_with_preferences', {
      p_full_name: fullName,
      p_email: email,
      p_phone_number: phoneNumber,
      p_grade: grade,
      p_personal_essay: personalEssay,
      p_age: age,
      p_subject_ids: subjectIds,
      p_preferred_schedule: preferredSchedule,
      p_applicant_user_id: applicantUserId,
    })
    if (submissionError) return response(400, { error: 'This request could not be processed. Please review the form and try again.' })
    if (submitted === false) return response(409, { error: 'An application for this email is already pending or approved.' })
    if (submitted !== true) return response(500, { error: 'Applications are temporarily unavailable. Please try again later.' })

    return response(202, { message: 'Request processed.' })
  } catch {
    return response(500, { error: 'Applications are temporarily unavailable. Please try again later.' })
  }
})
