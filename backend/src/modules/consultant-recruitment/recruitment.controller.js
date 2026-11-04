export function createConsultantRecruitmentController(service) {
  return {
    listSubjects: async (_request, response) => {
      response.json({ subjects: await service.listActiveSubjects() })
    },

    submitApplication: async (request, response) => {
      const result = await service.submitApplication(
        request.auth?.user.id ?? null,
        request.validatedBody,
      )
      response.status(201).json({ application: result })
    },

    getOwnApplication: async (request, response) => {
      const application = await service.getOwnApplication(
        request.auth.user.id,
        request.validatedParams.id,
      )
      if (!application) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.json({ application })
    },

    listAdminApplications: async (request, response) => {
      response.json(await service.listAdminApplications(request.validatedQuery))
    },

    getAdminApplication: async (request, response) => {
      const application = await service.getAdminApplication(request.validatedParams.id)
      if (!application) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.json({ application })
    },

    reviewApplication: async (request, response) => {
      const application = await service.reviewApplication(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!application) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.json({ application })
    },

    prepareInvitation: async (request, response) => {
      const result = await service.prepareInvitation(
        request.auth.user.id,
        request.validatedParams.id,
      )
      if (!result) {
        response.status(404).json({ error: 'Application not found.' })
        return
      }
      response.status(201).json({
        invitation: result.invitation,
        token: result.token,
        delivery: 'pending',
      })
    },

    markInvitationSent: async (request, response) => {
      const invitation = await service.markInvitationSent(
        request.validatedParams.id,
        request.auth.user.id,
      )
      if (!invitation) {
        response.status(409).json({ error: 'Invitation cannot be marked sent.' })
        return
      }
      response.json({ invitation })
    },

    failInvitation: async (request, response) => {
      const failed = await service.failInvitation(
        request.validatedParams.id,
        request.auth.user.id,
      )
      if (!failed) {
        response.status(409).json({ error: 'Invitation cannot be failed.' })
        return
      }
      response.status(204).end()
    },

    listInvitations: async (request, response) => {
      response.json({ invitations: await service.listInvitations(request.validatedQuery.application_id) })
    },

    acceptInvitation: async (request, response) => {
      response.json(await service.acceptInvitation(
        request.auth.user.id,
        request.validatedBody.token,
      ))
    },
  }
}
