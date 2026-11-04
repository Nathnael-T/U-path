export function readSessionCookie(request, cookieName) {
  const header = request.headers.cookie
  if (!header) return null

  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0 || part.slice(0, separator).trim() !== cookieName) continue

    try {
      return decodeURIComponent(part.slice(separator + 1).trim())
    } catch {
      return null
    }
  }

  return null
}

export function setSessionCookie(response, token, config) {
  const attributes = [
    `${config.sessionCookieName}=${encodeURIComponent(token)}`,
    `Path=${config.sessionCookiePath}`,
    `Max-Age=${config.sessionMaxAgeSeconds}`,
    'HttpOnly',
    `SameSite=${config.sessionSameSite}`,
  ]

  if (config.secureCookies) attributes.push('Secure')
  response.append('Set-Cookie', attributes.join('; '))
}

export function clearSessionCookie(response, config) {
  const attributes = [
    `${config.sessionCookieName}=`,
    `Path=${config.sessionCookiePath}`,
    'Max-Age=0',
    'HttpOnly',
    `SameSite=${config.sessionSameSite}`,
  ]

  if (config.secureCookies) attributes.push('Secure')
  response.append('Set-Cookie', attributes.join('; '))
}
