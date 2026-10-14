import { useAuth } from '../context/AuthContext'

function ProtectedRoute({ children, onNavigate }) {
  const { user, loading } = useAuth()

  if (loading) {
    return <StatusPage title="Checking your account…">Please wait while we restore your session.</StatusPage>
  }

  if (!user) {
    return (
      <StatusPage title="Sign in required">
        <p>You need an account to view this page.</p>
        <button type="button" onClick={() => onNavigate('auth/signin')} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white">Go to sign in</button>
      </StatusPage>
    )
  }

  return children
}

function StatusPage({ title, children }) {
  return <main className="mx-auto max-w-3xl px-6 py-20 text-center"><h1 className="text-3xl font-bold tracking-tight">{title}</h1><div className="mt-4 text-slate-600">{children}</div></main>
}

export { ProtectedRoute, StatusPage }
