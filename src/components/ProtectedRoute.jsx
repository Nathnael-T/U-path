import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'

function ProtectedRoute({ children, onNavigate, returnTo }) {
  const { user, loading } = useAuth()
  const { t } = useLanguage()

  if (loading) {
    return <StatusPage title={t('common.checkingAccount')}>{t('common.restoreSession')}</StatusPage>
  }

  if (!user) {
    return (
      <StatusPage title={t('common.signInRequired')}>
        <p>{t('common.needAccount')}</p>
        <button type="button" onClick={() => {
          try { window.sessionStorage.setItem('collegeprep-auth-return-route', returnTo) } catch { /* Sign-in still works if storage is unavailable. */ }
          onNavigate('auth/signin')
        }} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white">{t('common.goToSignIn')}</button>
      </StatusPage>
    )
  }

  return children
}

function StatusPage({ title, children }) {
  return <main className="mx-auto max-w-3xl px-6 py-20 text-center"><h1 className="text-3xl font-bold tracking-tight">{title}</h1><div className="mt-4 text-slate-600">{children}</div></main>
}

export { ProtectedRoute, StatusPage }
