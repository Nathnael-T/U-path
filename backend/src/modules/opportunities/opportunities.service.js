import { paginatedResponse } from '../../utils/pagination.js'

function applicationTransitionAllowed(from, to) {
  const transitions = {
    new: ['new', 'under_review', 'accepted', 'rejected'],
    under_review: ['under_review', 'accepted', 'rejected'],
    accepted: ['accepted'],
    rejected: ['rejected'],
  }
  return transitions[from]?.includes(to) ?? false
}

function forbidden(message) {
  const error = new Error(message)
  error.status = 403
  return error
}

function conflict(message) {
  const error = new Error(message)
  error.status = 409
  return error
}

export default class OpportunitiesService {
  constructor(repository) {
    this.repository = repository
  }

  async listPublished(query) {
    const result = await this.repository.listPublished(query)
    return paginatedResponse(result.data, result.total, query)
  }

  getPublished(id) {
    return this.repository.findPublished(id)
  }

  async listAdmin(query) {
    const result = await this.repository.listAdmin(query)
    return paginatedResponse(result.data, result.total, query)
  }

  createOpportunity(data) {
    return this.repository.createOpportunity(data)
  }

  updateOpportunity(id, data) {
    return this.repository.updateOpportunity(id, data)
  }

  submitApplication(user, data) {
    return this.repository.submitApplication(user.id, data)
  }

  async listApplications(user, query) {
    const result = await this.repository.listApplications(
      user.id,
      user.roles.includes('admin'),
      query,
    )
    return paginatedResponse(result.data, result.total, query)
  }

  getApplication(user, id) {
    return this.repository.findApplication(user.id, user.roles.includes('admin'), id)
  }

  async updateApplicationStatus(id, status) {
    const application = await this.repository.findApplication(null, true, id)
    if (!application) return null
    if (!applicationTransitionAllowed(application.status, status)) {
      throw conflict('Invalid application status transition.')
    }
    if (application.status === status) return application
    const updated = await this.repository.updateApplicationStatus(id, application.status, status)
    if (!updated) throw conflict('The application status changed concurrently.')
    return updated
  }

  async listBookmarks(user, query) {
    if (user.roles.includes('admin')) throw forbidden('Administrators cannot manage opportunity bookmarks.')
    const result = await this.repository.listBookmarks(user.id, query)
    return paginatedResponse(result.data, result.total, query)
  }

  async addBookmark(user, opportunityId) {
    if (user.roles.includes('admin')) throw forbidden('Administrators cannot manage opportunity bookmarks.')
    return this.repository.addBookmark(user.id, opportunityId)
  }

  async removeBookmark(user, opportunityId) {
    if (user.roles.includes('admin')) throw forbidden('Administrators cannot manage opportunity bookmarks.')
    const result = await this.repository.removeBookmark(user.id, opportunityId)
    return result.count > 0
  }
}
