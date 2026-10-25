const ADMIN_OVERVIEW_ROUTE = 'admin'
const ADMIN_OVERVIEW_VIEW = 'overview'
const adminBackRoutes = new Set(['common-app'])

const protectedRouteRoles = {
  consultation: 'student',
  dashboard: 'student',
  admin: 'admin',
  consultant: 'consultant',
  'consultant/sessions': 'consultant',
  'consultant/profile': 'consultant',
}

function getRequiredRoleForRoute(route) {
  return protectedRouteRoles[route] || null
}

function getAdminBackDestination(route) {
  return adminBackRoutes.has(route) ? ADMIN_OVERVIEW_ROUTE : null
}

function resolveRouteAccess(route, role = null) {
  const requiredRole = getRequiredRoleForRoute(route)
  if (!requiredRole) return { access: 'public', requiredRole: null }
  if (!role) return { access: 'sign-in', requiredRole }
  return {
    access: role === requiredRole ? 'allowed' : 'denied',
    requiredRole,
  }
}

function isConsultantNavigationActive({ user, route, isConsultant, roleCheckComplete }) {
  return Boolean(isConsultant || (user && route.startsWith('consultant')) || (user && route === '' && !roleCheckComplete))
}

export {
  ADMIN_OVERVIEW_ROUTE,
  ADMIN_OVERVIEW_VIEW,
  getAdminBackDestination,
  getRequiredRoleForRoute,
  isConsultantNavigationActive,
  resolveRouteAccess,
}
