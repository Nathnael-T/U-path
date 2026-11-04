import { paginationWindow } from '../../utils/pagination.js'

const subjectSelection = {
  subject: { select: { id: true, name: true, active: true } },
}

const applicationSelection = {
  id: true,
  applicant_user_id: true,
  full_name: true,
  email: true,
  normalized_email: true,
  phone_number: true,
  grade: true,
  personal_essay: true,
  age: true,
  preferred_schedule: true,
  status: true,
  public_rejection_reason: true,
  admin_notes: true,
  submitted_at: true,
  reviewed_at: true,
  reviewed_by: true,
  created_at: true,
  updated_at: true,
  subjects: { select: subjectSelection },
}

const ownApplicationSelection = {
  id: true,
  full_name: true,
  email: true,
  phone_number: true,
  grade: true,
  personal_essay: true,
  age: true,
  preferred_schedule: true,
  status: true,
  public_rejection_reason: true,
  submitted_at: true,
  reviewed_at: true,
  subjects: { select: subjectSelection },
}

const invitationSelection = {
  id: true,
  application_id: true,
  normalized_email: true,
  status: true,
  invited_user_id: true,
  invited_by: true,
  created_at: true,
  sent_at: true,
  expires_at: true,
  accepted_at: true,
}

export default class ConsultantRecruitmentRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async consumeApplicationRateLimit(fingerprint) {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`
        DELETE FROM public.consultant_application_rate_limits
        WHERE window_started_at < now() - interval '30 days'
      `

