const consultantRoutes = new Set(['consultant', 'consultant/sessions', 'consultant/profile'])
const studentRoutes = new Set(['consultation', 'dashboard'])

function getAuthenticatedLandingRoute({ role, isAdmin = false, intendedRoute = '' }) {
  if (isAdmin || role === 'admin') return 'admin'
  if (role === 'consultant') return consultantRoutes.has(intendedRoute) ? intendedRoute : 'consultant'
  if (role === 'student') return studentRoutes.has(intendedRoute) ? intendedRoute : ''
  return ''
}

export { getAuthenticatedLandingRoute }
