import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { languageNames, supportedLanguages } from '../i18n/translations'
import { supabase } from '../lib/supabase'
import { getAuthenticatedUserRole } from '../lib/roles'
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
  const showStudentLinks = !user || Boolean(roleCheckComplete && roleCheck?.role === 'student' && !isAdmin)
  return (
    <div lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900">
      <Header route={route} onNavigate={onNavigate} isAdmin={isAdmin} isConsultant={isConsultant} roleCheckComplete={roleCheckComplete} showStudentLinks={showStudentLinks} />
      {isAdmin && ['essay-guide', 'sat-practice', 'common-app'].includes(route) && <div className="border-b border-[var(--color-border)] bg-white px-5 py-2 lg:px-8"><div className="mx-auto max-w-7xl"><button type="button" onClick={() => onNavigate('admin')} className="rounded-lg px-2 py-1 text-sm font-semibold text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]">← {t('admin.nav.overview')}</button></div></div>}
      {children}
      <Footer onNavigate={onNavigate} showStudentLinks={showStudentLinks} isConsultant={isConsultant} />
    </div>
  )
}

function Header({ route, onNavigate, isAdmin, isConsultant, roleCheckComplete, showStudentLinks }) {
  const { user, loading, signOut } = useAuth()
  const { language, setLanguage, t } = useLanguage()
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
    <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div className="flex min-h-20 items-center justify-between gap-4 py-3">
          <div className="flex shrink-0 items-center gap-4">
            <button type="button" onClick={() => goTo('')} className="flex flex-col items-start font-serif text-[1.2rem] font-semibold leading-[0.92] tracking-tight text-[var(--color-forest)]"><span>The '<span className="text-[var(--color-terracotta)]">U</span>'</span><span>Path</span></button>
            <label className="flex items-center gap-1.5 border-s border-slate-200 ps-3 text-xs font-medium text-slate-600">
              <svg aria-hidden="true" className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.6" ry="8"/><path d="M2.5 7h15M2.5 13h15"/></svg>
              <span className="sr-only">{t('language.label')}</span>
              <select aria-label={t('language.label')} value={language} onChange={(event) => setLanguage(event.target.value)} className="max-w-24 cursor-pointer border-0 bg-transparent py-1 text-xs font-semibold text-slate-700 outline-none">
                {supportedLanguages.map((code) => <option key={code} value={code}>{languageNames[code]}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="rounded-lg p-2 text-slate-700 md:hidden" aria-label={t('nav.toggle')} aria-expanded={menuOpen} aria-controls="main-navigation" onClick={() => setMenuOpen((open) => !open)}>
            <span aria-hidden="true" className="text-2xl">☰</span>
          </button>
          <nav id="main-navigation" aria-label={t('nav.main')} className={`${menuOpen ? 'block' : 'hidden'} absolute inset-x-0 top-full z-10 border-b border-slate-200 bg-white px-5 py-4 md:static md:block md:border-0 md:bg-transparent md:p-0`}>
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
              <button type="button" onClick={() => goTo('')} className={linkClass(route === '')}>{t('nav.home')}</button>
              {!isConsultant && navigation.filter(([href]) => !(href === 'consultation' && !showStudentLinks)).map(([href, label]) => <button type="button" key={href} onClick={() => goTo(href)} className={linkClass(route === href)}>{t(label)}</button>)}
              <div className="flex items-center gap-3 border-t border-slate-200 pt-3 md:border-0 md:pt-0">
                {user && <NotificationCenter />}
                {loading ? <span className="text-sm text-slate-400">{t('nav.checkingAccount')}</span> : user ? <>{roleCheckComplete && (isAdmin ? <button type="button" onClick={() => { if (route === 'admin') window.dispatchEvent(new Event('collegeprep-admin-home')); goTo('admin') }} className={linkClass(route === 'admin')}>{t('admin.nav.overview')}</button> : isConsultant ? <><button type="button" onClick={() => goTo('consultant')} className={linkClass(route === 'consultant')}>{t('consultant.portal.nav')}</button><button type="button" onClick={() => goTo('consultant/sessions')} className={linkClass(route === 'consultant/sessions')}>{t('consultant.portal.sessionsNav')}</button></> : showStudentLinks && <button type="button" onClick={() => goTo('dashboard')} className={linkClass(route === 'dashboard')}>{t('nav.dashboard')}</button>)}<span className="hidden max-w-36 truncate text-sm text-slate-500 lg:inline" title={user.email}>{user.email}</span><button type="button" disabled={signingOut} onClick={handleSignOut} className="rounded-full border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-60">{signingOut ? t('nav.signingOut') : t('nav.signOut')}</button></> : <><button type="button" onClick={() => goTo('auth/signin')} className="text-start text-sm font-semibold text-indigo-700">{t('nav.signIn')}</button><button type="button" onClick={() => goTo('auth/signup')} className="rounded-full bg-indigo-700 px-4 py-2 text-start text-sm font-semibold text-white">{t('nav.createAccount')}</button></>}
              </div>
              {signOutError && <span role="alert" className="text-sm text-rose-700">{signOutError}</span>}
            </div>
          </nav>
        </div>
      </div>
    </header>
  )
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
        <div>
          <h2 className="font-sans text-sm font-semibold text-white">{t('nav.getInvolved')}</h2>
          <div className="mt-4 flex flex-col items-start gap-3 text-sm text-white/75">
            {showStudentLinks && <button type="button" onClick={() => onNavigate('consultation')} className="hover:text-[var(--color-mustard)]">{t('nav.getHelp')}</button>}
            <span className="text-white/55" title="Volunteer contact information is not configured">{t('footer.volunteer')}</span>
            <button type="button" onClick={() => onNavigate('auth/signin')} className="hover:text-[var(--color-mustard)]">{t('nav.teamLogin')}</button>
          </div>
        </div>
      </div>
    </footer>
  )
}

function linkClass(active) {
  return `w-fit border-b-2 py-1 text-left text-sm font-semibold transition ${active ? 'border-[var(--color-terracotta)] text-[var(--color-forest)]' : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-[var(--color-forest)]'}`
}

export { AppLayout }
