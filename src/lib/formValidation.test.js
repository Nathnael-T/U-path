import test from 'node:test'
import assert from 'node:assert/strict'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors, normalizeFieldPath } from './formValidation.js'

test('maps multiple backend paths to known form fields and retains unknown errors', () => {
  const result = mapApiFieldErrors({ fieldErrors: [
    { path: 'email', message: 'Enter a valid email address.' },
    { path: 'display_name', message: 'Please check this value.' },
    { path: 'internal_value', message: 'Please check this value.' },
  ] }, ['email', 'displayName'], { display_name: 'displayName' })

  assert.deepEqual(result.fieldErrors, {
    email: 'Enter a valid email address.',
    displayName: 'Please check this value.',
  })
  assert.deepEqual(result.formErrors, ['Please check this value.'])
})

test('normalizes nested and indexed paths and maps array paths with wildcards', () => {
  assert.equal(normalizeFieldPath('body.schedule[2].starts_local'), 'schedule.2.starts_local')
  const result = mapApiFieldErrors({ fieldErrors: [
    { path: 'preferred_schedule[1].starts_local', message: 'Invalid time.' },
    { path: 'preferred_schedule.1.ends_local', message: 'Invalid time.' },
  ] }, ['startsLocal'], {
    'preferred_schedule.*.starts_local': 'startsLocal',
  })
  assert.deepEqual(result.fieldErrors, { startsLocal: 'Invalid time.' })
  assert.deepEqual(result.formErrors, ['Invalid time.'])
})

test('clears a corrected field and nested validation errors', () => {
  assert.deepEqual(clearFieldValidation({
    email: 'Invalid email.',
    'schedule.0.starts_local': 'Invalid time.',
    'schedule.1.starts_local': 'Invalid time.',
  }, 'schedule.0.starts_local'), {
    email: 'Invalid email.',
    'schedule.1.starts_local': 'Invalid time.',
  })
})

test('returns accessible field error attributes', () => {
  assert.deepEqual(getFieldErrorProps('email', 'Enter a valid email address.'), {
    'aria-invalid': true,
    'aria-describedby': 'email-error',
  })
  assert.deepEqual(getFieldErrorProps('email', ''), {
    'aria-invalid': false,
    'aria-describedby': undefined,
  })
})
