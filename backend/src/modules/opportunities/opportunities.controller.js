export function createOpportunitiesController(service) {
  return {
    listPublished: async (request, response) => {
      response.json(await service.listPublished(request.validatedQuery))
    },

    getPublished: async (request, response) => {
      const opportunity = await service.getPublished(request.validatedParams.id)
      if (!opportunity) {
        response.status(404).json({ error: 'Published opportunity not found.' })
        return
      }
      response.json({ opportunity })
    },

    listAdmin: async (request, response) => {
      response.json(await service.listAdmin(request.validatedQuery))
    },

    createOpportunity: async (request, response) => {
      const opportunity = await service.createOpportunity(request.validatedBody)
      response.status(201).json({ opportunity })
    },

    updateOpportunity: async (request, response) => {
      const opportunity = await service.updateOpportunity(
        request.validatedParams.id,
        request.validatedBody,
      )
      response.json({ opportunity })
    },

    submitApplication: async (request, response) => {
      const application = await service.submitApplication(
        request.auth.user,
        request.validatedBody,
      )
      if (!application) {
        response.status(404).json({ error: 'Published opportunity not found.' })
        return
      }
      response.status(201).json({ application })
    },

    listApplications: async (request, response) => {
      response.json(await service.listApplications(request.auth.user, request.validatedQuery))
    },

    getApplication: async (request, response) => {
      const application = await service.getApplication(
        request.auth.user,
        request.validatedParams.id,
      )
      if (!application) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.json({ application })
    },

    updateApplicationStatus: async (request, response) => {
      const application = await service.updateApplicationStatus(
        request.validatedParams.id,
        request.validatedBody.status,
      )
      if (!application) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.json({ application })
    },

    listBookmarks: async (request, response) => {
      response.json(await service.listBookmarks(request.auth.user, request.validatedQuery))
    },

    addBookmark: async (request, response) => {
      const bookmark = await service.addBookmark(
        request.auth.user,
        request.validatedParams.opportunityId,
      )
      if (!bookmark) {
        response.status(404).json({ error: 'Published opportunity not found.' })
        return
      }
      response.status(201).json({ bookmark })
    },

    removeBookmark: async (request, response) => {
      const removed = await service.removeBookmark(
        request.auth.user,
        request.validatedParams.opportunityId,
      )
      if (!removed) {
        response.status(404).json({ error: 'Bookmark not found.' })
        return
      }
      response.status(204).end()
    },
  }
}
