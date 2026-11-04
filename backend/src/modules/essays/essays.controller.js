export function createEssaysController(service) {
  return {
    listPublished: async (request, response) => {
      response.json(await service.listPublished(request.validatedQuery))
    },

    getPublished: async (request, response) => {
      const essay = await service.getPublished(request.validatedParams.id)
      if (!essay) {
        response.status(404).json({ error: 'Published essay example not found.' })
        return
      }
      response.json({ essay })
    },

    listAdmin: async (request, response) => {
      response.json(await service.listAdmin(request.validatedQuery))
    },

    create: async (request, response) => {
      const essay = await service.create(request.validatedBody, request.auth.user.id)
      response.status(201).json({ essay })
    },

    update: async (request, response) => {
      const essay = await service.update(
        request.validatedParams.id,
        request.validatedBody,
        request.auth.user.id,
      )
      if (!essay) {
        response.status(404).json({ error: 'Essay example not found.' })
        return
      }
      response.json({ essay })
    },

    delete: async (request, response) => {
      await service.delete(request.validatedParams.id)
      response.status(204).end()
    },
  }
}
