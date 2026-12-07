export function createConsultationsController(service) {
  return {
    listSubjects: async (_request, response) => {
      response.json({ subjects: await service.listSubjects() })
    },

    getMySchedule: async (request, response) => {
      const schedule = await service.getConsultantSchedule(request.auth.user)
      if (!schedule) {
        response.status(404).json({ error: 'Consultant profile not found.' })
        return
      }
      response.json({ schedule })
    },

    getConsultantSchedule: async (request, response) => {
      const schedule = await service.getConsultantSchedule(request.auth.user, request.validatedParams.consultantId)
      if (!schedule) {
        response.status(404).json({ error: 'Consultant profile not found.' })
        return
      }
      response.json({ schedule })
    },

    submitScheduleChange: async (request, response) => {
      const scheduleRequest = await service.submitScheduleChange(
        request.auth.user,
        request.validatedBody,
      )
      response.status(201).json({ schedule_request: scheduleRequest })
    },

    listScheduleChanges: async (request, response) => {
      response.json({ schedule_requests: await service.listScheduleChanges(request.validatedQuery) })
    },

    decideScheduleChange: async (request, response) => {
      const decision = await service.decideScheduleChange(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!decision) {
        response.status(404).json({ error: 'Schedule request not found.' })
        return
      }
      response.json({ decision })
    },

    getBookingSettings: async (_request, response) => {
      const settings = await service.getBookingSettings()
      if (!settings) {
        response.status(500).json({ error: 'Consultation booking settings are not initialized.' })
        return
      }
      response.json({ settings })
    },

    updateBookingSettings: async (request, response) => {
      response.json({ settings: await service.updateBookingSettings(request.auth.user, request.validatedBody) })
    },

    listAvailability: async (request, response) => {
      response.json({ availability: await service.listAvailability(request.auth.user, request.validatedQuery) })
    },

    listAvailabilityDates: async (request, response) => {
      response.json({
        dates: await service.listAvailabilityDates(request.auth.user, request.validatedQuery),
      })
    },

    createBooking: async (request, response) => {
      response.status(201).json({
        session: await service.createBooking(request.auth.user, request.validatedBody),
      })
    },

    listRequests: async (request, response) => {
      response.json({ requests: await service.listRequests(request.auth.user, request.validatedQuery) })
    },

    listAdminConsultations: async (request, response) => {
      response.json({
        requests: await service.listAdminConsultations(request.auth.user, request.validatedQuery),
      })
    },

    getAdminConsultation: async (request, response) => {
      const consultation = await service.getAdminConsultation(
        request.auth.user,
        request.validatedParams.id,
      )
      if (!consultation) {
        response.status(404).json({ error: 'Consultation request not found.' })
        return
      }
      response.json({ request: consultation })
    },

    getAdminInteractionHistory: async (request, response) => {
      const history = await service.getAdminInteractionHistory(
        request.auth.user,
        request.validatedParams.id,
        request.validatedQuery,
      )
      if (!history) {
        response.status(404).json({ error: 'Consultation request not found.' })
        return
      }
      response.json({ history })
    },

    createParticipantMessage: async (request, response) => {
      const message = await service.createParticipantMessage(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody.content,
      )
      if (!message) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.status(201).json({ message })
    },

    getRequest: async (request, response) => {
      const consultationRequest = await service.getRequest(request.auth.user, request.validatedParams.id)
      if (!consultationRequest) {
        response.status(404).json({ error: 'Consultation request not found.' })
        return
      }
      response.json({ request: consultationRequest })
    },

    classifyRequest: async (request, response) => {
      const result = await service.classifyRequest(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody.subject_ids,
      )
      if (!result) {
        response.status(404).json({ error: 'Consultation request not found.' })
        return
      }
      response.json(result)
    },

    listSessions: async (request, response) => {
      response.json({ sessions: await service.listSessions(request.auth.user, request.validatedQuery) })
    },

    getSession: async (request, response) => {
      const session = await service.getSession(request.auth.user, request.validatedParams.id)
      if (!session) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.json({ session })
    },

    listSessionEvents: async (request, response) => {
      const events = await service.listSessionEvents(request.auth.user, request.validatedParams.id)
      if (!events) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.json({ events })
    },

    consultantDecision: async (request, response) => {
      const session = await service.consultantDecision(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!session) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.json({ session })
    },

    respondToReschedule: async (request, response) => {
      const result = await service.respondToReschedule(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!result) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      if (result.declined) {
        response.json({ declined: true })
        return
      }
      response.json({ session: result })
    },

    requestCancellation: async (request, response) => {
      const cancellation = await service.requestCancellation(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody.reason,
      )
      if (!cancellation) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.status(201).json({ cancellation })
    },

    listCancellations: async (request, response) => {
      const cancellations = await service.listCancellations(
        request.auth.user,
        request.validatedParams.id,
        request.validatedQuery,
      )
      if (!cancellations) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.json({ cancellations })
    },

    respondToCancellation: async (request, response) => {
      const result = await service.respondToCancellation(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody.approve,
      )
      if (!result) {
        response.status(404).json({ error: 'Cancellation request not found.' })
        return
      }
      response.json(result)
    },

    completeSession: async (request, response) => {
      const result = await service.completeSession(request.auth.user, request.validatedParams.id)
      if (!result) {
        response.status(404).json({ error: 'Consultation session not found.' })
        return
      }
      response.json(result)
    },

    listConflicts: async (request, response) => {
      response.json({ conflicts: await service.listScheduleConflicts(request.auth.user, request.validatedQuery) })
    },

    resolveConflict: async (request, response) => {
      const session = await service.resolveScheduleConflict(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!session) {
        response.status(404).json({ error: 'Schedule conflict not found.' })
        return
      }
      response.status(201).json({ session })
    },

    listMyScheduleConflicts: async (request, response) => {
      response.json({ conflicts: await service.listStudentScheduleConflicts(request.auth.user, request.validatedQuery) })
    },

    setScheduleConflictPreference: async (request, response) => {
      const preference = await service.setScheduleConflictPreference(
        request.auth.user,
        request.validatedParams.id,
        request.validatedBody,
      )
      if (!preference) {
        response.status(404).json({ error: 'Schedule conflict not found.' })
        return
      }
      response.json({ preference })
    },

    assignSubjects: async (request, response) => {
      const subjects = await service.adminAssignSubjects(
        request.auth.user,
        request.validatedParams.consultantId,
        request.validatedBody.subject_ids,
      )
      if (!subjects) {
        response.status(404).json({ error: 'Active consultant profile not found.' })
        return
      }
      response.json({ subjects })
    },

    listNotifications: async (request, response) => {
      response.json({ notifications: await service.listNotifications(request.auth.user, request.validatedQuery) })
    },

    markNotificationRead: async (request, response) => {
      if (!await service.markNotificationRead(request.auth.user, request.validatedParams.id)) {
        response.status(404).json({ error: 'Unread notification not found.' })
        return
      }
      response.status(204).end()
    },
  }
}