      const rows = await transaction.$queryRaw`
        INSERT INTO public.consultant_application_rate_limits
          (fingerprint, window_started_at, request_count)
        VALUES (${fingerprint}, now(), 1)
        ON CONFLICT (fingerprint) DO UPDATE
        SET window_started_at = CASE
              WHEN public.consultant_application_rate_limits.window_started_at
                <= now() - interval '24 hours'
              THEN now()
              ELSE public.consultant_application_rate_limits.window_started_at
            END,
            request_count = CASE
              WHEN public.consultant_application_rate_limits.window_started_at
                <= now() - interval '24 hours'
              THEN 1
              ELSE public.consultant_application_rate_limits.request_count + 1
            END
        WHERE public.consultant_application_rate_limits.window_started_at
                <= now() - interval '24 hours'
           OR public.consultant_application_rate_limits.request_count < 5
        RETURNING window_started_at, request_count, now() AS database_now
      `
      if (rows.length === 0) {
        const [limited] = await transaction.$queryRaw`
          SELECT window_started_at, now() AS database_now
          FROM public.consultant_application_rate_limits
          WHERE fingerprint = ${fingerprint}
        `
        const resetAt = new Date(limited.window_started_at.getTime() + 24 * 60 * 60 * 1000)
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAt.getTime() - limited.database_now.getTime()) / 1000)),
        }
      }

      const resetAt = new Date(rows[0].window_started_at.getTime() + 24 * 60 * 60 * 1000)
      return {
        allowed: true,
        retryAfterSeconds: Math.max(0, Math.ceil((resetAt.getTime() - rows[0].database_now.getTime()) / 1000)),
      }
    }, { isolationLevel: 'ReadCommitted' })
  }

  listActiveSubjects() {
    return this.prisma.consultationSubjects.findMany({
      where: { active: true },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, sort_order: true },
    })
  }

  async submitApplication(userId, data) {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`
        SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${data.normalized_email}, 0))
      `

      const existing = await transaction.consultantApplications.findFirst({
        where: {
          normalized_email: data.normalized_email,
          status: { in: ['pending', 'approved'] },
        },
        select: { id: true },
      })
      if (existing) return { conflict: true }

      const subjects = await transaction.consultationSubjects.findMany({
        where: { id: { in: data.subject_ids }, active: true },
        select: { id: true },
      })
      if (subjects.length !== data.subject_ids.length) return { invalidSubjects: true }

      const { subject_ids: subjectIds, ...applicationData } = data
      const application = await transaction.consultantApplications.create({
        data: {
          ...applicationData,
          applicant_user_id: userId,
          subjects: {
            create: subjectIds.map((subject_id) => ({ subject_id })),
          },
        },
        select: applicationSelection,
      })
      return { application }
    }, { isolationLevel: 'ReadCommitted' })
  }

  findOwnApplication(userId, id) {
    return this.prisma.consultantApplications.findFirst({
      where: { id, applicant_user_id: userId },
      select: ownApplicationSelection,
    })
  }

  async listAdminApplications(query) {
    const where = query.status ? { status: query.status } : {}
    const [data, total] = await this.prisma.$transaction([
      this.prisma.consultantApplications.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ submitted_at: 'desc' }, { id: 'desc' }],
        select: applicationSelection,
      }),
      this.prisma.consultantApplications.count({ where }),
    ])
    return { data, total }
  }

  findAdminApplication(id) {
    return this.prisma.consultantApplications.findUnique({
      where: { id },
      select: applicationSelection,
    })
  }

  async reviewApplication({ id, reviewerId, reviewerEmail, decision, publicReason, adminNotes }) {
    return this.prisma.$transaction(async (transaction) => {
      const [{ now }] = await transaction.$queryRaw`SELECT now() AS now`
      const application = await transaction.consultantApplications.findUnique({
        where: { id },
        select: { id: true, status: true, applicant_user_id: true, normalized_email: true },
      })
      if (!application) return { missing: true }
      if (application.status !== 'pending') return { conflict: true }
      if (
        application.applicant_user_id === reviewerId
        || application.normalized_email === reviewerEmail
      ) return { selfReview: true }

      const updated = await transaction.consultantApplications.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: decision,
          public_rejection_reason: decision === 'rejected' ? publicReason ?? null : null,
          admin_notes: adminNotes ?? null,
          reviewed_by: reviewerId,
          reviewed_at: now,
          updated_at: now,
        },
      })
      if (!updated.count) return { conflict: true }
      return { application: await transaction.consultantApplications.findUnique({
        where: { id },
        select: applicationSelection,
      }) }
    }, { isolationLevel: 'Serializable' })
  }

  async prepareInvitation(applicationId, adminId, tokenHash) {
    return this.prisma.$transaction(async (transaction) => {
      const [{ now: databaseNow }] = await transaction.$queryRaw`SELECT now() AS now`
      const lockedApplications = await transaction.$queryRaw`
        SELECT id FROM public.consultant_applications WHERE id = ${applicationId} FOR UPDATE
      `
      if (lockedApplications.length === 0) return { missing: true }
      const application = await transaction.consultantApplications.findUnique({
        where: { id: applicationId },
        select: { id: true, normalized_email: true, status: true },
      })
      if (!application) return { missing: true }
      if (application.status !== 'approved') return { notApproved: true }

      await transaction.$queryRaw`
        SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${application.normalized_email}, 0))
      `
      const account = await transaction.appUsers.findUnique({
        where: { normalized_email: application.normalized_email },
        select: { id: true },
      })
      if (account) return { accountExists: true }

      const profile = await transaction.consultantProfiles.findUnique({
        where: { application_id: application.id },
        select: { user_id: true },
      })
      if (profile) return { alreadyProvisioned: true }

      await transaction.consultantInvitations.updateMany({
        where: {
          normalized_email: application.normalized_email,
          status: 'sent',
          expires_at: { lte: databaseNow },
        },
        data: { status: 'expired' },
      })
      await transaction.consultantInvitations.updateMany({
        where: {
          normalized_email: application.normalized_email,
          status: 'preparing',
          created_at: { lte: new Date(databaseNow.getTime() - 10 * 60 * 1000) },
        },
        data: { status: 'failed' },
      })

      const activeInvitation = await transaction.consultantInvitations.findFirst({
        where: { normalized_email: application.normalized_email, status: { in: ['preparing', 'sent'] } },
        select: { id: true },
      })
      if (activeInvitation) return { activeInvitation: true }

      const invitation = await transaction.consultantInvitations.create({
        data: {
          application_id: application.id,
          normalized_email: application.normalized_email,
          invited_by: adminId,
          token_hash: tokenHash,
          expires_at: new Date(databaseNow.getTime() + 60 * 60 * 1000),
        },
        select: invitationSelection,
      })
      return { invitation }
    }, { isolationLevel: 'ReadCommitted' })
  }

  async markInvitationSent(id, adminId) {
    return this.prisma.$transaction(async (transaction) => {
      const [{ now }] = await transaction.$queryRaw`SELECT now() AS now`
      const changed = await transaction.consultantInvitations.updateMany({
        where: { id, invited_by: adminId, status: 'preparing' },
        data: { status: 'sent', sent_at: now, expires_at: new Date(now.getTime() + 60 * 60 * 1000) },
      })
      if (!changed.count) return null
      return transaction.consultantInvitations.findUnique({
        where: { id },
        select: invitationSelection,
      })
    })
  }

  async failInvitation(id, adminId) {
    return this.prisma.$transaction(async (transaction) => {
      const changed = await transaction.consultantInvitations.updateMany({
        where: { id, invited_by: adminId, status: { in: ['preparing', 'sent'] } },
        data: { status: 'failed' },
      })
      return changed.count > 0
    })
  }

  async listInvitations(applicationId) {
    const [{ now }] = await this.prisma.$queryRaw`SELECT now() AS now`
    const invitations = await this.prisma.consultantInvitations.findMany({
      where: applicationId ? { application_id: applicationId } : {},
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      select: invitationSelection,
    })
    return invitations.map((invitation) => (
      invitation.status === 'sent' && invitation.expires_at <= now
        ? { ...invitation, status: 'expired' }
        : invitation
    ))
  }

  async acceptInvitation(userId, tokenHash) {
    return this.prisma.$transaction(async (transaction) => {
      const [{ now }] = await transaction.$queryRaw`SELECT now() AS now`
      const lockedInvitations = await transaction.$queryRaw`
        SELECT id FROM public.consultant_invitations WHERE token_hash = ${tokenHash} FOR UPDATE
      `
      if (lockedInvitations.length === 0) return { invalid: true }
      const invitation = await transaction.consultantInvitations.findUnique({
        where: { token_hash: tokenHash },
        include: {
          application: {
            select: {
              id: true,
              status: true,
              full_name: true,
              email: true,
              phone_number: true,
              age: true,
            },
          },
        },
      })
      if (!invitation || invitation.status !== 'sent') return { invalid: true }
      if (invitation.expires_at <= now) {
        await transaction.consultantInvitations.updateMany({
          where: { id: invitation.id, status: 'sent', expires_at: { lte: now } },
          data: { status: 'expired' },
        })
        return { expired: true }
      }
      if (invitation.application.status !== 'approved') return { invalid: true }

      const user = await transaction.appUsers.findUnique({
        where: { id: userId },
        include: { roles: { select: { role: true } } },
      })
      if (!user || user.normalized_email !== invitation.normalized_email) return { emailMismatch: true }
      if (user.disabled_at) return { invalidAccount: true }
      if (user.roles.length !== 1 || user.roles[0].role !== 'student') return { invalidRole: true }

      const roleChange = await transaction.userRoles.updateMany({
        where: { user_id: userId, role: 'student' },
        data: { role: 'consultant' },
      })
      if (roleChange.count !== 1) return { invalidRole: true }

      await transaction.consultantProfiles.create({
        data: {
          user_id: userId,
          application_id: invitation.application_id,
          full_name: invitation.application.full_name,
          email: invitation.application.email,
          phone_number: invitation.application.phone_number,
          age: invitation.application.age,
        },
      })

      const consumed = await transaction.consultantInvitations.updateMany({
        where: { id: invitation.id, status: 'sent', expires_at: { gt: now } },
        data: { status: 'accepted', invited_user_id: userId, accepted_at: now },
      })
      if (!consumed.count) {
        const error = new Error('The invitation changed while it was being accepted.')
        error.status = 409
        throw error
      }
      return { accepted: true }
    }, { isolationLevel: 'ReadCommitted' })
  }
}
