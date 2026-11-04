import { randomUUID } from 'node:crypto'
import { paginationWindow } from '../../utils/pagination.js'

export default class LearningRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async listPublishedQuestions({ subject, page, limit }) {
    const where = { status: 'published', ...(subject ? { subject } : {}) }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.practiceQuestionContent.findMany({
        where,
        ...paginationWindow({ page, limit }),
        orderBy: [{ subject: 'asc' }, { question_id: 'asc' }],
        select: {
          question_id: true,
          subject: true,
          category_by_locale: true,
          question_by_locale: true,
          choices_by_locale: true,
        },
      }),
      this.prisma.practiceQuestionContent.count({ where }),
    ])
    return { data, total }
  }

  findPublishedQuestion(questionId) {
    return this.prisma.practiceQuestionContent.findFirst({
      where: { question_id: questionId, status: 'published' },
      select: {
        question_id: true,
        subject: true,
        category_by_locale: true,
        question_by_locale: true,
        choices_by_locale: true,
      },
    })
  }

  async revealAnswer(questionId, choice, locale) {
    const content = await this.prisma.practiceQuestionContent.findFirst({
      where: { question_id: questionId, status: 'published' },
      select: { question_key: { select: { correct_option: true, explanation_by_locale: true } } },
    })
    if (!content?.question_key) return null

    const explanationByLocale = content.question_key.explanation_by_locale
    return {
      is_correct: content.question_key.correct_option === choice,
      correct_option: content.question_key.correct_option,
      explanation: explanationByLocale?.[locale] ?? explanationByLocale?.en ?? null,
    }
  }

  async listAdminQuestions({ subject, page, limit }) {
    const where = subject ? { subject } : {}
    const [data, total] = await this.prisma.$transaction([
      this.prisma.practiceQuestionContent.findMany({
        where,
        ...paginationWindow({ page, limit }),
        orderBy: [{ subject: 'asc' }, { question_id: 'asc' }],
        select: {
          question_id: true,
          subject: true,
          category_by_locale: true,
          question_by_locale: true,
          choices_by_locale: true,
          status: true,
          created_at: true,
          updated_at: true,
          question_key: {
            select: { correct_option: true, explanation_by_locale: true },
          },
        },
      }),
      this.prisma.practiceQuestionContent.count({ where }),
    ])
    return { data, total }
  }

  saveQuestion(data, userId) {
    return this.prisma.$transaction(async (transaction) => {
      const questionId = data.question_id || `q-${randomUUID()}`
      const existingKey = await transaction.practiceQuestionKeys.findUnique({
        where: { question_id: questionId },
        select: { subject: true },
      })
      if (existingKey && existingKey.subject !== data.subject) {
        const error = new Error('An existing question cannot be moved to another SAT section.')
        error.status = 409
        throw error
      }

      const existingContent = await transaction.practiceQuestionContent.findUnique({
        where: { question_id: questionId },
        select: { status: true },
      })
      if (data.status === 'published' && existingContent?.status !== 'published') {
        const publishedCount = await transaction.practiceQuestionContent.count({
          where: { subject: data.subject, status: 'published' },
        })
        if (publishedCount >= 100) {
          const error = new Error('A section can have at most 100 published questions.')
          error.status = 409
          throw error
        }
      }

      await transaction.practiceQuestionKeys.upsert({
        where: { question_id: questionId },
        create: {
          question_id: questionId,
          subject: data.subject,
          correct_option: data.correct_option,
          explanation_by_locale: data.explanation_by_locale,
        },
        update: {
          correct_option: data.correct_option,
          explanation_by_locale: data.explanation_by_locale,
        },
      })
      await transaction.practiceQuestionContent.upsert({
        where: { question_id: questionId },
        create: {
          question_id: questionId,
          subject: data.subject,
          category_by_locale: data.category_by_locale,
          question_by_locale: data.question_by_locale,
          choices_by_locale: data.choices_by_locale,
          status: data.status,
          created_by: userId,
          updated_by: userId,
        },
        update: {
          category_by_locale: data.category_by_locale,
          question_by_locale: data.question_by_locale,
          choices_by_locale: data.choices_by_locale,
          status: data.status,
          updated_by: userId,
        },
      })
      return questionId
    }, { isolationLevel: 'Serializable' })
  }

  async archiveQuestion(questionId, userId) {
    const result = await this.prisma.practiceQuestionContent.updateMany({
      where: { question_id: questionId },
      data: { status: 'archived', updated_by: userId },
    })
    return result.count > 0
  }
}
