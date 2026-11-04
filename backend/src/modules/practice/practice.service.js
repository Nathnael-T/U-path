import { paginatedResponse } from '../../utils/pagination.js'

export default class PracticeService {
  constructor(repository) {
    this.repository = repository
  }

  submitAttempt(userId, data) {
    return this.repository.submitAttempt(userId, data)
  }

  async listAttempts(user, query) {
    const result = await this.repository.listAttempts(user.id, query)
    return paginatedResponse(result.data, result.total, query)
  }

  getAttempt(user, id) {
    return this.repository.findAttempt(user.id, id)
  }
}
