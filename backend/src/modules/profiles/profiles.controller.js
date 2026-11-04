export function createProfilesController(service) {
  return {
    getMe: async (request, response) => {
      const profile = await service.getOwnProfile(request.auth.user.id)
      if (!profile) {
        response.status(404).json({ error: 'Profile not found.' })
        return
      }
      response.json({ profile })
    },

    updateMe: async (request, response) => {
      const profile = await service.updateOwnProfile(
        request.auth.user.id,
        request.validatedBody,
      )
      response.json({ profile })
    },
  }
}
