import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { supabase } from '../lib/supabase'
import { formatSessionDateTime } from '../lib/sessionTime'

function ConsultantDashboardPage({ route, onNavigate }) {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [access, setAccess] = useState({ userId: null, status: 'loading' })
  const [sessionData, setSessionData] = useState({ status: 'idle', sessions: [] })
  const sessionsView = route === 'consultant/sessions'

  useEffect(() => {
    let active = true
    if (!user?.id) {
      setAccess({ userId: null, status: 'denied' })
      return () => { active = false }
    }

    setAccess({ userId: user.id, status: 'loading' })
    getAuthenticatedUserRole(user.id).then(({ role, error }) => {
      if (!active) return
      if (error) setAccess({ userId: user.id, status: 'error' })
      else setAccess({ userId: user.id, status: role === 'consultant' ? 'allowed' : 'denied' })
    }).catch(() => {
      if (active) setAccess({ userId: user.id, status: 'error' })
    })

    return () => { active = false }
  }, [user?.id])

  const currentStatus = user?.id === access.userId ? access.status : 'loading'

  const loadSessions = async () => {
    if (!supabase || !user?.id) {
      setSessionData({ status: 'error', sessions: [] })
      return
    }
    setSessionData((current) => ({ ...current, status: 'loading' }))
    try {
      const { data, error } = await supabase.from('consultation_sessions')
        .select('id, starts_at, ends_at, time_zone, status, meeting_url, location')
        .order('starts_at', { ascending: true })
      if (error) throw error
      setSessionData({ status: 'ready', sessions: data ?? [] })
    } catch {
      setSessionData({ status: 'error', sessions: [] })
    }
  }

  useEffect(() => {
    if (sessionsView && currentStatus === 'allowed') loadSessions()
  }, [sessionsView, currentStatus, user?.id])

  if (currentStatus === 'loading') {
    return <PortalStatus title={t('consultant.portal.accessLoading')} />
  }
  if (currentStatus === 'error') {
    return <PortalStatus title={t('consultant.portal.accessErrorTitle')} message={t('consultant.portal.accessErrorBody')} alert />
  }
  if (currentStatus !== 'allowed') {
    return <PortalStatus title={t('consultant.portal.accessDeniedTitle')} message={t('consultant.portal.accessDeniedBody')} />
  }

  return (
    <main className="mx-auto max-w-6xl px-5 py-10 sm:px-6 sm:py-14 lg:px-8">
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{t('consultant.portal.eyebrow')}</p>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-serif text-4xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-5xl">{t(sessionsView ? 'consultant.portal.sessionsTitle' : 'consultant.portal.title')}</h1>
          <p className="mt-4 max-w-3xl text-base leading-7 text-slate-600">{t('consultant.portal.intro')}</p>
        </div>
      </div>

      <nav aria-label={t('consultant.portal.navigation')} className="mt-8 flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-4">
        <button type="button" aria-current={!sessionsView ? 'page' : undefined} onClick={() => onNavigate('consultant')} className={portalTabClass(!sessionsView)}>{t('consultant.portal.overviewNav')}</button>
        <button type="button" aria-current={sessionsView ? 'page' : undefined} onClick={() => onNavigate('consultant/sessions')} className={portalTabClass(sessionsView)}>{t('consultant.portal.sessionsNav')}</button>
      </nav>

      {sessionsView ? (
        <ConsultantSessions sessions={sessionData.sessions} status={sessionData.status} language={language} t={t} onRetry={loadSessions} />
      ) : (
        <section className="mt-7 grid gap-5 md:grid-cols-2" aria-label={t('consultant.portal.overviewNav')}>
          <article className="rounded-3xl border border-[var(--color-border)] bg-white p-6 shadow-sm sm:p-8">
            <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.sessionsCardTitle')}</h2>
            <p className="mt-3 leading-7 text-slate-600">{t('consultant.portal.sessionsCardBody')}</p>
            <button type="button" onClick={() => onNavigate('consultant/sessions')} className="mt-6 rounded-full bg-[var(--color-forest)] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[var(--color-forest-dark)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('consultant.portal.sessionsNav')}</button>
          </article>
          <article className="rounded-3xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-6 sm:p-8">
            <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.gettingStartedTitle')}</h2>
            <p className="mt-3 leading-7 text-slate-600">{t('consultant.portal.gettingStartedBody')}</p>
          </article>
        </section>
      )}
    </main>
  )
}

