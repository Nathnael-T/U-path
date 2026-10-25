import { useEffect, useState } from 'react'
import { isSupabaseConfigured } from './lib/supabase'
import { AuthPage, modes } from './components/AuthPage'
import { AppLayout } from './components/AppLayout'
import { PlaceholderPage } from './components/PlaceholderPage'
import { ProtectedRoute, StatusPage } from './components/ProtectedRoute'
import { SatPracticePage } from './components/SatPracticePage'
import { CommonAppGuidePage } from './components/CommonAppGuidePage'
import { EssayGuidePage } from './components/EssayGuidePage'
import { OpportunitiesPage } from './components/OpportunitiesPage'
import { ConsultationPage } from './components/ConsultationPage'
import { StudentDashboardPage } from './components/StudentDashboardPage'
import { AdminPage } from './components/AdminPage'
import { ConsultantApplicationPage } from './components/ConsultantApplicationPage'
import { ConsultantInviteSetupPage } from './components/ConsultantInviteSetupPage'
import { ConsultantDashboardPage } from './components/ConsultantDashboardPage'
import { ConsultantProfilePage } from './components/ConsultantProfilePage'
import { useLanguage } from './context/LanguageContext'
import { useAuth } from './context/AuthContext'
import { getAuthenticatedUserRole } from './lib/roles'
import { getRequiredRoleForRoute } from './lib/routeAccess'

const placeholderPages = {}

