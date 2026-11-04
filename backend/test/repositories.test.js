import assert from 'node:assert/strict'
import test from 'node:test'
import EssaysRepository from '../src/modules/essays/essays.repository.js'
import LearningRepository from '../src/modules/learning/learning.repository.js'
import OpportunitiesRepository from '../src/modules/opportunities/opportunities.repository.js'
import PracticeRepository from '../src/modules/practice/practice.repository.js'

test('learning repository limits student answer visibility to the reveal operation', async () => {
  const calls = []
  const prisma = {
    practiceQuestionContent: {
      findFirst(args) {
        calls.push(args)
        return Promise.resolve(null)
      },
    },
  }
  const repository = new LearningRepository(prisma)
  await repository.findPublishedQuestion('question-1')
  assert.deepEqual(calls[0].where, { question_id: 'question-1', status: 'published' })
  assert.equal('question_key' in calls[0].select, false)

  await repository.revealAnswer('question-1', 'A', 'en')
  assert.deepEqual(calls[1].where, { question_id: 'question-1', status: 'published' })
  assert.ok(calls[1].select.question_key.select.correct_option)
})

test('essay repository only selects published records for public reads', async () => {
  let where
  const prisma = {
    essayExamples: {
      findFirst(args) {
        where = args.where
        return Promise.resolve(null)
      },
    },
  }
  await new EssaysRepository(prisma).findPublished('example')
  assert.deepEqual(where, { id: 'example', status: 'published' })
})

test('practice attempt repository scopes non-admin reads to the authenticated user', async () => {
  let where
  const prisma = {
    practiceAttempts: {
      findFirst(args) {
        where = args.where
        return Promise.resolve(null)
      },
    },
  }
  await new PracticeRepository(prisma).findAttempt(
    'student-id',
    '00000000-0000-4000-8000-000000000001',
  )
  assert.deepEqual(where, {
    id: '00000000-0000-4000-8000-000000000001',
    user_id: 'student-id',
  })
})

test('application repository scopes non-admin lookups to their owner', async () => {
  let where
  const prisma = {
    opportunityApplications: {
      findFirst(args) {
        where = args.where
        return Promise.resolve(null)
      },
    },
  }
  await new OpportunitiesRepository(prisma).findApplication(
    'student-id',
    false,
    'application-id',
  )
  assert.deepEqual(where, { id: 'application-id', user_id: 'student-id' })
})

test('bookmark writes use the composite owner key and surface duplicate constraints', async () => {
  let where
  const duplicate = Object.assign(new Error('duplicate'), { code: 'P2002' })
  const prisma = {
    async $transaction(callback) {
      return callback({
        opportunities: {
          async findFirst() { return { id: 'opportunity-id' } },
        },
        opportunityBookmarks: {
          async create({ data }) {
            assert.deepEqual(data, { user_id: 'student-id', opportunity_id: 'opportunity-id' })
            throw duplicate
          },
        },
      })
    },
    opportunityBookmarks: {
      deleteMany(args) {
        where = args.where
        return Promise.resolve({ count: 1 })
      },
    },
  }
  const repository = new OpportunitiesRepository(prisma)
  await assert.rejects(repository.addBookmark('student-id', 'opportunity-id'), { code: 'P2002' })
  await repository.removeBookmark('student-id', 'opportunity-id')
  assert.deepEqual(where, { user_id: 'student-id', opportunity_id: 'opportunity-id' })
})
