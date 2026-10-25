import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPreferredSchedule, isValidTimeZone, validateConsultantApplication } from './consultantApplication.js'

const form = {
  fullName: 'Alex Student',
  email: 'alex@example.com',
  phoneNumber: '+1 (555) 123-4567',
  age: '24',
  personalEssay: 'I want to help students prepare for college.',
}

const schedule = {
  days: [1, 3, 5],
  startsLocal: '09:00',
  endsLocal: '17:00',
  timeZone: 'Africa/Addis_Ababa',
}

test('consultant application accepts valid contact, age, subjects, and schedule without a grade field', () => {
  assert.equal(Object.hasOwn(form, 'grade'), false)
  assert.equal(validateConsultantApplication(form, ['essays'], schedule), '')
})

test('consultant application rejects invalid age, contact, and missing choices', () => {
  assert.equal(validateConsultantApplication({ ...form, age: '17' }, ['essays'], schedule), 'consultant.validationAge')
  assert.equal(validateConsultantApplication({ ...form, phoneNumber: '555' }, ['essays'], schedule), 'consultant.validationPhone')
  assert.equal(validateConsultantApplication(form, [], schedule), 'consultant.validationSubjects')
  assert.equal(validateConsultantApplication(form, ['essays'], { ...schedule, days: [] }), 'consultant.validationDays')
})

test('preferred schedule expands selected weekdays in canonical ISO order', () => {
  assert.deepEqual(buildPreferredSchedule([5, 1], '09:00', '17:00', 'UTC'), [
    { iso_weekday: 1, starts_local: '09:00', ends_local: '17:00', time_zone: 'UTC' },
    { iso_weekday: 5, starts_local: '09:00', ends_local: '17:00', time_zone: 'UTC' },
  ])
})

test('time-zone validation uses the runtime IANA database', () => {
  assert.equal(isValidTimeZone('UTC'), true)
  assert.equal(isValidTimeZone('Not/A_Real_Zone'), false)
})
