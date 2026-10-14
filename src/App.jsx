import { useEffect, useState } from 'react'
import { isSupabaseConfigured } from './lib/supabase'
import { useAuth } from './context/AuthContext'
import { AuthPage, modes } from './components/AuthPage'
import { AppLayout } from './components/AppLayout'
import { PlaceholderPage } from './components/PlaceholderPage'
import { ProtectedRoute, StatusPage } from './components/ProtectedRoute'
import { SatPracticePage } from './components/SatPracticePage'
import { CommonAppGuidePage } from './components/CommonAppGuidePage'
import { EssayGuidePage } from './components/EssayGuidePage'
import { OpportunitiesPage } from './components/OpportunitiesPage'

const placeholderPages = {
  consultation: ['Consultation', 'A future space for guidance on your international college application plan.'],
}

function getRoute() {
  const hashRoute = window.location.hash.replace(/^#/, '')
  if (hashRoute.startsWith('auth/')) return hashRoute
  if (hashRoute.startsWith('access_token=') || hashRoute.startsWith('code=')) return 'auth/callback'
  if (new URLSearchParams(window.location.search).get('auth') === 'callback') return 'auth/callback'
  return hashRoute
}

function App() {
  const [route, setRoute] = useState(getRoute)

  useEffect(() => {
    const handleRouteChange = () => setRoute(getRoute())
    window.addEventListener('hashchange', handleRouteChange)
    return () => window.removeEventListener('hashchange', handleRouteChange)
  }, [])

  const navigate = (nextRoute) => {
    if (!nextRoute) {
      window.history.replaceState({}, '', window.location.pathname)
      setRoute('')
      return
    }
    window.location.hash = nextRoute
  }

  if (route.startsWith('auth/')) {
    const mode = route.split('/')[1]
    const initialMode = Object.values(modes).includes(mode) ? mode : modes.signIn
    return <AuthPage initialMode={initialMode} onNavigate={navigate} />
  }

  let page
  if (route === '') {
    page = <HomePage />
  } else if (route === 'sat-practice') {
    page = <SatPracticePage />
  } else if (route === 'common-app') {
    page = <CommonAppGuidePage />
  } else if (route === 'essay-guide') {
    page = <EssayGuidePage />
  } else if (route === 'opportunities') {
    page = <OpportunitiesPage onNavigate={navigate} />
  } else if (route === 'dashboard') {
    page = <ProtectedRoute onNavigate={navigate}><DashboardPage /></ProtectedRoute>
  } else if (placeholderPages[route]) {
    const [title, description] = placeholderPages[route]
    page = <PlaceholderPage title={title} description={description} />
  } else {
    page = <StatusPage title="Page not found"><p>We could not find that page.</p><button type="button" onClick={() => navigate('')} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white">Return home</button></StatusPage>
  }

  return <AppLayout route={route} onNavigate={navigate}>{!isSupabaseConfigured && <ConfigNotice />}{page}</AppLayout>
}

function ConfigNotice() {
  return <p className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-sm text-amber-800">Supabase is not configured yet. Copy <code>.env.example</code> to <code>.env</code> and add your project values when ready.</p>
}

function HomePage() {
  const { user } = useAuth()

  return (
    <main>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pb-20 pt-12 lg:grid-cols-[1.1fr_0.9fr] lg:px-8 lg:pb-28 lg:pt-20">
        <div>
          <p className="mb-5 font-semibold uppercase tracking-[0.2em] text-amber-600">Your future starts here</p>
          <h1 className="max-w-2xl text-4xl font-bold leading-tight tracking-tight sm:text-6xl">Prepare with confidence for your college journey.</h1>
          <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">CollegePrep gives Ethiopian students clear, practical resources for applying to international colleges.</p>
          <div className="mt-9 flex flex-col gap-3 sm:flex-row">
            <a href="#sat-practice" className="rounded-full bg-indigo-700 px-6 py-3 text-center font-semibold text-white shadow-lg shadow-indigo-200 transition hover:bg-indigo-800">Explore Resources</a>
            {!user && <a href="#auth/signup" className="rounded-full border border-slate-300 bg-white px-6 py-3 text-center font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700">Create Account</a>}
          </div>
        </div>

        <div className="rounded-3xl bg-indigo-700 p-8 text-white shadow-xl shadow-indigo-100 sm:p-10">
          <div className="mb-12 flex items-center justify-between"><span className="rounded-full bg-white/15 px-3 py-1 text-sm">CollegePrep</span><span className="text-3xl" aria-hidden="true"></span></div>
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-200">Small steps, big possibilities</p>
          <p className="mt-4 text-3xl font-semibold leading-snug">Build your plan. Find your direction. Reach further.</p>
          <div className="mt-10 h-2 rounded-full bg-white/20"><div className="h-2 w-2/3 rounded-full bg-amber-400" /></div>
          <p className="mt-3 text-sm text-indigo-200">A clearer path to your next chapter</p>
        </div>
      </section>
    </main>
  )
}

function DashboardPage() {
  const { user } = useAuth()
  return <main className="mx-auto max-w-5xl px-6 py-16 lg:px-8 lg:py-24"><p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Your space</p><h1 className="mt-4 text-4xl font-bold tracking-tight">Welcome to your dashboard</h1><p className="mt-5 text-lg text-slate-600">You are signed in as {user.email}. Your personalized preparation tools will appear here in a future phase.</p><div className="mt-10 rounded-3xl border border-dashed border-indigo-300 bg-indigo-50 p-8 text-indigo-900"><h2 className="text-xl font-semibold">Dashboard placeholder</h2><p className="mt-2">No application data or admin functionality is available yet.</p></div></main>
}

export default App
