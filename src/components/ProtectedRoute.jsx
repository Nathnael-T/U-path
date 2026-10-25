import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, LoadingState } from './UiPrimitives'
import { getAuthenticatedLandingRoute } from '../lib/authRoutes'
import { getAuthenticatedUserRole } from '../lib/roles'
import { supabase } from '../lib/supabase'

function ProtectedRoute({ children, onNavigate, returnTo, requiredRole }) {
  const { user, loading } = useAuth()
  const { t } = useLanguage()
  const [roleState, setRoleState] = useState({ userId: '', status: 'idle' })

  useEffect(() => {
    let active = true
    if (loading || !user || !requiredRole) {
      setRoleState({ userId: user?.id || '', status: 'idle' })
      return () => { active = false }
    }
    setRoleState({ userId: user.id, status: 'checking' })
    getAuthenticatedUserRole(user.id).then(async ({ role, error }) => {
      if (error) throw error
      let isAdmin = role === 'admin'
      if (requiredRole === 'admin') {
        const result = await supabase.rpc('is_admin')
        if (result.error) throw result.error
        isAdmin = result.data === true
      }
      if (!active) return
      const authorized = requiredRole === 'admin' ? isAdmin : role === requiredRole
      setRoleState({ userId: user.id, status: authorized ? 'allowed' : 'denied' })
      if (!authorized) {
        onNavigate(getAuthenticatedLandingRoute({ role, isAdmin }))
      }
    }).catch(() => {
      if (active) setRoleState({ userId: user.id, status: 'error' })
    })
    return () => { active = false }
  }, [loading, onNavigate, requiredRole, user?.id])

  if (loading) {
    return <StatusPage title={t('common.checkingAccount')}><LoadingState className="justify-center">{t('common.restoreSession')}</LoadingState></StatusPage>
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

  if (requiredRole && (roleState.userId !== user.id || roleState.status === 'idle' || roleState.status === 'checking')) {
    return <RouteLoadingSkeleton message={t('common.restoreSession')} />
  }
  if (requiredRole && roleState.status === 'error') {
    return <StatusPage title={t('auth.signInUnavailable')}><p role="alert">{t('auth.roleLookupError')}</p></StatusPage>
  }
  if (requiredRole && roleState.status !== 'allowed') {
    return <StatusPage title={t('common.signInRequired')}><p>{t('common.needAccount')}</p></StatusPage>
  }

  return children
}

function RouteLoadingSkeleton({ message }) {
  return <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 sm:px-6 sm:py-10 lg:px-8" aria-busy="true">
    <LoadingState>{message}</LoadingState>
    <div aria-hidden="true" className="mt-6 animate-pulse space-y-5">
      <div className="h-9 w-2/3 rounded-lg bg-slate-200" />
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="min-h-48 rounded-3xl border border-slate-200 bg-white p-6" />
        <div className="min-h-48 rounded-3xl border border-slate-200 bg-white p-6" />
      </div>
      <div className="min-h-56 rounded-3xl border border-slate-200 bg-white p-6" />
    </div>
  </main>
}

function StatusPage({ title, children }) {
  return <main className="mx-auto max-w-3xl px-5 py-12 text-center sm:px-6 sm:py-20"><Card><h1 className="text-3xl font-bold tracking-tight">{title}</h1><div className="mt-4 text-[var(--color-muted)]">{children}</div></Card></main>
}

export { ProtectedRoute, StatusPage }
