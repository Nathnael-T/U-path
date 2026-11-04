import { paginationWindow } from '../../utils/pagination.js'

function invalidAttempt(message) {
  const error = new Error(message)
  error.status = 400
  return error
}

export default class PracticeRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  submitAttempt(userId, { subject, answers }) {
    return this.prisma.$transaction(async (transaction) => {
      const questions = await transaction.practiceQuestionContent.findMany({
        where: { subject, status: 'published' },
        select: {
          question_id: true,
          question_key: { select: { subject: true, correct_option: true } },
        },
      })

      if (questions.length < 1 || questions.length > 100) {
        throw invalidAttempt('This section does not have a valid published question set.')
      }
      if (answers.length !== questions.length) {
        throw invalidAttempt('A completed practice set must include every published question.')
      }

      const answerMap = new Map()
      for (const answer of answers) {
        if (answerMap.has(answer.question_id)) {
          throw invalidAttempt('Each question must appear exactly once.')
        }
        answerMap.set(answer.question_id, answer.choice)
      }

      const questionMap = new Map(questions.map((question) => [question.question_id, question]))
      if (answerMap.size !== questions.length
        || [...answerMap.keys()].some((questionId) => !questionMap.has(questionId))) {
        throw invalidAttempt('An answer references a question that is not published in this section.')
      }

      const correctCount = questions.reduce((count, question) => (
        count + Number(
          question.question_key?.subject === subject
          && question.question_key.correct_option === answerMap.get(question.question_id),
        )
      ), 0)
      const attempt = await transaction.practiceAttempts.create({
        data: {
          user_id: userId,
          subject,
          question_count: questions.length,
          answered_count: questions.length,
          correct_count: correctCount,
        },
        select: {
          id: true,
          subject: true,
          question_count: true,
          answered_count: true,
          correct_count: true,
          completed_at: true,
        },
      })
      return attempt
    }, { isolationLevel: 'Serializable' })
  }

  async listAttempts(userId, { subject, page, limit }) {
    const where = {
      user_id: userId,
      ...(subject ? { subject } : {}),
    }
    const [data, total] = await this.prisma.$transaction([
      this.prisma.practiceAttempts.findMany({
        where,
        ...paginationWindow({ page, limit }),
        orderBy: [{ completed_at: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          user_id: true,
          subject: true,
          question_count: true,
          answered_count: true,
          correct_count: true,
          completed_at: true,
        },
      }),
      this.prisma.practiceAttempts.count({ where }),
    ])
    return { data, total }
  }

  findAttempt(userId, id) {
    return this.prisma.practiceAttempts.findFirst({
      where: { id, user_id: userId },
      select: {
        id: true,
        user_id: true,
        subject: true,
        question_count: true,
        answered_count: true,
        correct_count: true,
        completed_at: true,
      },
    })
  }
}
