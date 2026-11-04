export function authorizeRoles(...allowedRoles) {
  if (allowedRoles.length === 0 || allowedRoles.some((role) => !['student', 'admin', 'consultant'].includes(role))) {
    throw new TypeError('authorizeRoles requires one or more valid application roles.')
  }

  return (request, response, next) => {
    if (!request.auth) {
      response.status(401).json({ error: 'Authentication required.' })
      return
    }

    if (!allowedRoles.some((role) => request.auth.user.roles.includes(role))) {
      response.status(403).json({ error: 'Forbidden.' })
      return
    }

    next()
  }
}

export const requireAdmin = authorizeRoles('admin')
export const requireConsultant = authorizeRoles('consultant', 'admin')
export const requireStudent = authorizeRoles('student')
