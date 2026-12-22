import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPreferredSchedule, isValidTimeZone, validateConsultantApplication, validateConsultantApplicationFields } from './consultantApplication.js'

const form = {
  fullName: 'Alex Student',
  email: 'alex@example.com',
  phoneNumber: '+1 (555) 123-4567',
  grade: 'Senior',
  age: '24',
  personalEssay: 'I want to help students prepare for college.',
}

const schedule = {
  days: [1, 3, 5],
  startsLocal: '09:00',
  endsLocal: '17:00',
  timeZone: 'Africa/Addis_Ababa',
}

test('consultant application accepts valid contact, grade, age, subjects, and schedule', () => {
  assert.equal(Object.hasOwn(form, 'grade'), true)
  assert.equal(validateConsultantApplication(form, ['essays'], schedule), '')
})

test('consultant application reports missing and empty required values without throwing', () => {
  const { grade: _grade, ...withoutGrade } = form
  assert.equal(validateConsultantApplication(withoutGrade, ['essays'], schedule), 'consultant.validationRequired')
  assert.equal(validateConsultantApplication({ ...form, email: '' }, ['essays'], schedule), 'consultant.validationRequired')
  assert.equal(validateConsultantApplication({ ...form, fullName: '   ' }, ['essays'], schedule), 'consultant.validationRequired')
})

test('consultant application reports malformed form and schedule values without throwing', () => {
  assert.equal(validateConsultantApplication(null, ['essays'], schedule), 'consultant.validationRequired')
  assert.equal(validateConsultantApplication({ ...form, phoneNumber: 5551234567 }, ['essays'], schedule), 'consultant.validationRequired')
  assert.equal(validateConsultantApplication(form, ['essays'], null), 'consultant.validationDays')
  assert.equal(validateConsultantApplication(form, ['essays'], { ...schedule, startsLocal: 9 }), 'consultant.validationHours')
})

test('consultant application reports multiple field errors together', () => {
  const errors = validateConsultantApplicationFields({ ...form, email: 'bad-email', age: '17' }, [], {
    ...schedule,
    startsLocal: '18:00',
    endsLocal: '09:00',
  })
  assert.deepEqual(errors, {
    email: 'consultant.validationEmail',
    age: 'consultant.validationAge',
    subjects: 'consultant.validationSubjects',
    startsLocal: 'consultant.validationHours',
    endsLocal: 'consultant.validationHours',
  })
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
