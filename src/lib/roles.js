export function getAuthenticatedUserRole(user) {
  const roles = Array.isArray(user?.roles) ? user.roles : []
  const role = ['admin', 'consultant', 'student'].find((candidate) => roles.includes(candidate)) || null
  return { role, error: role ? null : new Error('The account does not have an application role.') }
}
