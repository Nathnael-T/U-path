import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, LoadingState } from './UiPrimitives'

function ProtectedRoute({ children, onNavigate, returnTo }) {
  const { user, loading } = useAuth()
  const { t } = useLanguage()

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

  return children
}

function StatusPage({ title, children }) {
  return <main className="mx-auto max-w-3xl px-5 py-12 text-center sm:px-6 sm:py-20"><Card><h1 className="text-3xl font-bold tracking-tight">{title}</h1><div className="mt-4 text-[var(--color-muted)]">{children}</div></Card></main>
}

export { ProtectedRoute, StatusPage }
