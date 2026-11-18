import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import { authorizeRoles, requireAdmin, requireStudent } from '../../middleware/authorize.js'
import validate from '../../middleware/validate.js'
import { createConsultationsController } from './consultations.controller.js'
import {
  adminClassificationSchema,
  adminConsultationListSchema,
  availabilityQuerySchema,
  bookingSchema,
  bookingSettingsSchema,
  cancellationDecisionSchema,
  cancellationListSchema,
  cancellationRequestSchema,
  consultantDecisionSchema,
  consultationMessageSchema,
  consultantIdParamsSchema,
  conflictListSchema,
  notificationListSchema,
  paginationSchema,
  requestListSchema,
  replacementSlotSchema,
  scheduleChangeListSchema,
  scheduleChangeSchema,
  scheduleConflictPreferenceSchema,
  scheduleDecisionSchema,
  sessionListSchema,
  studentRescheduleSchema,
  subjectAssignmentSchema,
  uuidParamsSchema,
} from './consultations.validation.js'

export default function createConsultationsRouter(service, authService, config) {
  const router = Router()
  const controller = createConsultationsController(service)
  const requireAuthentication = authenticate(authService, config)
  const requireConsultantRole = authorizeRoles('consultant')
  const requireMessageParticipant = authorizeRoles('student', 'consultant')
  const requireParticipant = [requireAuthentication]

  router.get('/subjects', requireAuthentication, controller.listSubjects)
  router.get('/booking-settings', requireAuthentication, requireAdmin, controller.getBookingSettings)

  router.get(
    '/schedule-conflicts/mine',
    requireAuthentication,
    requireStudent,
    validate(conflictListSchema, 'query'),
    controller.listMyScheduleConflicts,
  )
  router.put(
    '/schedule-conflicts/:id/preferences',
    requireAuthentication,
    requireStudent,
    validate(uuidParamsSchema, 'params'),
    validate(scheduleConflictPreferenceSchema),
    controller.setScheduleConflictPreference,
  )

  router.get('/consultant/schedule', requireAuthentication, requireConsultantRole, controller.getMySchedule)
  router.post(
    '/consultant/schedule-change-requests',
    requireAuthentication,
    requireConsultantRole,
    validate(scheduleChangeSchema),
    controller.submitScheduleChange,
  )
  router.get(
    '/consultant/schedule-conflicts',
    requireAuthentication,
    requireConsultantRole,
    validate(conflictListSchema, 'query'),
    controller.listConflicts,
  )
  router.post(
    '/consultant/schedule-conflicts/:id/resolve',
    requireAuthentication,
    requireConsultantRole,
    validate(uuidParamsSchema, 'params'),
    validate(replacementSlotSchema),
    controller.resolveConflict,
  )

  router.get(
    '/availability/dates',
    requireAuthentication,
    requireStudent,
    validate(availabilityQuerySchema, 'query'),
    controller.listAvailabilityDates,
  )
  router.get(
    '/availability',
    requireAuthentication,
    requireStudent,
    validate(availabilityQuerySchema, 'query'),
    controller.listAvailability,
  )
  router.post(
    '/bookings',
    requireAuthentication,
    requireStudent,
    validate(bookingSchema),
    controller.createBooking,
  )
  router.get(
    '/requests',
    requireAuthentication,
    validate(requestListSchema, 'query'),
    controller.listRequests,
  )
  router.get('/requests/:id', requireAuthentication, validate(uuidParamsSchema, 'params'), controller.getRequest)
  router.patch(
    '/requests/:id/subjects',
    requireAuthentication,
    requireAdmin,
    validate(uuidParamsSchema, 'params'),
    validate(adminClassificationSchema),
    controller.classifyRequest,
  )
  router.get('/sessions', requireAuthentication, validate(sessionListSchema, 'query'), controller.listSessions)
  router.get('/sessions/:id', requireAuthentication, validate(uuidParamsSchema, 'params'), controller.getSession)
  router.get(
    '/sessions/:id/events',
    requireAuthentication,
    validate(uuidParamsSchema, 'params'),
    controller.listSessionEvents,
  )
  router.post(
    '/sessions/:id/messages',
    requireAuthentication,
    requireMessageParticipant,
    validate(uuidParamsSchema, 'params'),
    validate(consultationMessageSchema),
    controller.createParticipantMessage,
  )
  router.get(
    '/sessions/:id/cancellations',
    ...requireParticipant,
    validate(uuidParamsSchema, 'params'),
    validate(cancellationListSchema, 'query'),
    controller.listCancellations,
  )
  router.post(
    '/sessions/:id/cancellations',
    ...requireParticipant,
    validate(uuidParamsSchema, 'params'),
    validate(cancellationRequestSchema),
    controller.requestCancellation,
  )
  router.post(
    '/sessions/:id/consultant-decision',
    requireAuthentication,
    requireConsultantRole,
    validate(uuidParamsSchema, 'params'),
    validate(consultantDecisionSchema),
    controller.consultantDecision,
  )
  router.post(
    '/sessions/:id/reschedule-response',
    requireAuthentication,
    requireStudent,
    validate(uuidParamsSchema, 'params'),
    validate(studentRescheduleSchema),
    controller.respondToReschedule,
  )
  router.post(
    '/sessions/:id/complete',
    requireAuthentication,
    requireConsultantRole,
    validate(uuidParamsSchema, 'params'),
    controller.completeSession,
  )
  router.post(
    '/cancellations/:id/decision',
    ...requireParticipant,
    validate(uuidParamsSchema, 'params'),
    validate(cancellationDecisionSchema),
    controller.respondToCancellation,
  )

  router.get(
    '/admin/requests',
    requireAuthentication,
    requireAdmin,
    validate(adminConsultationListSchema, 'query'),
    controller.listAdminConsultations,
  )
  router.get(
    '/admin/requests/:id/interaction-history',
    requireAuthentication,
    requireAdmin,
    validate(uuidParamsSchema, 'params'),
    validate(paginationSchema, 'query'),
    controller.getAdminInteractionHistory,
  )
  router.get(
    '/admin/requests/:id',
    requireAuthentication,
    requireAdmin,
    validate(uuidParamsSchema, 'params'),
    controller.getAdminConsultation,
  )

  router.get(
    '/notifications',
    requireAuthentication,
    validate(notificationListSchema, 'query'),
    controller.listNotifications,
  )
  router.patch(
    '/notifications/:id/read',
    requireAuthentication,
    validate(uuidParamsSchema, 'params'),
    controller.markNotificationRead,
  )

  router.get(
    '/admin/schedule-change-requests',
    requireAuthentication,
    requireAdmin,
    validate(scheduleChangeListSchema, 'query'),
    controller.listScheduleChanges,
  )
  router.post(
    '/admin/schedule-change-requests/:id/decision',
    requireAuthentication,
    requireAdmin,
    validate(uuidParamsSchema, 'params'),
    validate(scheduleDecisionSchema),
    controller.decideScheduleChange,
  )
  router.patch(
    '/admin/booking-settings',
    requireAuthentication,
    requireAdmin,
    validate(bookingSettingsSchema),
    controller.updateBookingSettings,
  )
  router.get(
    '/admin/consultants/:consultantId/schedule',
    requireAuthentication,
    requireAdmin,
    validate(consultantIdParamsSchema, 'params'),
    controller.getConsultantSchedule,
  )
  router.put(
    '/admin/consultants/:consultantId/subjects',
    requireAuthentication,
    requireAdmin,
    validate(consultantIdParamsSchema, 'params'),
    validate(subjectAssignmentSchema),
    controller.assignSubjects,
  )
  router.get(
    '/admin/schedule-conflicts',
    requireAuthentication,
    requireAdmin,
    validate(conflictListSchema, 'query'),
    controller.listConflicts,
  )

  return router
}
