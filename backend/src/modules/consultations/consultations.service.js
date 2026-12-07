function consultationError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function withScheduleLockErrorMapping(operation) {
  return operation().catch((error) => {
    const sqlState = error?.code === 'P2010' ? error.meta?.code : error?.code
    if (sqlState !== '55P03') throw error
    throw consultationError(
      409,
      'Consultant scheduling is temporarily busy. Please retry the request.',
    )
  })
}

function assertRole(user, role, message) {
  if (!user.roles.includes(role)) throw consultationError(403, message)
}

function validateAvailabilityRange(query) {
  if (query.through - query.from > 31 * 24 * 60 * 60 * 1000) {
    throw consultationError(400, 'Availability ranges cannot exceed 31 days.')
  }
}

export default class ConsultationsService {
  constructor(repository) {
    this.repository = repository
  }

  listSubjects() {
    return this.repository.listSubjects()
  }

  async getConsultantSchedule(user, consultantId = user.id) {
    if (user.id !== consultantId && !user.roles.includes('admin')) {
      throw consultationError(403, 'You can only view your own consultant schedule.')
    }
    if (user.id === consultantId && !user.roles.includes('consultant') && !user.roles.includes('admin')) {
      throw consultationError(403, 'Consultant access is required.')
    }
    const schedule = await this.repository.getConsultantSchedule(consultantId)
    if (!schedule) return null
    if (!schedule.active && !user.roles.includes('admin')) {
      throw consultationError(403, 'Active consultant access is required.')
    }
    return schedule
  }

  async submitScheduleChange(user, data) {
    assertRole(user, 'consultant', 'Consultant access is required.')
    const request = await this.repository.submitScheduleChange(user.id, data)
    if (!request) throw consultationError(403, 'Active consultant access is required.')
    if (request.conflict) {
      throw consultationError(409, 'You already have an unresolved schedule-change request.')
    }
    return request
  }

  listScheduleChanges(query) {
    return this.repository.listScheduleChanges(query)
  }

  async decideScheduleChange(admin, id, data) {
    assertRole(admin, 'admin', 'Administrator access is required.')
    const result = await this.repository.decideScheduleChange(
      admin.id,
      id,
      data.approve,
      data.rejection_reason,
    )
    if (result.missing) return null
    if (result.conflict) throw consultationError(409, 'This schedule request is no longer awaiting admin review.')
    return {
      request_id: id,
      status: result.stale ? 'stale' : result.status,
      reviewed_at: result.reviewed_at ?? null,
      approved_at: result.approved_at ?? null,
    }
  }

  getBookingSettings() {
    return this.repository.getBookingSettings()
  }

  async updateBookingSettings(admin, data) {
    assertRole(admin, 'admin', 'Administrator access is required.')
    const settings = await this.repository.updateBookingSettings(data)
    if (!settings) throw consultationError(500, 'Consultation booking settings are not initialized.')
    return settings
  }

  async listAvailability(user, query) {
    assertRole(user, 'student', 'Student access is required.')
    validateAvailabilityRange(query)
    return this.repository.listAvailability({
      subjectIds: query.subject_ids,
      from: query.from,
      through: query.through,
      durationMinutes: query.duration_minutes,
    })
  }

  async listAvailabilityDates(user, query) {
    assertRole(user, 'student', 'Student access is required.')
    validateAvailabilityRange(query)
    return this.repository.listAvailabilityDates({
      subjectIds: query.subject_ids,
      from: query.from,
      through: query.through,
      durationMinutes: query.duration_minutes,
    })
  }

  async createBooking(user, data) {
    assertRole(user, 'student', 'Student access is required.')
    const result = await withScheduleLockErrorMapping(
      () => this.repository.createBooking(user.id, data),
    )
    if (result.invalidStudent) throw consultationError(403, 'A valid student account is required.')
    if (result.unavailable) throw consultationError(409, 'The consultant or requested time is no longer available.')
    return result.session
  }

  listRequests(user, query) {
    return this.repository.listRequests(user, query)
  }

  async listAdminConsultations(user, query) {
    assertRole(user, 'admin', 'Administrator access is required.')
    return this.repository.listAdminConsultations(query)
  }

  async getAdminConsultation(user, requestId) {
    assertRole(user, 'admin', 'Administrator access is required.')
    return this.repository.getAdminConsultation(requestId)
  }

  async getAdminInteractionHistory(user, requestId, query) {
    assertRole(user, 'admin', 'Administrator access is required.')
    return this.repository.getAdminInteractionHistory(requestId, query)
  }

  async createParticipantMessage(user, sessionId, content) {
    if (!user.roles.includes('student') && !user.roles.includes('consultant')) {
      throw consultationError(403, 'Only the student or assigned consultant may send a consultation message.')
    }
    const result = await this.repository.createParticipantMessage(user, sessionId, content)
    if (result.missing) return null
    if (result.forbidden) {
      throw consultationError(403, 'Only the student or assigned active consultant may send a consultation message.')
    }
    return result.message
  }

  getRequest(user, id) {
    return this.repository.getRequest(user, id)
  }

  listSessions(user, query) {
    return this.repository.listSessions(user, query)
  }

  getSession(user, id) {
    return this.repository.getSession(user, id)
  }

  async listSessionEvents(user, id) {
    const events = await this.repository.listSessionEvents(user, id)
    return events
  }

  async listCancellations(user, sessionId, query) {
    return this.repository.listCancellations(user, sessionId, query)
  }

