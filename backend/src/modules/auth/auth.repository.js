export default class AuthRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  findUserByNormalizedEmail(normalizedEmail) {
    return this.prisma.appUsers.findUnique({
      where: { normalized_email: normalizedEmail },
      include: { roles: { select: { role: true } } },
    })
  }

  createUserWithStudentRole(data) {
    return this.prisma.$transaction(async (transaction) => {
      const user = await transaction.appUsers.create({ data })
      await transaction.profiles.create({ data: { id: user.id } })
      await transaction.userRoles.create({
        data: { user_id: user.id, role: 'student' },
      })

      return transaction.appUsers.findUnique({
        where: { id: user.id },
        include: { roles: { select: { role: true } } },
      })
    })
  }

  createSession(data) {
    return this.prisma.authSessions.create({ data })
  }

  findSessionByTokenHash(tokenHash) {
    return this.prisma.authSessions.findUnique({
      where: { token_hash: tokenHash },
      include: {
        user: { include: { roles: { select: { role: true } } } },
      },
    })
  }

  touchSession(sessionId, olderThan, lastActivityAt) {
    return this.prisma.authSessions.updateMany({
      where: {
        id: sessionId,
        revoked_at: null,
        expires_at: { gt: lastActivityAt },
        last_activity_at: { lt: olderThan },
      },
      data: { last_activity_at: lastActivityAt },
    })
  }

  revokeSessionByTokenHash(tokenHash, revokedAt) {
    return this.prisma.authSessions.updateMany({
      where: { token_hash: tokenHash, revoked_at: null },
      data: { revoked_at: revokedAt },
    })
  }
}
