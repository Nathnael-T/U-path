const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS'])

export default function csrfProtection(config) {
  return (request, response, next) => {
    if (safeMethods.has(request.method)) {
      next()
      return
    }

    if (
      request.get('origin') !== config.frontendOrigin
      || request.get('x-csrf-protection') !== '1'
    ) {
      response.status(403).json({ error: 'Request origin or CSRF check failed.' })
      return
    }

    next()
  }
}
