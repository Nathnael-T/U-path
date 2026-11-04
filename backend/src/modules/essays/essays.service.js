import { paginatedResponse } from '../../utils/pagination.js'
import { validateEssayState } from './essays.validation.js'

function badRequest(message) {
  const error = new Error(message)
  error.status = 400
  return error
}

export default class EssaysService {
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

  async create(data, userId) {
    const issues = validateEssayState(data)
    if (issues.length) throw badRequest(issues[0].message)
    return this.repository.create(data, userId)
  }

  async update(id, changes, userId) {
    const existing = await this.repository.findById(id)
    if (!existing) return null
    const next = { ...existing, ...changes }
    const issues = validateEssayState(next)
    if (issues.length) throw badRequest(issues[0].message)
    return this.repository.update(id, changes, userId)
  }

  delete(id) {
    return this.repository.delete(id)
  }
}
