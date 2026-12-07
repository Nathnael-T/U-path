const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim()
const API_BASE_URL = configuredBaseUrl?.replace(/\/+$/, '') || ''

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export class ApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
  }
}

export const isApiConfigured = Boolean(API_BASE_URL)

export async function apiRequest(path, { method = 'GET', body, headers = {}, ...options } = {}) {
  if (!isApiConfigured) {
    throw new ApiError('The U-Path API is not configured. Set VITE_API_BASE_URL.', 0)
  }

  const normalizedMethod = method.toUpperCase()
  const requestHeaders = new Headers(headers)
  requestHeaders.set('Accept', 'application/json')
  if (body !== undefined) requestHeaders.set('Content-Type', 'application/json')
  if (unsafeMethods.has(normalizedMethod)) requestHeaders.set('X-CSRF-Protection', '1')

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    method: normalizedMethod,
    headers: requestHeaders,
    credentials: 'include',
    mode: 'cors',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  if (response.status === 401 && !['/api/auth/login', '/api/auth/register'].includes(path)) {
    window.dispatchEvent(new Event('upath:unauthorized'))
  }

  if (response.status === 204) return null

  const contentType = response.headers.get('content-type') || ''
  const payload = contentType.includes('application/json') ? await response.json() : null
  if (!response.ok) {
    throw new ApiError(payload?.error || `The API request failed (${response.status}).`, response.status, payload)
  }
  return payload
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
      throw new ApiError(`The API returned an invalid ${collectionKey || 'paginated'} response.`, 502, response)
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