  async consultantDecision(user, sessionId, data) {
    assertRole(user, 'consultant', 'Consultant access is required.')
    const result = await withScheduleLockErrorMapping(
      () => this.repository.consultantDecision(user.id, sessionId, data),
    )
    if (result.missing) return null
    if (result.forbidden) throw consultationError(403, 'Active consultant access is required.')
    if (result.conflict) throw consultationError(409, 'This booking is no longer awaiting your response.')
    if (result.unavailable) throw consultationError(409, 'The consultant or requested time is no longer available.')
    return result.session
  }

  async respondToReschedule(user, sessionId, data) {
    assertRole(user, 'student', 'Student access is required.')
    const result = await withScheduleLockErrorMapping(
      () => this.repository.respondToReschedule(user.id, sessionId, data),
    )
    if (result.missing) return null
    if (result.conflict) throw consultationError(409, 'This proposal is no longer awaiting your response.')
    if (result.expired) throw consultationError(409, 'This replacement offer has expired and cannot be accepted.')
    if (result.unavailable) throw consultationError(409, 'The selected replacement time is no longer available.')
    if (result.declined) return { declined: true }
    return result.session
  }

  async requestCancellation(user, sessionId, reason) {
    if (!user.roles.includes('student') && !user.roles.includes('consultant')) {
      throw consultationError(403, 'Only appointment participants can request cancellation.')
    }
    const result = await this.repository.requestCancellation(user, sessionId, reason)
    if (result.missing) return null
    if (result.forbidden) throw consultationError(403, 'Active consultant access is required.')
    if (result.conflict) throw consultationError(409, 'Only a confirmed session can be cancelled.')
    return result.cancellation
  }

  async respondToCancellation(user, cancellationId, approve) {
    if (!user.roles.includes('student') && !user.roles.includes('consultant')) {
      throw consultationError(403, 'Only appointment participants can respond to cancellation.')
    }
    const result = await withScheduleLockErrorMapping(
      () => this.repository.respondToCancellation(user, cancellationId, approve),
    )
    if (result.missing) return null
    if (result.forbidden) throw consultationError(403, 'Only the other appointment participant may respond.')
    if (result.conflict) throw consultationError(409, 'This cancellation request is no longer active.')
    return result
  }

  async completeSession(user, sessionId) {
    assertRole(user, 'consultant', 'Consultant access is required.')
    const result = await withScheduleLockErrorMapping(
      () => this.repository.completeSession(user.id, sessionId),
    )
    if (result.missing) return null
    if (result.forbidden) throw consultationError(403, 'Active consultant access is required.')
    if (result.tooEarly) throw consultationError(409, 'The session can be completed only after its scheduled end.')
    if (result.conflict) throw consultationError(409, 'Only your scheduled session can be completed.')
    return { completed: true }
  }

  async listScheduleConflicts(user, query) {
    if (!user.roles.includes('consultant') && !user.roles.includes('admin')) {
      throw consultationError(403, 'Consultant or administrator access is required.')
    }
    return this.repository.listScheduleConflicts(
      user.id,
      user.roles.includes('admin'),
      query,
    )
  }

  async resolveScheduleConflict(user, conflictId, data) {
    assertRole(user, 'consultant', 'Consultant access is required.')
    const result = await withScheduleLockErrorMapping(
      () => this.repository.resolveScheduleConflict(user.id, conflictId, data),
    )
    if (result.missing) return null
    if (result.conflict) throw consultationError(409, 'This schedule conflict is no longer active.')
    if (result.notWilling) throw consultationError(409, 'The student has not opted in to a replacement.')
    if (result.priorityConflict) throw consultationError(409, 'A higher-priority eligible student must be offered this slot first.')
    if (result.outsideAvailability) throw consultationError(409, "The proposed replacement is outside the student's stated availability.")
    if (result.expired) throw consultationError(409, 'The replacement offer expired and the schedule conflict was closed.')
    if (result.unavailable) throw consultationError(409, 'The proposed replacement time is unavailable.')
    return result.session
  }

  async setScheduleConflictPreference(user, conflictId, data) {
    assertRole(user, 'student', 'Student access is required.')
    const result = await this.repository.setScheduleConflictPreference(user.id, conflictId, data)
    if (result.missing) return null
    if (result.conflict) throw consultationError(409, 'This schedule conflict is no longer active.')
    return result.preference
  }

  async listStudentScheduleConflicts(user, query) {
    assertRole(user, 'student', 'Student access is required.')
    return this.repository.listStudentScheduleConflicts(user.id, query)
  }

  async adminAssignSubjects(admin, consultantId, subjectIds) {
    assertRole(admin, 'admin', 'Administrator access is required.')
    const result = await this.repository.adminAssignSubjects(consultantId, subjectIds, admin.id)
    if (result.missing) return null
    if (result.invalidSubjects) throw consultationError(400, 'Choose only active consultation subjects.')
    return result.subjects
  }

  async classifyRequest(admin, requestId, subjectIds) {
    assertRole(admin, 'admin', 'Administrator access is required.')
    const result = await this.repository.classifyRequest(requestId, subjectIds)
    if (result.missing) return null
    if (result.invalidSubjects) throw consultationError(400, 'Choose one or more active consultation subjects.')
    return { classified: true }
  }

  listNotifications(user, query) {
    return this.repository.listNotifications(user.id, query)
  }

  async markNotificationRead(user, notificationId) {
    const result = await this.repository.markNotificationRead(user.id, notificationId)
    return result.count > 0
  }
}
