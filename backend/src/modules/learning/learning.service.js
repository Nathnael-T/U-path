import { paginatedResponse } from '../../utils/pagination.js'

function localizedValue(value, locale) {
  return value?.[locale] ?? value?.en ?? null
}

export default class LearningService {
  constructor(repository) {
    this.repository = repository
  }

  async listQuestions(query) {
    const result = await this.repository.listPublishedQuestions(query)
    return paginatedResponse(
      result.data.map((record) => ({
        question_id: record.question_id,
        subject: record.subject,
        category: localizedValue(record.category_by_locale, query.locale),
        question: localizedValue(record.question_by_locale, query.locale),
        choices: localizedValue(record.choices_by_locale, query.locale),
      })),
      result.total,
      query,
    )
  }

  async getQuestion(questionId, locale) {
    const record = await this.repository.findPublishedQuestion(questionId)
    if (!record) return null
    return {
      question_id: record.question_id,
      subject: record.subject,
      category: localizedValue(record.category_by_locale, locale),
      question: localizedValue(record.question_by_locale, locale),
      choices: localizedValue(record.choices_by_locale, locale),
    }
  }

  revealAnswer(questionId, choice, locale) {
    return this.repository.revealAnswer(questionId, choice, locale)
  }

  async listAdminQuestions(query) {
    const result = await this.repository.listAdminQuestions(query)
    return paginatedResponse(
      result.data.map((record) => ({
        ...record,
        correct_option: record.question_key?.correct_option ?? null,
        explanation_by_locale: record.question_key?.explanation_by_locale ?? {},
      })),
      result.total,
      query,
    )
  }

  saveQuestion(data, userId) {
    return this.repository.saveQuestion(data, userId)
  }

  async archiveQuestion(questionId, userId) {
    return this.repository.archiveQuestion(questionId, userId)
  }
}
