import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStudyPlan } from './studyPlan.js'

const today = new Date('2026-10-24T12:00:00Z')

test('builds a study plan for a valid available date', () => {
  const plan = buildStudyPlan('2026-11-21', today)
  assert.equal(plan.type, 'focused')
  assert.ok(Array.isArray(plan.steps))
  assert.ok(plan.steps.length > 0)
})

test('marks malformed or impossible dates invalid without throwing', () => {
  assert.equal(buildStudyPlan('not-a-date', today).type, 'invalid')
  assert.equal(buildStudyPlan('2026-02-30', today).type, 'invalid')
  assert.equal(buildStudyPlan(undefined, today).type, 'general')
})

test('can select a valid date again after selecting an invalid date', () => {
  const unavailable = buildStudyPlan('2026-02-30', today)
  assert.equal(unavailable.type, 'invalid')

  const available = buildStudyPlan('2026-11-21', today)
  assert.equal(available.type, 'focused')
})
