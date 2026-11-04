import assert from 'node:assert/strict'
import test from 'node:test'
import EssaysService from '../src/modules/essays/essays.service.js'
import { validateEssayState } from '../src/modules/essays/essays.validation.js'
import { createPhase4App, authenticatedHeaders, withServer } from '../test-support/phase4.helpers.js'

function essayContent() {
  return Object.fromEntries(['en', 'am', 'fr', 'es', 'ar'].map((locale) => [locale, {
    title: `Title ${locale}`,
    topic: `Topic ${locale}`,
    essay: ['Paragraph'],
    analysis: {
      centralIdea: 'Idea',
      structure: 'Structure',
      details: 'Details',
      reflection: 'Reflection',
    },
    lessons: ['Lesson'],
    limitation: 'Limitation',
  }]))
}

test('published essay validation requires complete content in supported locales', () => {
  const content_by_locale = essayContent()
  assert.deepEqual(validateEssayState({
    content_by_locale,
    status: 'published',
  }), [])

  delete content_by_locale.fr
  assert.ok(validateEssayState({
    content_by_locale,
    status: 'published',
  }).some((issue) => issue.path.includes('fr')))
})

test('essay service validates merged state before publishing an existing draft', async () => {
  const existing = {
    id: 'essay-1',
    sort_order: 0,
    content_by_locale: { en: essayContent().en },
    status: 'draft',
  }
  const repository = {
    async findById() { return existing },
    async update(_id, data) { return data },
  }
  const service = new EssaysService(repository)
  await assert.rejects(service.update('essay-1', { status: 'published' }), { status: 400 })
})

test('essay routes hide unpublished records and restrict management to admins', async () => {
  const created = []
  const app = createPhase4App({
    essays: {
      async listPublished() { return { data: [], pagination: {} } },
      async getPublished(id) { return id === 'published' ? { id, status: 'published' } : null },
      async listAdmin() { return { data: [], pagination: {} } },
      async create(data, userId) {
        created.push({ data, userId })
        return data
      },
      async update() { return null },
      async delete() {},
    },
  })

  await withServer(app, async (url) => {
    const hidden = await fetch(`${url}/api/essays/unpublished`)
    assert.equal(hidden.status, 404)

    const published = await fetch(`${url}/api/essays/published`)
    assert.equal(published.status, 200)

    const denied = await fetch(`${url}/api/essays/admin`, {
      headers: authenticatedHeaders('student'),
    })
    assert.equal(denied.status, 403)

    const body = {
      id: 'example',
      content_by_locale: essayContent(),
      status: 'published',
    }
    const response = await fetch(`${url}/api/essays`, {
      method: 'POST',
      headers: authenticatedHeaders('admin', true),
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 201)
    assert.equal(created[0].userId, 'admin-id')
  })
})
