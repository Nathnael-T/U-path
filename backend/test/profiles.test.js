import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhase4App, authenticatedHeaders, withServer } from '../test-support/phase4.helpers.js'

test('profiles are scoped to the authenticated user and only display_name is writable', async () => {
  const updates = []
  const services = {
    profiles: {
      async getOwnProfile(userId) {
        return { id: userId, display_name: 'Learner', created_at: new Date(), updated_at: new Date() }
      },
      async updateOwnProfile(userId, data) {
        updates.push({ userId, data })
        return { id: userId, display_name: data.display_name }
      },
    },
  }
  const app = createPhase4App(services)

  await withServer(app, async (url) => {
    const unauthenticated = await fetch(`${url}/api/profiles/me`)
    assert.equal(unauthenticated.status, 401)

    const current = await fetch(`${url}/api/profiles/me`, {
      headers: authenticatedHeaders(),
    })
    assert.equal(current.status, 200)
    assert.equal((await current.json()).profile.id, 'student-id')

    const forbiddenField = await fetch(`${url}/api/profiles/me`, {
      method: 'PATCH',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({ display_name: 'Changed', user_id: 'other-user' }),
    })
    assert.equal(forbiddenField.status, 400)
    assert.equal(updates.length, 0)

    const update = await fetch(`${url}/api/profiles/me`, {
      method: 'PATCH',
      headers: authenticatedHeaders('student', true),
      body: JSON.stringify({ display_name: 'Updated learner' }),
    })
    assert.equal(update.status, 200)
    assert.deepEqual(updates, [{
      userId: 'student-id',
      data: { display_name: 'Updated learner' },
    }])
  })
})
