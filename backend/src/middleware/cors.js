export default function cors(config) {
  return (request, response, next) => {
    response.vary('Origin')

    const origin = request.get('origin')
    if (!origin || origin !== config.frontendOrigin) {
      if (request.method === 'OPTIONS') {
        response.status(403).end()
        return
      }

      next()
      return
    }

    response.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Content-Type, X-CSRF-Protection',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    })

    if (request.method === 'OPTIONS') {
      response.status(204).end()
      return
    }

    next()
  }
}
