import test from 'node:test'
import assert from 'node:assert/strict'
import { getAuthenticatedLandingRoute } from './authRoutes.js'
import { supportedLanguages } from '../i18n/translations.js'
import { authVisibilityTranslations } from '../i18n/authVisibilityTranslations.js'

test('consultants land on Dashboard without an intended destination', () => {
  assert.equal(getAuthenticatedLandingRoute({ role: 'consultant' }), 'consultant')
})

test('consultants retain an intended Dashboard or Profile route', () => {
  assert.equal(getAuthenticatedLandingRoute({ role: 'consultant', intendedRoute: 'consultant' }), 'consultant')
  assert.equal(getAuthenticatedLandingRoute({ role: 'consultant', intendedRoute: 'consultant/profile' }), 'consultant/profile')
})

test('consultants cannot route to student or administrator pages', () => {
  assert.equal(getAuthenticatedLandingRoute({ role: 'consultant', intendedRoute: 'dashboard' }), 'consultant')
  assert.equal(getAuthenticatedLandingRoute({ role: 'consultant', intendedRoute: 'admin' }), 'consultant')
})

test('other roles retain only their authorized post-login destination', () => {
  assert.equal(getAuthenticatedLandingRoute({ role: 'student', intendedRoute: 'consultation' }), 'consultation')
  assert.equal(getAuthenticatedLandingRoute({ role: 'student', intendedRoute: 'consultant/profile' }), '')
  assert.equal(getAuthenticatedLandingRoute({ role: 'student', intendedRoute: 'admin' }), '')
  assert.equal(getAuthenticatedLandingRoute({ role: 'admin', intendedRoute: 'consultant/profile' }), 'admin')
  assert.equal(getAuthenticatedLandingRoute({ role: 'unknown', intendedRoute: 'dashboard' }), '')
})

test('password visibility and role-lookup labels are localized for every supported language', () => {
  for (const language of supportedLanguages) {
    assert.equal(typeof authVisibilityTranslations[language]?.['auth.showPassword'], 'string')
    assert.equal(typeof authVisibilityTranslations[language]?.['auth.hidePassword'], 'string')
    assert.equal(typeof authVisibilityTranslations[language]?.['auth.roleLookupError'], 'string')
  }
})