function ConsultantSessions({ sessions, status, language, t, onRetry }) {
  if (status === 'loading' || status === 'idle') return <section aria-live="polite" className="mt-7 rounded-3xl border border-[var(--color-border)] bg-white p-6 text-slate-600 shadow-sm">{t('session.list.loading')}</section>
  if (status === 'error') return <section className="mt-7 rounded-3xl border border-amber-200 bg-white p-6 shadow-sm"><p role="alert" className="text-amber-900">{t('session.list.error')}</p><button type="button" onClick={onRetry} className="mt-4 rounded-full border border-[var(--color-border-strong)] px-4 py-2 text-sm font-semibold text-[var(--color-forest)]">{t('session.list.retry')}</button></section>
  if (sessions.length === 0) return <section className="mt-7 rounded-3xl border border-[var(--color-border)] bg-white p-6 shadow-sm sm:p-9"><h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('session.list.emptyTitle')}</h2><p className="mt-3 max-w-2xl leading-7 text-slate-600">{t('session.list.emptyBody')}</p></section>
  return <section className="mt-7 space-y-4" aria-label={t('consultant.portal.sessionsTitle')}>
    {sessions.map((session) => <SessionCard key={session.id} session={session} language={language} t={t} />)}
  </section>
}

function SessionCard({ session, language, t }) {
  const date = safeFormat(session.starts_at, session.time_zone, language, { dateStyle: 'full' })
  const start = safeFormat(session.starts_at, session.time_zone, language, { timeStyle: 'short' })
  const end = safeFormat(session.ends_at, session.time_zone, language, { timeStyle: 'short' })
  const safeMeetingUrl = /^https:\/\//i.test(session.meeting_url || '') ? session.meeting_url : null
  return <article className="rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-7">
    <div className="flex flex-wrap items-start justify-between gap-3"><h2 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{date}</h2><span className="rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-xs font-semibold text-[var(--color-forest)]">{t(`session.status.${session.status}`)}</span></div>
    <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
      <SessionDetail label={t('session.start')} value={start} />
      <SessionDetail label={t('session.end')} value={end} />
      <SessionDetail label={t('session.timeZone')} value={session.time_zone} />
      {safeMeetingUrl && <div><dt className="font-semibold text-slate-700">{t('session.meeting')}</dt><dd className="mt-1 break-all"><a href={safeMeetingUrl} target="_blank" rel="noreferrer" className="font-medium text-[var(--color-forest)] underline underline-offset-2">{safeMeetingUrl}</a></dd></div>}
      {session.location && <SessionDetail label={t('session.location')} value={session.location} />}
    </dl>
  </article>
}

function SessionDetail({ label, value }) { return <div><dt className="font-semibold text-slate-700">{label}</dt><dd className="mt-1 break-words text-slate-600">{value}</dd></div> }

function safeFormat(value, timeZone, language, options) {
  try { return formatSessionDateTime(value, timeZone, language, options) } catch { return new Date(value).toLocaleString(language) }
}

function portalTabClass(active) {
  return `rounded-full px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${active ? 'bg-[var(--color-forest)] text-white' : 'border border-[var(--color-border)] bg-white text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]'}`
}

function PortalStatus({ title, message, alert = false }) {
  return (
    <main className="mx-auto max-w-3xl px-5 py-16 sm:px-6 sm:py-20">
      <section className="rounded-3xl border border-[var(--color-border)] bg-white p-7 text-center shadow-sm sm:p-10">
        <h1 className="font-serif text-3xl font-semibold text-[var(--color-ink)]">{title}</h1>
        {message && <p role={alert ? 'alert' : undefined} className="mx-auto mt-4 max-w-xl leading-7 text-slate-600">{message}</p>}
      </section>
    </main>
  )
}

export { ConsultantDashboardPage }