function getRoute() {
  if (new URLSearchParams(window.location.search).get('auth') === 'consultant-invite') return 'consultant-invite'
  const hashRoute = window.location.hash.replace(/^#/, '')
  if (hashRoute.startsWith('auth/')) return hashRoute
  if (hashRoute.startsWith('access_token=') || hashRoute.startsWith('code=')) return 'auth/callback'
  if (new URLSearchParams(window.location.search).get('auth') === 'callback') return 'auth/callback'
  return hashRoute
}

function App() {
  const { t } = useLanguage()
  const { user, loading: authLoading } = useAuth()
  const [route, setRoute] = useState(getRoute)
  const [rootRoleState, setRootRoleState] = useState({ userId: '', status: 'idle' })

  useEffect(() => {
    const handleRouteChange = () => setRoute(getRoute())
    window.addEventListener('hashchange', handleRouteChange)
    return () => window.removeEventListener('hashchange', handleRouteChange)
  }, [])

  useEffect(() => {
    if (authLoading || !user || route !== '') {
      setRootRoleState({ userId: user?.id || '', status: 'idle' })
      return undefined
    }
    let active = true
    setRootRoleState({ userId: user.id, status: 'checking' })
    getAuthenticatedUserRole(user.id).then(({ role, error }) => {
      if (!active) return
      if (error) {
        setRootRoleState({ userId: user.id, status: 'error' })
      } else if (role === 'consultant') {
        setRootRoleState({ userId: user.id, status: 'ready' })
        window.location.hash = 'consultant'
      } else {
        setRootRoleState({ userId: user.id, status: 'ready' })
      }
    }).catch(() => {
      if (active) setRootRoleState({ userId: user.id, status: 'error' })
    })
    return () => { active = false }
  }, [authLoading, route, user?.id])

  const navigate = (nextRoute) => {
    if (!nextRoute) {
      window.history.replaceState({}, '', window.location.pathname)
      setRoute('')
      return
    }
    window.location.hash = nextRoute
  }

  if (route === 'consultant-invite') return <ConsultantInviteSetupPage onNavigate={navigate} />

  if (route.startsWith('auth/')) {
    const mode = route.split('/')[1]
    const initialMode = Object.values(modes).includes(mode) ? mode : modes.signIn
    return <AuthPage initialMode={initialMode} onNavigate={navigate} />
  }

  let page
  const resolvingSignedInRoot = !authLoading && user && route === ''
    && (rootRoleState.userId !== user.id || rootRoleState.status === 'checking')
  if (resolvingSignedInRoot) {
    page = <StatusPage title={t('common.checkingAccount')}><p>{t('common.restoreSession')}</p></StatusPage>
  } else if (rootRoleState.userId === user?.id && rootRoleState.status === 'error' && route === '') {
    page = <StatusPage title={t('auth.signInUnavailable')}><p role="alert">{t('auth.roleLookupError')}</p></StatusPage>
  } else if (route === '') {
    page = <HomePage />
  } else if (route === 'sat-practice') {
    page = <SatPracticePage />
  } else if (route === 'common-app') {
    page = <CommonAppGuidePage />
  } else if (route === 'essay-guide') {
    page = <EssayGuidePage />
  } else if (route === 'opportunities') {
    page = <OpportunitiesPage onNavigate={navigate} />
  } else if (route === 'consultation') {
    page = <ProtectedRoute returnTo={route} requiredRole={getRequiredRoleForRoute(route)} onNavigate={navigate}><ConsultationPage /></ProtectedRoute>
  } else if (route === 'dashboard') {
    page = <ProtectedRoute returnTo={route} requiredRole={getRequiredRoleForRoute(route)} onNavigate={navigate}><StudentDashboardPage /></ProtectedRoute>
  } else if (route === 'admin') {
    page = <ProtectedRoute returnTo={route} requiredRole={getRequiredRoleForRoute(route)} onNavigate={navigate}><AdminPage /></ProtectedRoute>
  } else if (route === 'consultant' || route === 'consultant/sessions') {
    page = <ProtectedRoute returnTo={route} requiredRole={getRequiredRoleForRoute(route)} onNavigate={navigate}><ConsultantDashboardPage /></ProtectedRoute>
  } else if (route === 'consultant/profile') {
    page = <ProtectedRoute returnTo={route} requiredRole={getRequiredRoleForRoute(route)} onNavigate={navigate}><ConsultantProfilePage /></ProtectedRoute>
  } else if (route === 'consultant-application') {
    page = <ConsultantApplicationPage />
  } else if (placeholderPages[route]) {
    const [title, description] = placeholderPages[route]
    page = <PlaceholderPage title={title} description={description} />
  } else {
    page = <StatusPage title={t('common.pageNotFound')}><p>{t('common.notFoundMessage')}</p><button type="button" onClick={() => navigate('')} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white">{t('common.returnHome')}</button></StatusPage>
  }

  return <AppLayout route={route} onNavigate={navigate}>{!isSupabaseConfigured && <ConfigNotice />}{page}</AppLayout>
}

function ConfigNotice() {
  const { t } = useLanguage()
  return <p className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-sm text-amber-800">{t('common.configNotice')}</p>
}

function HomePage() {
  const { t } = useLanguage()
  return (
    <main>
      <section className="relative isolate overflow-hidden bg-[var(--color-canvas)]">
        <div aria-hidden="true" className="pointer-events-none absolute -right-[19rem] -top-56 -z-10 h-[46rem] w-[46rem] rounded-full border-[1.5rem] border-[var(--color-mustard)]/45 lg:-right-52 lg:top-[-15rem]" />
        <div className="mx-auto grid min-h-[590px] max-w-7xl items-center px-6 py-20 sm:py-24 lg:grid-cols-[1.05fr_0.95fr] lg:px-8 lg:py-28">
          <div className="max-w-[700px]">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{t('home.eyebrow.students')} <span className="mx-2 text-[var(--color-mustard)]">·</span> {t('home.eyebrow.free')} <span className="mx-2 text-[var(--color-mustard)]">·</span> {t('home.eyebrow.everyone')}</p>
            <h1 className="mt-7 text-5xl font-medium leading-[1.08] tracking-tight sm:text-6xl lg:text-[4.4rem]">{t('home.title.leading')} <span className="block">{t('home.title.starts')} <em className="font-normal text-[var(--color-terracotta)]">{t('home.title.here')}</em></span></h1>
            <p className="mt-7 max-w-[610px] text-lg leading-8 text-slate-600">{t('home.description')}</p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <a href="#consultation" className="inline-flex items-center justify-center rounded-full bg-[var(--color-forest)] px-6 py-3.5 text-center font-semibold text-white transition hover:bg-indigo-800">{t('home.action.consultation')} <span className="ms-2" aria-hidden="true">→</span></a>
              <a href="#opportunities" className="inline-flex items-center justify-center rounded-full border border-[var(--color-border)] bg-white px-6 py-3.5 text-center font-semibold text-[var(--color-forest)] transition hover:border-[var(--color-forest)]">{t('home.action.opportunities')}</a>
            </div>
          </div>
        </div>
      </section>

      <section aria-label={t('home.impact.label')} className="mx-auto max-w-7xl px-6 pb-20 lg:px-8">
        <div className="grid gap-4 md:grid-cols-3">
          {[
            ['100%', 'home.impact.free'],
            ['20+', 'home.impact.organizations'],
            ['1:1', 'home.impact.advising'],
          ].map(([value, label]) => <article key={value} className="rounded-2xl border border-[var(--color-border)] bg-white px-6 py-7 text-center sm:py-8"><p className="font-serif text-4xl text-[var(--color-forest)]">{value}</p><p className="mt-2 text-sm font-medium text-slate-600">{t(label)}</p></article>)}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 py-16 lg:px-8 lg:py-20">
        <SectionHeading eyebrow={t('home.how.eyebrow')} title={t('home.how.title')} />
        <div className="mt-9 grid gap-4 md:grid-cols-3">
          {[
            ['1', 'home.step1.title', 'home.step1.description'],
            ['2', 'home.step2.title', 'home.step2.description'],
            ['3', 'home.step3.title', 'home.step3.description'],
          ].map(([number, title, description]) => <article key={number} className="rounded-2xl border border-[var(--color-border)] bg-white p-6 sm:p-7"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-mustard)] font-semibold text-[var(--color-ink)]">{number}</span><h3 className="mt-6 text-2xl font-medium">{t(title)}</h3><p className="mt-3 leading-7 text-slate-600">{t(description)}</p></article>)}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 py-16 lg:px-8 lg:py-20">
        <SectionHeading eyebrow={t('home.offer.eyebrow')} title={t('home.offer.title')} />
        <div className="mt-9 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[
            ['home.offer.advising.title', 'home.offer.advising.description', 'home.offer.advising.link', 'consultation'],
            ['home.offer.opportunities.title', 'home.offer.opportunities.description', 'home.offer.opportunities.link', 'opportunities'],
            ['home.offer.sat.title', 'home.offer.sat.description', 'home.offer.sat.link', 'sat-practice'],
            ['home.offer.essay.title', 'home.offer.essay.description', 'home.offer.essay.link', 'essay-guide'],
          ].map(([title, description, link, route]) => <article key={route} className="flex min-h-52 flex-col items-start rounded-2xl border border-[var(--color-border)] bg-white p-6 sm:p-7"><h3 className="text-2xl font-medium">{t(title)}</h3><p className="mt-3 flex-1 leading-7 text-slate-600">{t(description)}</p><a href={`#${route}`} className="mt-5 font-semibold text-[var(--color-forest)] underline decoration-[var(--color-mustard)] decoration-2 underline-offset-4 hover:text-[var(--color-terracotta)]">{t(link)}</a></article>)}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 py-16 lg:px-8 lg:py-20">
        <div className="rounded-3xl bg-[var(--color-mustard)] px-6 py-12 text-center sm:px-12 sm:py-14">
          <h2 className="text-3xl font-medium sm:text-4xl">{t('home.volunteer.title')}</h2>
          <p className="mx-auto mt-4 max-w-2xl text-lg leading-7 text-[var(--color-ink)]">{t('home.volunteer.description')}</p>
          <a href="#consultant-application" className="mt-7 inline-flex items-center justify-center rounded-full bg-[var(--color-forest)] px-6 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ink)]">{t('home.volunteer.button')}</a>
        </div>
      </section>
    </main>
  )
}

function SectionHeading({ eyebrow, title }) {
  return <header><p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{eyebrow}</p><h2 className="mt-3 max-w-3xl text-3xl font-medium tracking-tight sm:text-4xl">{title}</h2></header>
}

export default App
