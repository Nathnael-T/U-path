import test from 'node:test'
import assert from 'node:assert/strict'
import { focusContentForm } from './contentFormNavigation.js'

test('content form navigation scrolls to and focuses the shared form target', () => {
  const calls = []
  const target = {
    scrollIntoView: (options) => calls.push(['scroll', options]),
    focus: (options) => calls.push(['focus', options]),
  }

  assert.equal(focusContentForm(target), true)
  assert.deepEqual(calls, [
    ['scroll', { behavior: 'smooth', block: 'start' }],
    ['focus', { preventScroll: true }],
  ])
})

test('content form navigation safely handles an unavailable target', () => {
  assert.equal(focusContentForm(null), false)
})
