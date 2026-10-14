import { useState } from 'react'
import { useAuth } from '../context/AuthContext'

const navigation = [
  ['sat-practice', 'SAT Practice'],
  ['common-app', 'Common App Guide'],
  ['essay-guide', 'Essay Guide'],
  ['opportunities', 'Opportunities'],
  ['consultation', 'Consultation'],
]

function AppLayout({ route, onNavigate, children }) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Header route={route} onNavigate={onNavigate} />
      {children}
      <Footer onNavigate={onNavigate} />
    </div>
  )
}

function Header({ route, onNavigate }) {
  const { user, loading, signOut } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')

  const goTo = (nextRoute) => {
    setMenuOpen(false)
    onNavigate(nextRoute)
  }

  const handleSignOut = async () => {
    setSigningOut(true)
    setSignOutError('')
    const { error } = await signOut()
    if (error) setSignOutError(error.message)
    setSigningOut(false)
  }

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto max-w-7xl px-6 lg:px-8">
        <div className="flex min-h-20 items-center justify-between gap-6">
          <button type="button" onClick={() => goTo('')} className="text-xl font-bold tracking-tight text-indigo-700">CollegePrep</button>
          <button type="button" className="rounded-lg p-2 text-slate-700 md:hidden" aria-label="Toggle navigation menu" aria-expanded={menuOpen} aria-controls="main-navigation" onClick={() => setMenuOpen((open) => !open)}>
            <span aria-hidden="true" className="text-2xl">☰</span>
          </button>
          <nav id="main-navigation" aria-label="Main navigation" className={`${menuOpen ? 'block' : 'hidden'} absolute left-0 right-0 top-20 z-10 border-b border-slate-200 bg-white px-6 py-4 md:static md:block md:border-0 md:p-0`}>
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-5">
              <button type="button" onClick={() => goTo('')} className={linkClass(route === '')}>Home</button>
              {navigation.map(([href, label]) => <button type="button" key={href} onClick={() => goTo(href)} className={linkClass(route === href)}>{label}</button>)}
              {loading ? <span className="text-sm text-slate-400">Checking account…</span> : user ? <><button type="button" onClick={() => goTo('dashboard')} className={linkClass(route === 'dashboard')}>Dashboard</button><span className="hidden max-w-36 truncate text-sm text-slate-500 lg:inline" title={user.email}>{user.email}</span><button type="button" disabled={signingOut} onClick={handleSignOut} className="rounded-full border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-60">{signingOut ? 'Signing out…' : 'Sign out'}</button></> : <><button type="button" onClick={() => goTo('auth/signin')} className="text-left text-sm font-semibold text-indigo-700">Sign in</button><button type="button" onClick={() => goTo('auth/signup')} className="rounded-full bg-indigo-700 px-4 py-2 text-left text-sm font-semibold text-white">Create account</button></>}
              {signOutError && <span role="alert" className="text-sm text-rose-700">{signOutError}</span>}
            </div>
          </nav>
        </div>
      </div>
    </header>
  )
}

function Footer({ onNavigate }) {
  return (
    <footer className="border-t border-slate-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between lg:px-8">
        <p>© {new Date().getFullYear()} CollegePrep</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <button type="button" onClick={() => onNavigate('')} className="hover:text-indigo-700">Home</button>
          <button type="button" onClick={() => onNavigate('opportunities')} className="hover:text-indigo-700">Opportunities</button>
          <button type="button" onClick={() => onNavigate('consultation')} className="hover:text-indigo-700">Consultation</button>
        </div>
      </div>
    </footer>
  )
}

function linkClass(active) {
  return `text-left text-sm font-semibold transition ${active ? 'text-indigo-700' : 'text-slate-600 hover:text-indigo-700'}`
}

export { AppLayout }
