import { useEffect } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedLandingRoute } from '../lib/authRoutes'
import { getAuthenticatedUserRole } from '../lib/roles'
import { Button, Card, LoadingState } from './UiPrimitives'

function ProtectedRoute({ children, onNavigate, returnTo, requiredRole }) {
  const { user, loading, error: authError } = useAuth()
  const { t } = useLanguage()
  const { role } = getAuthenticatedUserRole(user)
  const isAdmin = role === 'admin'
  const authorized = requiredRole === 'admin' ? isAdmin : role === requiredRole

  useEffect(() => {
    if (user && requiredRole && !authorized) {
      onNavigate(getAuthenticatedLandingRoute({ role, isAdmin }))
    }
  }, [authorized, isAdmin, onNavigate, requiredRole, role, user])

  if (loading) {
    return <StatusPage title={t('common.checkingAccount')}><LoadingState className="justify-center">{t('common.restoreSession')}</LoadingState></StatusPage>
  }

  if (!user && authError) {
    return <StatusPage title={t('auth.signInUnavailable')}><p role="alert">{authError}</p></StatusPage>
  }

  if (!user) {
    return (
      <StatusPage title={t('common.signInRequired')}>
        <p>{t('common.needAccount')}</p>
        <Button type="button" onClick={() => {
          try { window.sessionStorage.setItem('collegeprep-auth-return-route', returnTo) } catch { /* Sign-in still works if storage is unavailable. */ }
          onNavigate('auth/signin')
        }} className="mt-6">{t('common.goToSignIn')}</Button>
      </StatusPage>
    )
  }

  if (requiredRole && !authorized) {
    return <StatusPage title={t('common.signInRequired')}><p>{t('common.needAccount')}</p></StatusPage>
  }

  return children
}

function StatusPage({ title, children }) {
  return <main className="mx-auto max-w-3xl px-5 py-12 text-center sm:px-6 sm:py-20"><Card><h1 className="text-3xl font-bold tracking-tight">{title}</h1><div className="mt-4 text-[var(--color-muted)]">{children}</div></Card></main>
}

export { ProtectedRoute, StatusPage }
