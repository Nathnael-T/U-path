import assert from 'node:assert/strict'
import test from 'node:test'
import PracticeRepository from '../src/modules/practice/practice.repository.js'
import { createPhase4App, authenticatedHeaders, withServer } from '../test-support/phase4.helpers.js'

function createMemoryRepository() {
  const questions = [
    { question_id: 'rw-01', subject: 'reading-writing', status: 'published', question_key: { subject: 'reading-writing', correct_option: 'B' } },
    { question_id: 'rw-02', subject: 'reading-writing', status: 'published', question_key: { subject: 'reading-writing', correct_option: 'C' } },
    { question_id: 'rw-draft', subject: 'reading-writing', status: 'draft', question_key: { subject: 'reading-writing', correct_option: 'A' } },
  ]
  const attempts = []
  const transaction = {
    practiceQuestionContent: {
      async findMany({ where }) {
        return questions.filter((question) => (
          question.subject === where.subject && question.status === where.status
        ))
      },
    },
    practiceAttempts: {
      async create({ data }) {
        const attempt = { id: `attempt-${attempts.length + 1}`, ...data, completed_at: new Date() }
        attempts.push(attempt)
        return attempt
      },
    },
  }
  return {
    attempts,
    repository: new PracticeRepository({
      async $transaction(callback, options) {
        assert.equal(options.isolationLevel, 'Serializable')
        return callback(transaction)
      },
    }),
  }
}

test('attempt submission scores the complete published set and derives its owner', async () => {
  const { attempts, repository } = createMemoryRepository()
  const result = await repository.submitAttempt('student-id', {
    subject: 'reading-writing',
    answers: [
      { question_id: 'rw-01', choice: 'B' },
      { question_id: 'rw-02', choice: 'A' },
    ],
  })

  assert.equal(result.user_id, 'student-id')
  assert.equal(result.question_count, 2)
  assert.equal(result.answered_count, 2)
  assert.equal(result.correct_count, 1)
  assert.equal(attempts.length, 1)
})

test('attempt submission rejects missing, duplicate, and unpublished question references', async () => {
  const { repository } = createMemoryRepository()
  const cases = [
    [{ question_id: 'rw-01', choice: 'B' }],
    [
      { question_id: 'rw-01', choice: 'B' },
      { question_id: 'rw-01', choice: 'C' },
    ],
    [
      { question_id: 'rw-01', choice: 'B' },
      { question_id: 'rw-draft', choice: 'A' },
    ],
  ]

  for (const answers of cases) {
    await assert.rejects(
      repository.submitAttempt('student-id', { subject: 'reading-writing', answers }),
      { status: 400 },
    )
  }
})

test('attempt routes derive identity from the session and reject client-supplied user IDs', async () => {
  const calls = []
  const app = createPhase4App({
    practice: {
      async submitAttempt(userId, body) {
        calls.push({ userId, body })
        return { id: 'attempt-id', user_id: userId, correct_count: 1 }
      },
      async listAttempts(user, query) {
        calls.push({ user, query })
        return { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } }
      },
      async getAttempt(user, id) {
        calls.push({ user, id })
        return null
      },
    },
  })

  await withServer(app, async (url) => {
    const invalid = await fetch(`${url}/api/practice/attempts`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({
        subject: 'math',
        user_id: 'victim-id',
        answers: [{ question_id: 'math-01', choice: 'A' }],
      }),
    })
    assert.equal(invalid.status, 400)
    assert.equal(calls.length, 0)

    const created = await fetch(`${url}/api/practice/attempts`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({
        subject: 'math',
        answers: [{ question_id: 'math-01', choice: 'A' }],
      }),
    })
    assert.equal(created.status, 201)
    assert.equal(calls[0].userId, 'student-id')

    const missing = await fetch(`${url}/api/practice/attempts/00000000-0000-4000-8000-000000000001`, {
      headers: authenticatedHeaders(),
    })
    assert.equal(missing.status, 404)
    assert.equal(calls[1].user.id, 'student-id')
  })
})
