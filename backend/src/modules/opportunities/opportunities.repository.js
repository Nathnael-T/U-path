import { paginationWindow } from '../../utils/pagination.js'

const opportunitySelect = {
  id: true,
  title: true,
  organization: true,
  summary: true,
  eligibility: true,
  deadline: true,
  official_url: true,
  publication_status: true,
  application_questions: true,
  created_at: true,
  updated_at: true,
  opportunity_type: true,
  location_scope: true,
  location_details: true,
  work_arrangement: true,
  compensation_type: true,
  field_of_interest: true,
}

const applicationSelect = {
  id: true,
  opportunity_id: true,
  user_id: true,
  grade_level: true,
  motivation: true,
  relevant_experience: true,
  skills: true,
  achievements: true,
  availability: true,
  responses: true,
  status: true,
  created_at: true,
}

export default class OpportunitiesRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async listPublished(query) {
    const where = {
      publication_status: 'published',
      ...(query.opportunity_type ? { opportunity_type: query.opportunity_type } : {}),
      ...(query.location_scope ? { location_scope: query.location_scope } : {}),
      ...(query.work_arrangement ? { work_arrangement: query.work_arrangement } : {}),
      ...(query.compensation_type ? { compensation_type: query.compensation_type } : {}),
      ...(query.field_of_interest ? { field_of_interest: query.field_of_interest } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.opportunities.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ deadline: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        select: opportunitySelect,
      }),
      this.prisma.opportunities.count({ where }),
    ])
    return { data, total }
  }

  findPublished(id) {
    return this.prisma.opportunities.findFirst({
      where: { id, publication_status: 'published' },
      select: opportunitySelect,
    })
  }

  async listAdmin(query) {
    const where = {
      ...(query.publication_status ? { publication_status: query.publication_status } : {}),
      ...(query.opportunity_type ? { opportunity_type: query.opportunity_type } : {}),
      ...(query.location_scope ? { location_scope: query.location_scope } : {}),
      ...(query.work_arrangement ? { work_arrangement: query.work_arrangement } : {}),
      ...(query.compensation_type ? { compensation_type: query.compensation_type } : {}),
      ...(query.field_of_interest ? { field_of_interest: query.field_of_interest } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.opportunities.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ deadline: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        select: opportunitySelect,
      }),
      this.prisma.opportunities.count({ where }),
    ])
    return { data, total }
  }

  createOpportunity(data) {
    return this.prisma.opportunities.create({ data, select: opportunitySelect })
  }

  updateOpportunity(id, data) {
    return this.prisma.opportunities.update({
      where: { id },
      data,
      select: opportunitySelect,
    })
  }

  submitApplication(userId, data) {
    return this.prisma.$transaction(async (transaction) => {
      const opportunity = await transaction.opportunities.findFirst({
        where: { id: data.opportunity_id, publication_status: 'published' },
        select: { id: true },
      })
      if (!opportunity) return null
      return transaction.opportunityApplications.create({
        data: { ...data, user_id: userId },
        select: applicationSelect,
      })
    }, { isolationLevel: 'Serializable' })
  }

  async listApplications(userId, isAdmin, query) {
    const where = {
      ...(isAdmin ? {} : { user_id: userId }),
      ...(query.status ? { status: query.status } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.opportunityApplications.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        select: applicationSelect,
      }),
      this.prisma.opportunityApplications.count({ where }),
    ])
    return { data, total }
  }

  findApplication(userId, isAdmin, id) {
    return this.prisma.opportunityApplications.findFirst({
      where: { id, ...(isAdmin ? {} : { user_id: userId }) },
      select: applicationSelect,
    })
  }

  updateApplicationStatus(id, expectedStatus, status) {
    return this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.opportunityApplications.updateMany({
        where: { id, status: expectedStatus },
        data: { status },
      })
      if (!updated.count) return null
      return transaction.opportunityApplications.findUnique({
        where: { id },
        select: applicationSelect,
      })
    }, { isolationLevel: 'Serializable' })
  }

  async listBookmarks(userId, query) {
    const where = { user_id: userId }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.opportunityBookmarks.findMany({
        where,
        ...paginationWindow(query),
        orderBy: [{ created_at: 'desc' }, { opportunity_id: 'asc' }],
        select: {
          user_id: true,
          opportunity_id: true,
          created_at: true,
          opportunity: { select: opportunitySelect },
        },
      }),
      this.prisma.opportunityBookmarks.count({ where }),
    ])
    return { data, total }
  }

  addBookmark(userId, opportunityId) {
    return this.prisma.$transaction(async (transaction) => {
      const opportunity = await transaction.opportunities.findFirst({
        where: { id: opportunityId, publication_status: 'published' },
        select: { id: true },
      })
      if (!opportunity) return null
      return transaction.opportunityBookmarks.create({
        data: { user_id: userId, opportunity_id: opportunityId },
        select: { user_id: true, opportunity_id: true, created_at: true },
      })
    }, { isolationLevel: 'Serializable' })
  }

  removeBookmark(userId, opportunityId) {
    return this.prisma.opportunityBookmarks.deleteMany({
      where: { user_id: userId, opportunity_id: opportunityId },
    })
  }
}
