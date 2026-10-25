import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { languageNames, supportedLanguages } from '../i18n/translations'
import { supabase } from '../lib/supabase'
import { getAuthenticatedUserRole } from '../lib/roles'
import { getAdminBackDestination, isConsultantNavigationActive } from '../lib/routeAccess'
import { NotificationCenter } from './NotificationCenter'

const navigation = [
  ['opportunities', 'nav.opportunities'],
  ['sat-practice', 'nav.sat'],
  ['essay-guide', 'nav.essays'],
  ['common-app', 'nav.commonApp'],
  ['consultation', 'nav.getHelp'],
]

function AppLayout({ route, onNavigate, children }) {
  const { language, t } = useLanguage()
  const { user } = useAuth()
  const [adminCheck, setAdminCheck] = useState(null)
  const [roleCheck, setRoleCheck] = useState(null)

  useEffect(() => {
    let active = true
    if (!user || !supabase) {
      setAdminCheck(null)
      setRoleCheck(null)
      return () => { active = false }
    }

    setAdminCheck(null)
    setRoleCheck(null)
    Promise.all([
      supabase.rpc('is_admin'),
      getAuthenticatedUserRole(user.id),
    ]).then(([adminResult, roleResult]) => {
      if (!active) return
      setAdminCheck({ userId: user.id, isAdmin: !adminResult.error && adminResult.data === true })
      setRoleCheck({ userId: user.id, role: roleResult.role, error: Boolean(roleResult.error) })
    }).catch(() => {
      if (!active) return
      setAdminCheck({ userId: user.id, isAdmin: false })
      setRoleCheck({ userId: user.id, role: null, error: true })
    })
    return () => { active = false }
  }, [user?.id])

  const isAdmin = Boolean(user && adminCheck?.userId === user.id && adminCheck.isAdmin)
  const roleCheckComplete = Boolean(user && (isAdmin || (adminCheck?.userId === user.id && roleCheck?.userId === user.id && !roleCheck.error)))
  const isConsultant = Boolean(roleCheckComplete && roleCheck?.role === 'consultant' && !isAdmin)
  const consultantArea = isConsultantNavigationActive({ user, route, isConsultant, roleCheckComplete })
  const adminBackDestination = getAdminBackDestination(route)
  const showStudentLinks = !user || Boolean(roleCheckComplete && roleCheck?.role === 'student' && !isAdmin)
  return (
    <div lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <Header route={route} onNavigate={onNavigate} isAdmin={isAdmin} isConsultant={isConsultant} hideStudentNavigation={consultantArea} roleCheckComplete={roleCheckComplete} showStudentLinks={showStudentLinks} />
      {isAdmin && adminBackDestination && <div className="border-b border-[var(--color-border)] bg-white px-5 py-2 lg:px-8"><div className="mx-auto max-w-7xl"><button type="button" onClick={() => onNavigate(adminBackDestination)} className="rounded-lg px-2 py-1 text-sm font-semibold text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]">← {t('admin.nav.overview')}</button></div></div>}
      <div className="flex flex-1 flex-col">{children}</div>
      <Footer onNavigate={onNavigate} showStudentLinks={showStudentLinks} isConsultant={consultantArea} />
    </div>
  )
}

