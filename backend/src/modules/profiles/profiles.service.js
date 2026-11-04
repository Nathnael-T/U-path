export default class ProfilesService {
  constructor(repository) {
    this.repository = repository
  }

  async getOwnProfile(userId) {
    return this.repository.findByUserId(userId)
  }

  async updateOwnProfile(userId, data) {
    return this.repository.updateByUserId(userId, data)
  }
}
