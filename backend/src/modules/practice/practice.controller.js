export function createPracticeController(service) {
  return {
    submitAttempt: async (request, response) => {
      const attempt = await service.submitAttempt(
        request.auth.user.id,
        request.validatedBody,
      )
      response.status(201).json({ attempt })
    },

    listAttempts: async (request, response) => {
      response.json(await service.listAttempts(request.auth.user, request.validatedQuery))
    },

    getAttempt: async (request, response) => {
      const attempt = await service.getAttempt(request.auth.user, request.validatedParams.id)
      if (!attempt) {
        response.status(404).json({ error: 'Practice attempt not found.' })
        return
      }
      response.json({ attempt })
    },
  }
}