function Header({ route, onNavigate, isAdmin, isConsultant, hideStudentNavigation, roleCheckComplete, showStudentLinks }) {
  const { user, loading, signOut } = useAuth()
  const { language, setLanguage, t } = useLanguage()
  const [menuOpen, setMenuOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')
  const accountMenuRef = useRef(null)
  const accountMenuButtonRef = useRef(null)
  const goTo = (nextRoute) => {
    setMenuOpen(false)
    onNavigate(nextRoute)
  }
  const consultantArea = isConsultantNavigationActive({ user, route, isConsultant: Boolean(hideStudentNavigation || isConsultant), roleCheckComplete: Boolean(roleCheckComplete) })

  useEffect(() => {
    if (!accountMenuOpen) return undefined
    const menu = accountMenuRef.current
    menu?.querySelector('select, button')?.focus()
    const closeOnOutsidePointer = (event) => {
      if (!menu?.contains(event.target) && !accountMenuButtonRef.current?.contains(event.target)) {
        setAccountMenuOpen(false)
      }
    }
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setAccountMenuOpen(false)
        accountMenuButtonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountMenuOpen])

  const handleSignOut = async () => {
    setSigningOut(true)
    setSignOutError('')
    const { error } = await signOut()
    if (error) setSignOutError(error.message)
    else setAccountMenuOpen(false)
    setSigningOut(false)
  }

  return (
    <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div className="grid min-h-20 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3 lg:grid-cols-[10rem_minmax(0,1fr)_auto] lg:gap-4">
          <div className="min-w-0">
            <button type="button" onClick={() => goTo(isConsultant || (user && route.startsWith('consultant')) ? 'consultant' : '')} className="flex flex-col items-start font-serif text-[1.2rem] font-semibold leading-[0.92] tracking-tight text-[var(--color-forest)]"><span>The '<span className="text-[var(--color-terracotta)]">U</span>'</span><span>Path</span></button>
          </div>
          <nav id="main-navigation" aria-label={t('nav.main')} className={`${menuOpen ? 'block' : 'hidden'} absolute inset-x-0 top-full z-10 border-b border-slate-200 bg-white px-5 py-4 lg:static lg:block lg:min-w-0 lg:border-0 lg:bg-transparent lg:p-0`}>
            <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-center lg:gap-x-3 lg:gap-y-2">
              {!consultantArea && <button type="button" onClick={() => goTo('')} className={linkClass(route === '')}>{t('nav.home')}</button>}
              {!consultantArea && navigation.filter(([href]) => !(href === 'consultation' && !showStudentLinks)).map(([href, label]) => <button type="button" key={href} onClick={() => goTo(href)} className={linkClass(route === href)}>{t(label)}</button>)}
              <div className="flex items-center gap-3 border-t border-slate-200 pt-3 lg:border-0 lg:pt-0">
                {loading ? <span className="text-sm text-slate-400">{t('nav.checkingAccount')}</span> : user && roleCheckComplete && (isAdmin ? <button type="button" onClick={() => { if (route === 'admin') window.dispatchEvent(new Event('collegeprep-admin-home')); goTo('admin') }} className={linkClass(route === 'admin')}>{t('admin.nav.overview')}</button> : isConsultant ? <><button type="button" onClick={() => goTo('consultant')} className={linkClass(route === 'consultant' || route === 'consultant/sessions')}>{t('consultant.portal.dashboardNav')}</button><button type="button" onClick={() => goTo('consultant/profile')} className={linkClass(route === 'consultant/profile')}>{t('consultant.portal.profileNav')}</button></> : !consultantArea && showStudentLinks && <button type="button" onClick={() => goTo('dashboard')} className={linkClass(route === 'dashboard')}>{t('nav.dashboard')}</button>)}
              </div>
            </div>
          </nav>
          <div className="relative flex shrink-0 items-center justify-self-end gap-2">
            <button type="button" className="rounded-lg p-2 text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] lg:hidden" aria-label={t('nav.toggle')} aria-expanded={menuOpen} aria-controls="main-navigation" onClick={() => setMenuOpen((open) => !open)}>
              <span aria-hidden="true" className="text-2xl">☰</span>
            </button>
            {user ? <NotificationCenter /> : <LanguageSelector language={language} setLanguage={setLanguage} t={t} />}
            {user && <button ref={accountMenuButtonRef} type="button" className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" aria-label={t('account.openMenu')} aria-expanded={accountMenuOpen} aria-controls="account-menu" onClick={() => setAccountMenuOpen((open) => !open)}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5"><circle cx="12" cy="8" r="3.25" /><path d="M5.5 20a6.5 6.5 0 0113 0" /></svg>
            </button>}
            {user && accountMenuOpen && <section ref={accountMenuRef} id="account-menu" aria-label={t('account.menu')} className="absolute end-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-border)] bg-white p-4 shadow-xl">
              <h2 className="mb-3 text-sm font-semibold text-slate-900">{t('account.menu')}</h2>
              <LanguageSelector language={language} setLanguage={setLanguage} t={t} />
              {loading ? <p role="status" className="mt-3 text-sm text-slate-500">{t('nav.checkingAccount')}</p>
                : user ? <div className="mt-3">
                  <p className="truncate text-sm font-semibold text-slate-900">{user.user_metadata?.display_name || user.user_metadata?.full_name || user.email}</p>
                  {(user.user_metadata?.display_name || user.user_metadata?.full_name) && <p className="truncate text-xs text-slate-500">{user.email}</p>}
                  <button type="button" disabled={signingOut} onClick={handleSignOut} className="mt-3 min-h-10 w-full rounded-lg border border-indigo-200 px-3 py-2 text-start text-sm font-semibold text-indigo-700 transition hover:bg-indigo-50 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{signingOut ? t('nav.signingOut') : t('nav.signOut')}</button>
                  {signOutError && <p role="alert" className="mt-2 text-sm text-rose-700">{signOutError}</p>}
                </div> : <div className="mt-3 flex flex-col gap-2">
                  <button type="button" onClick={() => goTo('auth/signin')} className="min-h-10 rounded-lg px-3 py-2 text-start text-sm font-semibold text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('nav.signIn')}</button>
                  <button type="button" onClick={() => goTo('auth/signup')} className="min-h-10 rounded-lg bg-indigo-700 px-3 py-2 text-start text-sm font-semibold text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('nav.createAccount')}</button>
                </div>}
            </section>}
            {!user && <button type="button" onClick={() => goTo('auth/signin')} className="min-h-10 whitespace-nowrap rounded-full bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('nav.signIn')}</button>}
          </div>
        </div>
      </div>
    </header>
  )
}

function LanguageSelector({ language, setLanguage, t }) {
  return <label className="flex min-h-10 min-w-0 items-center gap-2 text-xs font-medium text-slate-600">
    <svg aria-hidden="true" className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.6" ry="8"/><path d="M2.5 7h15M2.5 13h15"/></svg>
    <span className="sr-only">{t('language.label')}</span>
    <select aria-label={t('language.label')} value={language} onChange={(event) => setLanguage(event.target.value)} className="max-w-28 cursor-pointer rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">
      {supportedLanguages.map((code) => <option key={code} value={code}>{languageNames[code]}</option>)}
    </select>
  </label>
}

function Footer({ onNavigate, showStudentLinks, isConsultant }) {
  const { t } = useLanguage()
  return (
    <footer className="border-t border-[var(--color-forest-dark)] bg-[var(--color-forest)] text-white">
      <div className="mx-auto grid max-w-7xl gap-10 px-6 py-12 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr] lg:px-8 lg:py-14">
        <div>
          <p className="font-serif text-2xl font-semibold">The '<span className="text-[var(--color-mustard)]">U</span>' Path</p>
          <p className="mt-4 max-w-sm text-sm leading-6 text-white/75">{t('footer.description')}</p>
          <p className="mt-8 text-xs text-white/65">{t('footer.copyright')}</p>
        </div>
        {!isConsultant && <div>
          <h2 className="font-sans text-sm font-semibold text-white">{t('nav.explore')}</h2>
          <div className="mt-4 flex flex-col items-start gap-3 text-sm text-white/75">
            <button type="button" onClick={() => onNavigate('opportunities')} className="hover:text-[var(--color-mustard)]">{t('nav.opportunities')}</button>
            <button type="button" onClick={() => onNavigate('sat-practice')} className="hover:text-[var(--color-mustard)]">{t('nav.sat')}</button>
            <button type="button" onClick={() => onNavigate('essay-guide')} className="hover:text-[var(--color-mustard)]">{t('nav.essays')}</button>
            <button type="button" onClick={() => onNavigate('common-app')} className="hover:text-[var(--color-mustard)]">{t('nav.commonApp')}</button>
          </div>
        </div>}
        {!isConsultant && <div>
          <h2 className="font-sans text-sm font-semibold text-white">{t('nav.getInvolved')}</h2>
          <div className="mt-4 flex flex-col items-start gap-3 text-sm text-white/75">
            {showStudentLinks && <button type="button" onClick={() => onNavigate('consultation')} className="hover:text-[var(--color-mustard)]">{t('nav.getHelp')}</button>}
            <span className="text-white/55" title="Volunteer contact information is not configured">{t('footer.volunteer')}</span>
            <button type="button" onClick={() => onNavigate('auth/signin')} className="hover:text-[var(--color-mustard)]">{t('nav.teamLogin')}</button>
          </div>
        </div>}
      </div>
    </footer>
  )
}

function linkClass(active) {
  return `w-fit border-b-2 py-1 text-left text-sm font-semibold transition ${active ? 'border-[var(--color-terracotta)] text-[var(--color-forest)]' : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-[var(--color-forest)]'}`
}

export { AppLayout }
