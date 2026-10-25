import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_OVERVIEW_ROUTE, ADMIN_OVERVIEW_VIEW, getAdminBackDestination, getRequiredRoleForRoute, isConsultantNavigationActive, resolveRouteAccess } from './routeAccess.js'

const publicRoutes = [
  '',
  'sat-practice',
  'common-app',
  'essay-guide',
  'opportunities',
  'consultant-application',
  'auth/signin',
  'auth/signup',
  'auth/forgot-password',
  'auth/callback',
]

test('signed-out users retain access to public routes, including after sign-out', () => {
  for (const route of publicRoutes) {
    assert.deepEqual(resolveRouteAccess(route), { access: 'public', requiredRole: null })
    assert.deepEqual(resolveRouteAccess(route, null), { access: 'public', requiredRole: null })
  }
  assert.equal(isConsultantNavigationActive({ user: null, route: 'consultant', isConsultant: false, roleCheckComplete: false }), false)
})

test('signed-out visitors are directed to sign in only for protected routes', () => {
  for (const [route, role] of Object.entries({
    consultation: 'student',
    dashboard: 'student',
    admin: 'admin',
    consultant: 'consultant',
    'consultant/sessions': 'consultant',
    'consultant/profile': 'consultant',
  })) {
    assert.deepEqual(resolveRouteAccess(route), { access: 'sign-in', requiredRole: role })
    assert.equal(getRequiredRoleForRoute(route), role)
  }
})

test('users with the required role can access protected routes', () => {
  assert.equal(resolveRouteAccess('consultation', 'student').access, 'allowed')
  assert.equal(resolveRouteAccess('dashboard', 'student').access, 'allowed')
  assert.equal(resolveRouteAccess('admin', 'admin').access, 'allowed')
  assert.equal(resolveRouteAccess('consultant/profile', 'consultant').access, 'allowed')
  assert.equal(isConsultantNavigationActive({ user: { id: 'consultant' }, route: 'consultant', isConsultant: true, roleCheckComplete: true }), true)
})

test('users without the required role are denied protected routes', () => {
  assert.equal(resolveRouteAccess('admin', 'student').access, 'denied')
  assert.equal(resolveRouteAccess('consultation', 'consultant').access, 'denied')
  assert.equal(resolveRouteAccess('consultant', 'student').access, 'denied')
})

test('the Common App admin overview control retains its destination', () => {
  assert.equal(ADMIN_OVERVIEW_ROUTE, 'admin')
  assert.equal(ADMIN_OVERVIEW_VIEW, 'overview')
  assert.equal(getAdminBackDestination('common-app'), ADMIN_OVERVIEW_ROUTE)
  assert.equal(getAdminBackDestination('essay-guide'), null)
  assert.equal(getAdminBackDestination('sat-practice'), null)
  assert.equal(getAdminBackDestination('opportunities'), null)
})
