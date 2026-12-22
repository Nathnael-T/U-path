const configuredBaseUrl = (import.meta.env?.VITE_API_BASE_URL ?? '').trim()
const API_BASE_URL = configuredBaseUrl?.replace(/\/+$/, '') || ''

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const fieldMessages = [
  [/password/i, /at least 12 characters/i, 'Your password must contain at least 12 characters.'],
  [/email/i, /valid email|email address/i, 'Enter a valid email address.'],
  [/email/i, /required/i, 'Enter your email address.'],
  [/password/i, /required/i, 'Enter your password.'],
]

function safeFieldMessage(path, message) {
  const match = fieldMessages.find(([field, pattern]) => field.test(path) && pattern.test(message))
  return match?.[2] || 'Please check this value and try again.'
}

function validationDetails(payload) {
  if (!Array.isArray(payload?.details)) return []
  return payload.details.flatMap((detail) => {
    if (typeof detail?.path !== 'string' || typeof detail?.message !== 'string') return []
    const path = detail.path.trim().replace(/^(body|query|params)\./, '')
    if (!path || path.length > 120 || !/^[\w.[\]-]+$/.test(path)) return []
    return [{ path, message: safeFieldMessage(path, detail.message) }]
  })
}

function messageFor(status, path, method) {
  if (path === '/api/auth/login' && status === 401) return 'The email or password is incorrect.'
  if (path === '/api/auth/register') {
    if (status === 409) return "We couldn't create this account with the information provided. Review your details and try again."
    if (status === 400) return 'Please check the highlighted information and try again.'
  }
  if (path === '/api/consultations/bookings' && status === 409) {
    return 'This time slot is no longer available. Please select another time.'
  }
  if (status === 0) return 'Unable to connect. Check your internet connection and try again.'
  if (status === 400 || status === 422) return 'Please check the information and try again.'
  if (status === 401) return 'Your session has expired. Please sign in again.'
  if (status === 403) return "You don't have permission to perform this action."
  if (status === 404) return 'This item could not be found. Refresh the page and try again.'
  if (status === 409) return 'This information has changed. Refresh the page and try again.'
  if (status === 429) return 'Too many attempts. Please wait a moment and try again.'
  if (status >= 500) return 'Something went wrong on our end. Please try again later.'
  if (method === 'GET') return 'Unable to load this information. Please try again.'
  return 'Unable to complete this request. Please try again.'
}

export function createHttpApiError(status, path, method, payload) {
  const fieldErrors = validationDetails(payload)
  const message = messageFor(status, path, method)
  return new ApiError(
    fieldErrors.length
      ? `${message} ${fieldErrors.map(({ path: field, message: detail }) => `${field.split('.').at(-1).replace(/[_-]/g, ' ')}: ${detail}`).join(' ')}`
      : message,
    status,
    null,
    { fieldErrors, kind: status >= 500 ? 'server' : 'http' },
  )
}

export function createNetworkApiError(cause, path = '', method = 'GET') {
  const kind = cause?.name === 'AbortError' ? 'cancelled' : 'network'
  return new ApiError(
    kind === 'cancelled' ? 'This request was interrupted. Please try again.' : messageFor(0, path, method),
    0,
    null,
    { kind },
  )
}

export async function parseApiResponse(response, path = '', method = 'GET') {
  if (response.status === 204) return null

  const contentType = response.headers.get('content-type') || ''
  let payload = null
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json()
    } catch {
      if (response.ok) {
        throw new ApiError('The service returned an unreadable response. Please try again.', 502, null, { kind: 'invalid-response' })
      }
    }
  } else if (response.ok) {
    throw new ApiError('The service returned an unexpected response. Please try again.', 502, null, { kind: 'invalid-response' })
  }

  if (!response.ok) throw createHttpApiError(response.status, path, method, payload)
  return payload
}

export class ApiError extends Error {
  constructor(message, status = 0, payload = null, options = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
    this.fieldErrors = options.fieldErrors || []
    this.kind = options.kind || 'request'
  }
}

export const isApiConfigured = Boolean(API_BASE_URL)

export async function apiRequest(path, { method = 'GET', body, headers = {}, ...options } = {}) {
  if (!isApiConfigured) {
    throw new ApiError('The service is temporarily unavailable. Please try again later.', 0, null, { kind: 'configuration' })
  }

  const normalizedMethod = method.toUpperCase()
  const requestHeaders = new Headers(headers)
  requestHeaders.set('Accept', 'application/json')
  if (body !== undefined) requestHeaders.set('Content-Type', 'application/json')
  if (unsafeMethods.has(normalizedMethod)) requestHeaders.set('X-CSRF-Protection', '1')

  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      method: normalizedMethod,
      headers: requestHeaders,
      credentials: 'include',
      mode: 'cors',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch (cause) {
    throw createNetworkApiError(cause, path, normalizedMethod)
  }

  if (response.status === 401 && !['/api/auth/login', '/api/auth/register'].includes(path)) {
    window.dispatchEvent(new Event('upath:unauthorized'))
  }

  return parseApiResponse(response, path, normalizedMethod)
}

export async function fetchAllPages(path, collectionKey, query = {}) {
  const rows = []
  let page = 1
  const limit = 100

  while (true) {
    const params = new URLSearchParams({ ...query, page: String(page), limit: String(limit) })
    const response = await apiRequest(`${path}?${params.toString()}`)
    let result = null
    if (Array.isArray(response?.data) && response?.pagination) {
      result = response
    } else if (collectionKey && Array.isArray(response?.[collectionKey]?.data) && response?.[collectionKey]?.pagination) {
      result = response[collectionKey]
    }

    const pagination = result?.pagination
    const total = pagination?.total
    const responsePage = pagination?.page
    const responseLimit = pagination?.limit
    const totalPages = pagination?.totalPages
    const invalidResponse = () => {
      throw new ApiError('The service returned an unexpected response. Please refresh and try again.', 502, null, { kind: 'invalid-response' })
    }

    if (!result || !Array.isArray(result.data) || !pagination) invalidResponse()
    if (
      !Number.isSafeInteger(responsePage)
      || responsePage !== page
      || !Number.isSafeInteger(responseLimit)
      || responseLimit !== limit
      || !Number.isSafeInteger(total)
      || total < 0
      || !Number.isSafeInteger(totalPages)
      || totalPages < 0
      || totalPages !== Math.ceil(total / responseLimit)
      || (totalPages === 0 ? responsePage !== 1 : responsePage > totalPages)
      || result.data.length > responseLimit
      || result.data.length > Math.max(0, total - ((responsePage - 1) * responseLimit))
    ) invalidResponse()

    rows.push(...result.data)
    if (totalPages === 0 || page === totalPages) break
    page += 1
  }

  return rows
}
