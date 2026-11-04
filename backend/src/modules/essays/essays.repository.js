import { paginationWindow } from '../../utils/pagination.js'

const publicFields = {
  id: true,
  sort_order: true,
  content_by_locale: true,
  status: true,
  created_at: true,
  updated_at: true,
}

export default class EssaysRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async listPublished({ page, limit }) {
    const where = { status: 'published' }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.essayExamples.findMany({
        where,
        ...paginationWindow({ page, limit }),
        orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }],
        select: publicFields,
      }),
      this.prisma.essayExamples.count({ where }),
    ])
    return { data, total }
  }

  findPublished(id) {
    return this.prisma.essayExamples.findFirst({
      where: { id, status: 'published' },
      select: publicFields,
    })
  }

  async listAdmin({ page, limit, status }) {
    const where = status ? { status } : {}
    const [data, total] = await this.prisma.$transaction([
      this.prisma.essayExamples.findMany({
        where,
        ...paginationWindow({ page, limit }),
        orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }],
        select: publicFields,
      }),
      this.prisma.essayExamples.count({ where }),
    ])
    return { data, total }
  }

  findById(id) {
    return this.prisma.essayExamples.findUnique({ where: { id }, select: publicFields })
  }

  create(data, userId) {
    return this.prisma.essayExamples.create({
      data: { ...data, created_by: userId, updated_by: userId },
      select: publicFields,
    })
  }

  update(id, data, userId) {
    return this.prisma.essayExamples.update({
      where: { id },
      data: { ...data, updated_by: userId },
      select: publicFields,
    })
  }

  delete(id) {
    return this.prisma.essayExamples.delete({ where: { id } })
  }
}
