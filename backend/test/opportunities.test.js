import assert from 'node:assert/strict'
import test from 'node:test'
import OpportunitiesService from '../src/modules/opportunities/opportunities.service.js'
import OpportunitiesRepository from '../src/modules/opportunities/opportunities.repository.js'
import { createPhase4App, authenticatedHeaders, withServer } from '../test-support/phase4.helpers.js'

test('application status transition rules preserve terminal decisions', async () => {
  const application = { id: 'app-id', status: 'accepted' }
  const repository = {
    async findApplication() { return application },
    async updateApplicationStatus() { throw new Error('terminal status must not be updated') },
  }
  const service = new OpportunitiesService(repository)
  await assert.rejects(service.updateApplicationStatus('app-id', 'rejected'), { status: 409 })
  assert.equal(await service.updateApplicationStatus('app-id', 'accepted'), application)
})

test('published opportunity repository filters status and applies metadata filters', async () => {
  let query
  const prisma = {
    opportunities: {
      findMany(args) {
        query = args
        return Promise.resolve([])
      },
      count() {
        return Promise.resolve(0)
      },
    },
    async $transaction(promises) {
      return Promise.all(promises)
    },
  }
  const repository = new OpportunitiesRepository(prisma)
  await repository.listPublished({
    page: 2,
    limit: 5,
    opportunity_type: 'internship',
    location_scope: 'remote',
  })
  assert.equal(query.where.publication_status, 'published')
  assert.equal(query.where.opportunity_type, 'internship')
  assert.equal(query.where.location_scope, 'remote')
  assert.equal(query.skip, 5)
})

test('applications and bookmarks enforce session ownership, duplicate errors, and admin rules', async () => {
  const calls = []
  const duplicateError = Object.assign(new Error('database detail'), { code: 'P2002' })
  const opportunityService = new OpportunitiesService({
    async listPublished(query) { return { data: [], total: 0 } },
    async findPublished() { return null },
    async listAdmin() { return { data: [], total: 0 } },
    async createOpportunity(data) { return data },
    async updateOpportunity(id, data) { return { id, ...data } },
    async submitApplication(userId, data) {
      calls.push({ userId, data })
      throw duplicateError
    },
    async listApplications(userId, isAdmin, query) {
      calls.push({ userId, isAdmin, query })
      return { data: [], total: 0 }
    },
    async findApplication(userId, isAdmin, id) {
      calls.push({ userId, isAdmin, id })
      return null
    },
    async updateApplicationStatus() { return null },
    async listBookmarks(userId, query) {
      calls.push({ userId, query })
      return { data: [], total: 0 }
    },
    async addBookmark(userId, opportunityId) {
      calls.push({ userId, opportunityId })
      return { user_id: userId, opportunity_id: opportunityId }
    },
    async removeBookmark(userId, opportunityId) {
      calls.push({ userId, opportunityId })
      return { count: 1 }
    },
  })
  const app = createPhase4App({ opportunities: opportunityService })

  await withServer(app, async (url) => {
    const publishedList = await fetch(`${url}/api/opportunities`)
    assert.equal(publishedList.status, 200)

    const hiddenOpportunity = await fetch(`${url}/api/opportunities/00000000-0000-4000-8000-000000000001`)
    assert.equal(hiddenOpportunity.status, 404)

    const application = await fetch(`${url}/api/opportunities/applications`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({
        opportunity_id: '00000000-0000-4000-8000-000000000001',
        user_id: 'other-user',
        grade_level: '11',
        motivation: 'I want to take part in this learning opportunity.',
        availability: 'Weekends',
        responses: {},
      }),
    })
    assert.equal(application.status, 400)
    assert.equal(calls.length, 0)

    const duplicate = await fetch(`${url}/api/opportunities/applications`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({
        opportunity_id: '00000000-0000-4000-8000-000000000001',
        grade_level: '11',
        motivation: 'I want to take part in this learning opportunity.',
        availability: 'Weekends',
        responses: {},
      }),
    })
    assert.equal(duplicate.status, 409)
    assert.equal((await duplicate.json()).error, 'Resource conflict.')
    assert.equal(calls[0].userId, 'student-id')
    assert.equal(calls[0].data.user_id, undefined)

    const ownApplications = await fetch(`${url}/api/opportunities/applications`, {
      headers: authenticatedHeaders('consultant'),
    })
    assert.equal(ownApplications.status, 200)
    assert.equal(calls[1].userId, 'consultant-id')
    assert.equal(calls[1].isAdmin, false)

    const otherApplication = await fetch(`${url}/api/opportunities/applications/00000000-0000-4000-8000-000000000001`, {
      headers: authenticatedHeaders(),
    })
    assert.equal(otherApplication.status, 404)
    assert.equal(calls[2].userId, 'student-id')
    assert.equal(calls[2].isAdmin, false)

    const ownBookmark = await fetch(`${url}/api/opportunities/bookmarks`, {
      headers: authenticatedHeaders(),
    })
    assert.equal(ownBookmark.status, 200)
    assert.equal(calls[3].userId, 'student-id')

    const addBookmark = await fetch(`${url}/api/opportunities/bookmarks/00000000-0000-4000-8000-000000000001`, {
      method: 'POST',
      headers: authenticatedHeaders(),
    })
    assert.equal(addBookmark.status, 201)
    assert.equal(calls[4].userId, 'student-id')

    const removeBookmark = await fetch(`${url}/api/opportunities/bookmarks/00000000-0000-4000-8000-000000000001`, {
      method: 'DELETE',
      headers: authenticatedHeaders(),
    })
    assert.equal(removeBookmark.status, 204)
    assert.equal(calls[5].userId, 'student-id')

    const adminBookmark = await fetch(`${url}/api/opportunities/bookmarks`, {
      headers: authenticatedHeaders('admin'),
    })
    assert.equal(adminBookmark.status, 403)
    assert.equal(calls.length, 6)
  })
})

test('only administrators manage opportunities and only admins change application status', async () => {
  const app = createPhase4App({
    opportunities: {
      async listPublished() { return { data: [], pagination: {} } },
      async getPublished() { return null },
      async listAdmin() { return { data: [], pagination: {} } },
      async createOpportunity(data) { return data },
      async updateOpportunity(id, data) { return { id, ...data } },
      async submitApplication() { return null },
      async listApplications() { return { data: [], pagination: {} } },
      async getApplication() { return null },
      async updateApplicationStatus(id, status) { return { id, status } },
      async listBookmarks() { return { data: [], pagination: {} } },
      async addBookmark() { return null },
      async removeBookmark() { return false },
    },
  })

  await withServer(app, async (url) => {
    const denied = await fetch(`${url}/api/opportunities`, {
      method: 'POST',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({
        title: 'Valid title',
        organization: 'Organization',
        summary: 'This is a sufficiently long opportunity summary.',
        eligibility: 'Students can apply to this program.',
        official_url: 'https://example.test',
      }),
    })
    assert.equal(denied.status, 403)

    const statusChange = await fetch(`${url}/api/opportunities/applications/00000000-0000-4000-8000-000000000001/status`, {
      method: 'PATCH',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({ status: 'accepted' }),
    })
    assert.equal(statusChange.status, 403)

    const adminStatusChange = await fetch(`${url}/api/opportunities/applications/00000000-0000-4000-8000-000000000001/status`, {
      method: 'PATCH',
      headers: authenticatedHeaders('admin', true),
      body: JSON.stringify({ status: 'accepted' }),
    })
    assert.equal(adminStatusChange.status, 200)
  })
})
