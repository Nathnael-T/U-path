import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhase4App, authenticatedHeaders, withServer } from '../test-support/phase4.helpers.js'

test('public learning responses omit answer keys and unpublished items are not exposed', async () => {
  const saved = []
  const services = {
    learning: {
      async listQuestions(query) {
        assert.equal(query.subject, 'math')
        return {
          data: [{
            question_id: 'math-01',
            subject: 'math',
            category: 'Algebra',
            question: 'Solve for x.',
            choices: { A: '1', B: '2', C: '3', D: '4' },
          }],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }
      },
      async getQuestion(id) {
        return id === 'unpublished' ? null : { question_id: id, subject: 'math', question: 'Visible' }
      },
      async revealAnswer() {
        return { is_correct: false, correct_option: 'B', explanation: 'Reasoning.' }
      },
      async listAdminQuestions() {
        return { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } }
      },
      async saveQuestion(data, userId) {
        saved.push({ data, userId })
        return data.question_id || 'q-created'
      },
      async archiveQuestion() {
        return true
      },
    },
  }
  const app = createPhase4App(services)

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/learning/questions?subject=math`)
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.data[0].question_id, 'math-01')
    assert.equal('correct_option' in payload.data[0], false)

    const hidden = await fetch(`${url}/api/learning/questions/unpublished`)
    assert.equal(hidden.status, 404)

    const forbidden = await fetch(`${url}/api/learning/admin/questions`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(forbidden.status, 403)

    const body = {
      subject: 'math',
      category_by_locale: Object.fromEntries(['en', 'am', 'fr', 'es', 'ar'].map((locale) => [locale, 'Algebra'])),
      question_by_locale: Object.fromEntries(['en', 'am', 'fr', 'es', 'ar'].map((locale) => [locale, 'Solve x.'])),
      choices_by_locale: Object.fromEntries(['en', 'am', 'fr', 'es', 'ar'].map((locale) => [locale, { A: '1', B: '2', C: '3', D: '4' }])),
      explanation_by_locale: Object.fromEntries(['en', 'am', 'fr', 'es', 'ar'].map((locale) => [locale, 'Because.'])),
      correct_option: 'B',
      status: 'draft',
    }
    const created = await fetch(`${url}/api/learning/admin/questions`, {
      method: 'POST',
      headers: authenticatedHeaders('admin', true),
      body: JSON.stringify(body),
    })
    assert.equal(created.status, 201)
    assert.equal(saved[0].userId, 'admin-id')
  })
})

test('answer reveal accepts only the choice and locale fields', async () => {
  const app = createPhase4App({
    learning: {
      async listQuestions() { return { data: [], pagination: {} } },
      async getQuestion() { return null },
      async revealAnswer() { return { is_correct: true, correct_option: 'A', explanation: 'Reason.' } },
      async listAdminQuestions() { return { data: [], pagination: {} } },
      async saveQuestion() { return 'id' },
      async archiveQuestion() { return true },
    },
  })

  await withServer(app, async (url) => {
    const invalid = await fetch(`${url}/api/learning/questions/id/answer`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({ choice: 'A', user_id: 'spoofed' }),
    })
    assert.equal(invalid.status, 400)
  })
})
