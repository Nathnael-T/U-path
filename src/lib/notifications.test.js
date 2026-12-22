import test from 'node:test'
import assert from 'node:assert/strict'
import { addNotification, removeNotification } from './notifications.js'

test('notification queue prevents duplicate visible notices and ignores empty messages', () => {
  const first = { id: 'one', type: 'error', message: 'Unable to connect.' }
  const current = addNotification([], first)
  assert.equal(addNotification(current, { id: 'two', type: 'error', message: 'Unable to connect.' }), current)
  assert.equal(addNotification(current, { id: 'empty', type: 'info', message: '   ' }), current)
})

test('notification queue caps visible messages and dismissal removes only the selected message', () => {
  const current = ['one', 'two', 'three', 'four'].map((id) => ({ id, type: 'info', message: id }))
  const added = addNotification(current, { id: 'five', type: 'success', message: 'Saved.' })
  assert.deepEqual(added.map(({ id }) => id), ['two', 'three', 'four', 'five'])
  assert.deepEqual(removeNotification(added, 'four').map(({ id }) => id), ['two', 'three', 'five'])
})

test('notification types fall back to informational presentation', () => {
  const added = addNotification([], { id: 'one', type: 'untrusted', message: 'Updated.' })
  assert.equal(added[0].type, 'info')
})
