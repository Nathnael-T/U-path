export default function validate(schema, source = 'body') {
  const resultProperty = {
    body: 'validatedBody',
    params: 'validatedParams',
    query: 'validatedQuery',
  }[source]

  if (!resultProperty) {
    throw new TypeError('Validation source must be body, params, or query.')
  }

  return (request, _response, next) => {
    const result = schema.safeParse(request[source])

    if (!result.success) {
      const error = new Error('Invalid request.')
      error.status = 400
      error.details = result.error.issues.map(({ path, message }) => ({
        path: path.join('.'),
        message,
      }))
      next(error)
      return
    }

    request[resultProperty] = result.data
    next()
  }
}
