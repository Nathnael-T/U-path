import { useEffect, useState } from 'react'
import { apiRequest, fetchAllPages } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { subjectLabels } from '../data/satQuestions'
import { useLanguage } from '../context/LanguageContext'
import { formatOpportunityDate, isDateOnly } from '../lib/opportunityFilters'
import { formatSessionDateTime } from '../lib/sessionTime'

function StudentDashboardPage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [data, setData] = useState({ attempts: [], applications: [], consultations: [], opportunities: [], bookmarks: [], sessions: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [bookmarkError, setBookmarkError] = useState('')
  const [satError, setSatError] = useState('')
  const [opportunitiesError, setOpportunitiesError] = useState('')
  const [applicationsError, setApplicationsError] = useState('')
  const [removingBookmarkId, setRemovingBookmarkId] = useState(null)
  const [sessionError, setSessionError] = useState(false)

  useEffect(() => {
    if (!user) {
      setLoading(false)
      return undefined
    }

    let active = true
    setLoading(true)
    const loadDashboard = async () => {
      let legacy = { attempts: [], applications: [], opportunities: [], bookmarks: [] }
      setSatError('')
      setApplicationsError('')
      setOpportunitiesError('')
      setBookmarkError('')

      const [attemptsResult, applicationsResult, opportunitiesResult, bookmarksResult] = await Promise.allSettled([
        fetchAllPages('/api/practice/attempts', 'attempts'),
        fetchAllPages('/api/opportunities/applications', 'applications'),
        fetchAllPages('/api/opportunities', 'opportunities'),
        fetchAllPages('/api/opportunities/bookmarks', 'bookmarks'),
      ])
      if (attemptsResult.status === 'fulfilled') legacy.attempts = attemptsResult.value.slice(0, 5)
      else setSatError(t('sat.error.attempts'))
      if (applicationsResult.status === 'fulfilled') legacy.applications = applicationsResult.value.slice(0, 10)
      else setApplicationsError(t('opportunities.error.applications'))
      if (opportunitiesResult.status === 'fulfilled') legacy.opportunities = opportunitiesResult.value
      else setOpportunitiesError(t('opportunities.error.load'))
      if (bookmarksResult.status === 'fulfilled') {
        legacy.bookmarks = bookmarksResult.value.map((item) => ({
          opportunity_id: item.opportunity_id,
          created_at: item.created_at,
          opportunity: item.opportunity,
        }))
      } else {
        setBookmarkError(t('op.discovery.bookmarksError'))
      }

      let consultations = []
      let sessions = []
      let sessionsUnavailable = false
      try {
        [consultations, sessions] = await Promise.all([
          fetchAllPages('/api/consultations/requests', 'requests'),
          fetchAllPages('/api/consultations/sessions', 'sessions'),
        ])
      } catch {
        sessionsUnavailable = true
      }

      if (!active) return
      setError('')
      setSessionError(sessionsUnavailable)
      setData({ ...legacy, consultations, sessions })
      setLoading(false)
    }

    loadDashboard().catch(() => {
      if (!active) return
      setError(t('dashboard.error.load'))
      setSessionError(true)
      setLoading(false)
    })
    return () => { active = false }
  }, [user, t])

  const removeBookmark = async (opportunityId) => {
    if (removingBookmarkId) return
    setRemovingBookmarkId(opportunityId)
    setBookmarkError('')
    try {
      await apiRequest(`/api/opportunities/bookmarks/${opportunityId}`, { method: 'DELETE' })
    } catch {
      setBookmarkError(t('op.discovery.saveError'))
      return
    } finally {
      setRemovingBookmarkId(null)
    }
    setData((current) => ({ ...current, bookmarks: current.bookmarks.filter((item) => item.opportunity_id !== opportunityId) }))
  }

  if (loading) return <main className="mx-auto max-w-6xl px-6 py-16 lg:px-8"><p className="text-slate-600">{t('dashboard.loading')}</p></main>

  const opportunityNames = Object.fromEntries(data.opportunities.map((item) => [item.id, item.title]))
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">{t('dashboard.eyebrow')}</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight">{t('dashboard.title')}</h1>
      <p className="mt-5 text-lg text-slate-600">{t('dashboard.intro')}</p>
      {error && <p role="alert" className="mt-6 rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{error}</p>}
      {satError && <p role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{satError}</p>}
      {applicationsError && <p role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{applicationsError}</p>}
      {opportunitiesError && <p role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{opportunitiesError}</p>}
      {sessionError && <p role="status" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{t('session.student.unavailable')}</p>}
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <DashboardCard title={t('dashboard.sat')} link="#sat-practice" linkLabel={t('dashboard.practiceNow')}>
          {data.attempts.length === 0 ? <p className="text-sm text-slate-600">{t('dashboard.noAttempts')}</p> : <ul className="space-y-3">{data.attempts.map((attempt) => <li key={attempt.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{subjectLabels[attempt.subject] || attempt.subject}</p><p className="mt-1 text-slate-600">{t('dashboard.correctOf', { correct: attempt.correct_count, answered: attempt.answered_count })}</p><p className="mt-1 text-xs text-slate-500">{new Date(attempt.completed_at).toLocaleDateString(language)}</p></li>)}</ul>}
        </DashboardCard>
        <DashboardCard title={t('dashboard.applications')} link="#opportunities" linkLabel={t('dashboard.exploreOpportunities')}>
          {data.applications.length === 0 ? <p className="text-sm text-slate-600">{t('dashboard.noApplications')}</p> : <ul className="space-y-3">{data.applications.map((application) => <li key={application.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{opportunityNames[application.opportunity_id] || t('dashboard.applicationFallback')}</p><p className="mt-1 text-slate-600">{t('dashboard.status', { status: t(`status.${application.status}`) })}</p><p className="mt-1 text-xs text-slate-500">{new Date(application.created_at).toLocaleDateString(language)}</p></li>)}</ul>}
        </DashboardCard>
        <DashboardCard title={t('dashboard.consultations')} link="#consultation" linkLabel={t('dashboard.requestSupport')}>
          {data.consultations.length === 0 ? <p className="text-sm text-slate-600">{t('dashboard.noConsultations')}</p> : <ul className="space-y-3">{data.consultations.map((request) => <li key={request.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{request.topic}</p><p className="mt-1 text-slate-600">Consultation: {(request.workflow_status || request.status).replaceAll('_', ' ')}</p><p className="mt-1 text-xs text-slate-500">{new Date(request.created_at).toLocaleDateString(language)}</p><StudentSessions sessions={data.sessions.filter((session) => session.consultation_request_id === request.id)} language={language} t={t} /></li>)}</ul>}
        </DashboardCard>
      </div>
      <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8" aria-labelledby="saved-opportunities-heading">
        <h2 id="saved-opportunities-heading" className="text-2xl font-bold">{t('op.discovery.savedTitle')}</h2>
        {bookmarkError && <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{bookmarkError}</p>}
        {!bookmarkError && data.bookmarks.length === 0 && <p className="mt-4 text-sm text-slate-600">{t('op.discovery.noSaved')}</p>}
        {data.bookmarks.length > 0 && <ul className="mt-4 divide-y divide-slate-100">{data.bookmarks.map((item) => <li key={item.opportunity_id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">{item.opportunity?.title || t('op.discovery.noLongerListed')}</p>{item.opportunity && <p className="mt-1 text-sm text-slate-600">{item.opportunity.organization}{isDateOnly(item.opportunity.deadline) ? ` · ${t('opportunities.deadline', { date: formatOpportunityDate(item.opportunity.deadline, language) })}` : ''}</p>}</div><button type="button" disabled={removingBookmarkId === item.opportunity_id} onClick={() => removeBookmark(item.opportunity_id)} aria-label={t('op.discovery.removeSaved')} className="w-fit rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">{removingBookmarkId === item.opportunity_id ? t('common.loading') : t('op.discovery.removeSaved')}</button></li>)}</ul>}
      </section>
      <section aria-labelledby="links-heading" className="mt-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h2 id="links-heading" className="text-2xl font-bold">{t('dashboard.keepPreparing')}</h2>
        <div className="mt-5 flex flex-wrap gap-3">{[['#sat-practice', 'dashboard.link.sat'], ['#common-app', 'dashboard.link.commonApp'], ['#essay-guide', 'dashboard.link.essay'], ['#opportunities', 'dashboard.link.opportunities'], ['#consultation', 'dashboard.link.consultation']].map(([href, key]) => <a key={href} href={href} className="rounded-full border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">{t(key)}</a>)}</div>
      </section>
    </main>
  )
}

function DashboardCard({ title, link, linkLabel, children }) {
  return <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm"><div className="flex items-start justify-between gap-3"><h2 className="text-xl font-bold">{title}</h2><a href={link} className="text-sm font-semibold text-indigo-700 hover:text-indigo-900">{linkLabel}</a></div><div className="mt-5">{children}</div></section>
}

function StudentSessions({ sessions, language, t }) {
  return <div className="mt-3 border-t border-[var(--color-border)] pt-3">
    <h3 className="font-semibold text-slate-700">{t('session.student.title')}</h3>
    {sessions.length === 0 ? <p className="mt-1 text-xs text-slate-600">{t('session.student.empty')}</p> : <ul className="mt-2 space-y-2">{sessions.map((session) => {
      const start = formatStudentSessionDateTime(session.starts_at, session.time_zone, language)
      const end = formatStudentSessionDateTime(session.ends_at, session.time_zone, language, { timeStyle: 'short' })
      const duration = Math.round((Date.parse(session.ends_at) - Date.parse(session.starts_at)) / 60_000)
      const meetingUrl = session.operational_state === 'operational' && /^https:\/\//i.test(session.meeting_url || '') ? session.meeting_url : null
      return <li key={session.id} className="rounded-lg border border-[var(--color-border)] bg-white p-2.5">
        <p className="font-medium text-slate-800">{t('session.student.time', { start, end })}</p>
        <p className="mt-1 text-xs text-slate-600">{session.operational_state === 'historical' ? 'Historical · read only · ' : ''}{t(`session.status.${session.status}`)} · {duration} minutes · {session.time_zone}</p>
        {meetingUrl && <a href={meetingUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block break-all text-xs font-semibold text-[var(--color-forest)] underline underline-offset-2">{t('session.meeting')}</a>}
        {session.location && <p className="mt-1 text-xs text-slate-600">{t('session.location')}: {session.location}</p>}
      </li>
    })}</ul>}
  </div>
}

function formatStudentSessionDateTime(value, timeZone, language, options = { dateStyle: 'medium', timeStyle: 'short' }) {
  try { return formatSessionDateTime(value, timeZone, language, options) } catch { return `${new Date(value).toISOString()} (UTC)` }
}

export { StudentDashboardPage }
