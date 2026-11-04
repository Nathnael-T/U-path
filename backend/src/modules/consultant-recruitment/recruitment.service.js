import { createHash, createHmac, randomBytes } from 'node:crypto'
import { paginatedResponse } from '../../utils/pagination.js'

function applicationError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function normalizedEmail(email) {
  return email.trim().toLowerCase()
}

function publicApplication(application) {
  return {
    id: application.id,
    status: application.status,
    submitted_at: application.submitted_at,
  }
}

export default class ConsultantRecruitmentService {
  constructor({
    repository,
    config,
    randomToken = () => randomBytes(32).toString('base64url'),
  }) {
    this.repository = repository
    this.config = config
    this.randomToken = randomToken
  }

  async consumeSubmissionRateLimit(remoteAddress) {
    if (!remoteAddress) throw new Error('The request does not have a network address.')
    const fingerprint = createHmac('sha256', this.config.sessionSecret)
      .update(remoteAddress)
      .digest('hex')
    return this.repository.consumeApplicationRateLimit(fingerprint)
  }

  listActiveSubjects() {
    return this.repository.listActiveSubjects()
  }

  async submitApplication(userId, data) {
    const result = await this.repository.submitApplication(userId, {
      ...data,
      email: data.email.trim(),
      normalized_email: normalizedEmail(data.email),
    })
    if (result.conflict) {
      throw applicationError(409, 'An application for this email is already pending or approved.')
    }
    if (result.invalidSubjects) {
      throw applicationError(400, 'One or more selected subjects are unavailable.')
    }
    return publicApplication(result.application)
  }

  async getOwnApplication(userId, id) {
    return this.repository.findOwnApplication(userId, id)
  }

  async listAdminApplications(query) {
    const result = await this.repository.listAdminApplications(query)
    return paginatedResponse(result.data, result.total, query)
  }

  getAdminApplication(id) {
    return this.repository.findAdminApplication(id)
  }

  async reviewApplication(admin, id, data) {
    const result = await this.repository.reviewApplication({
      id,
      reviewerId: admin.id,
      reviewerEmail: normalizedEmail(admin.email),
      decision: data.decision,
      publicReason: data.public_rejection_reason,
      adminNotes: data.admin_notes,
    })
    if (result.missing) return null
    if (result.selfReview) {
      throw applicationError(403, 'Administrators cannot review their own applications.')
    }
    if (result.conflict) {
      throw applicationError(409, 'Only pending applications can be reviewed.')
    }
    return result.application
  }

  async prepareInvitation(adminId, applicationId) {
    const token = this.randomToken()
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new Error('The invitation token generator returned an invalid token.')
    }
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const result = await this.repository.prepareInvitation(
      applicationId,
      adminId,
      tokenHash,
    )
    if (result.missing) return null
    if (result.notApproved) throw applicationError(409, 'Only approved applications can be invited.')
    if (result.accountExists) {
      throw applicationError(409, 'An account already exists for this application email.')
    }
    if (result.alreadyProvisioned) {
      throw applicationError(409, 'A consultant profile has already been provisioned.')
    }
    if (result.activeInvitation) {
      throw applicationError(409, 'An active invitation already exists for this email.')
    }

    return { invitation: result.invitation, token }
  }

  markInvitationSent(id, adminId) {
    return this.repository.markInvitationSent(id, adminId)
  }

  async failInvitation(id, adminId) {
    return this.repository.failInvitation(id, adminId)
  }

  listInvitations(applicationId) {
    return this.repository.listInvitations(applicationId)
  }

  async acceptInvitation(userId, token) {
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const result = await this.repository.acceptInvitation(userId, tokenHash)
    if (result.expired) throw applicationError(410, 'This invitation has expired.')
    if (result.emailMismatch) throw applicationError(403, 'This invitation belongs to a different email address.')
    if (result.invalidRole) throw applicationError(409, 'Only student accounts can accept consultant invitations.')
    if (result.invalidAccount) throw applicationError(403, 'This account cannot accept an invitation.')
    if (result.invalid) throw applicationError(409, 'This invitation is invalid, expired, or already used.')
    return { accepted: true }
  }
}
