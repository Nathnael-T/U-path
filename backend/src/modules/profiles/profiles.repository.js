export default class ProfilesRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  findByUserId(userId) {
    return this.prisma.profiles.findUnique({
      where: { id: userId },
      select: {
        id: true,
        display_name: true,
        created_at: true,
        updated_at: true,
      },
    })
  }

  updateByUserId(userId, data) {
    return this.prisma.profiles.update({
      where: { id: userId },
      data,
      select: {
        id: true,
        display_name: true,
        created_at: true,
        updated_at: true,
      },
    })
  }
}
