import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { apiRequest, fetchAllPages } from '../lib/api'
import { formatSessionDateTime, localDateTimeToIso } from '../lib/sessionTime'
import { groupConsultantSessions, getConsultantSessionNextActionKey } from '../lib/consultantSessionGroups'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'

function ConsultantDashboardPage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [access, setAccess] = useState({ userId: null, status: 'loading' })
  const [sessionData, setSessionData] = useState({ status: 'idle', sessions: [] })
  const [actionError, setActionError] = useState('')
  const [actionMessage, setActionMessage] = useState('')
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    let active = true
    if (!user?.id) {
      setAccess({ userId: null, status: 'denied' })
      return () => { active = false }
    }
    setAccess({ userId: user.id, status: 'loading' })
    const { role, error } = getAuthenticatedUserRole(user)
    if (error || role !== 'consultant') {
      setAccess({ userId: user.id, status: 'denied' })
      return () => { active = false }
    }
    apiRequest('/api/consultations/consultant/schedule').then(() => {
      if (active) setAccess({ userId: user.id, status: 'allowed' })
    }).catch((scheduleError) => {
      if (active) setAccess({ userId: user.id, status: scheduleError.status === 403 || scheduleError.status === 404 ? 'denied' : 'error' })
    })
    return () => { active = false }
  }, [user?.id])

  const currentStatus = user?.id === access.userId ? access.status : 'loading'

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const loadSessions = async () => {
    if (!user?.id) {
      setSessionData({ status: 'error', sessions: [] })
      return
    }
    setSessionData((current) => ({ ...current, status: 'loading' }))
    try {
      const [sessionRows, conflicts] = await Promise.all([
        fetchAllPages('/api/consultations/sessions', 'sessions'),
        fetchAllPages('/api/consultations/consultant/schedule-conflicts', 'conflicts', { status: 'needs_replacement' }),
      ])
      const scheduledSessions = sessionRows.filter((session) => session.operational_state === 'operational' && session.status === 'scheduled')
      const cancellations = await Promise.all(scheduledSessions.map(async (session) => [
        session.id,
        await fetchAllPages(`/api/consultations/sessions/${session.id}/cancellations`, 'cancellations', { status: 'pending' }),
      ]))
      const conflictBySession = new Map()
      conflicts.forEach((conflict) => {
        const rows = conflictBySession.get(conflict.session_id) || []
        rows.push({ id: conflict.id, status: conflict.status })
        conflictBySession.set(conflict.session_id, rows)
      })
      const cancellationBySession = new Map(cancellations)
      const sessions = sessionRows.map((session) => ({
        ...session,
        consultation_requests: {
          ...session.request,
          consultation_request_subjects: session.request?.subjects || [],
        },
        consultation_schedule_conflicts: conflictBySession.get(session.id) || [],
        consultation_cancellation_requests: cancellationBySession.get(session.id) || [],
      }))
      setSessionData({ status: 'ready', sessions })
    } catch (loadError) {
      setActionError(loadError.message)
      setSessionData((current) => ({ ...current, status: 'error' }))
    }
  }

  useEffect(() => {
    if (currentStatus === 'allowed') loadSessions()
  }, [currentStatus, user?.id])

  if (currentStatus === 'loading') return <ConsultantLoadingSkeleton message={t('consultant.portal.accessLoading')} />
  if (currentStatus === 'error') return <PortalStatus title={t('consultant.portal.accessErrorTitle')} message={t('consultant.portal.accessErrorBody')} alert />
  if (currentStatus !== 'allowed') return <PortalStatus title={t('consultant.portal.accessDeniedTitle')} message={t('consultant.portal.accessDeniedBody')} />

  const onSessionAction = async (session, name, values = {}) => {
    setActionError(''); setActionMessage('')
    try {
      if (name === 'decision') await apiRequest(`/api/consultations/sessions/${session.id}/consultant-decision`, { method: 'POST', body: values })
      else if (name === 'cancel') await apiRequest(`/api/consultations/sessions/${session.id}/cancellations`, { method: 'POST', body: { reason: null } })
      else if (name === 'cancellation-response') await apiRequest(`/api/consultations/cancellations/${values.id}/decision`, { method: 'POST', body: { approve: values.approve } })
      else if (name === 'conflict') await apiRequest(`/api/consultations/consultant/schedule-conflicts/${values.id}/resolve`, { method: 'POST', body: { starts_at: values.starts_at, ends_at: values.ends_at, time_zone: values.time_zone } })
      else if (name === 'complete') await apiRequest(`/api/consultations/sessions/${session.id}/complete`, { method: 'POST' })
      setActionMessage('action.success')
      await loadSessions()
    } catch (actionError) {
      setActionError(actionError.message || 'action.error')
    }
  }

  const feedbackError = actionError || ''
  const feedbackMessage = actionMessage ? t(`consultant.workflow.${actionMessage}`) : ''

  return <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6 sm:py-10 lg:px-8">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{t('consultant.portal.eyebrow')}</p>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div>
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-4xl">{t('consultant.portal.title')}</h1>
        <p className="mt-3 max-w-3xl text-base leading-7 text-[var(--color-muted)]">{t('consultant.workflow.intro')}</p>
      </div></div>
    </header>

    {feedbackError && <Feedback role="alert" variant="error" className="mt-4">{feedbackError}</Feedback>}
    {feedbackMessage && <Feedback role="status" variant="success" aria-live="polite" className="mt-4">{feedbackMessage}</Feedback>}

    <div className="mt-7 space-y-6">
        <ConsultantOverview sessions={sessionData.sessions} status={sessionData.status} language={language} t={t} now={now} onOpenSessions={() => document.getElementById('consultant-session-list')?.scrollIntoView({ behavior: 'smooth' })} onRetry={loadSessions} />
        <ConsultantSessions sessions={sessionData.sessions} status={sessionData.status} language={language} t={t} onRetry={loadSessions} now={now} onAction={onSessionAction} />
    </div>
  </main>
}

function ConsultantOverview({ sessions, status, language, t, now, onOpenSessions, onRetry }) {
  if (status === 'loading' || status === 'idle') return <Card><LoadingState>{t('session.list.loading')}</LoadingState></Card>
  if (status === 'error') return <Card><Feedback role="alert" variant="error">{t('session.list.error')}</Feedback><Button type="button" variant="secondary" className="mt-4" onClick={onRetry}>{t('session.list.retry')}</Button></Card>
  const groups = groupConsultantSessions(sessions, now)
  const actionItems = [...groups.conflicts, ...groups.incoming, ...groups.followUp]
    .filter((session, index, rows) => rows.findIndex((row) => row.id === session.id) === index)
  const waitingCancellation = sessions.filter((session) => session.status === 'scheduled'
    && (session.consultation_cancellation_requests || []).some((item) => item.status === 'pending' && item.requested_by !== session.assigned_consultant_id))
  const needsAttention = [...actionItems, ...waitingCancellation].filter((session, index, rows) => rows.findIndex((row) => row.id === session.id) === index).slice(0, 4)
  const summary = [
    ['incoming', groups.incoming.length + groups.conflicts.length],
    ['waitingStudent', groups.waitingStudent.length],
    ['upcoming', groups.upcoming.length],
    ['followUp', groups.followUp.length],
  ]
  return <section aria-labelledby="consultant-session-overview" className="space-y-5">
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 id="consultant-session-overview" className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.workflow.sessionsOverview')}</h2><p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('consultant.workflow.intro')}</p></div><Button type="button" variant="secondary" onClick={onOpenSessions}>{t('consultant.workflow.openSessions')}</Button></div>
      <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">{summary.map(([group, count]) => <div key={group} className="rounded-2xl bg-[var(--color-canvas)] p-4"><p className="text-sm text-[var(--color-muted)]">{t(`consultant.workflow.${group}`)}</p><p className="mt-1 text-2xl font-semibold text-[var(--color-ink)]">{count}</p></div>)}</div>
    </Card>
    {sessions.length === 0 ? <EmptyState title={t('consultant.workflow.noSessions')} /> : <>
      <Card>
        <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t(needsAttention.length ? 'consultant.workflow.incoming' : 'consultant.workflow.upcoming')}</h3>
        {needsAttention.length === 0 ? <p className="mt-2 text-sm text-[var(--color-muted)]">{t('consultant.workflow.next.none')}</p> : <ul className="mt-3 divide-y divide-[var(--color-border)]">{needsAttention.map((session) => <li key={session.id} className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0"><p className="break-words font-semibold text-[var(--color-ink)]">{session.consultation_requests?.topic || t('consultant.workflow.request')}</p><p className="mt-1 text-xs text-[var(--color-muted)]">{formatConsultantSession(session, language)} · {session.time_zone}</p></div><p className="max-w-xl text-sm leading-6 text-[var(--color-muted)]">{t(getConsultantSessionNextActionKey(session, now))}</p>
        </li>)}</ul>}
      </Card>
      {groups.upcoming.length > 0 && <Card><h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('consultant.workflow.upcoming')}</h3><ul className="mt-3 divide-y divide-[var(--color-border)]">{groups.upcoming.slice(0, 4).map((session) => <li key={session.id} className="flex min-w-0 flex-col gap-1 py-3 sm:flex-row sm:justify-between"><span className="break-words font-medium">{session.consultation_requests?.topic || t('consultant.workflow.request')}</span><span className="text-sm text-[var(--color-muted)]">{formatConsultantSession(session, language)} · {session.time_zone}</span></li>)}</ul></Card>}
    </>}
  </section>
}

function ConsultantSessions({ sessions, status, language, t, onRetry, now, onAction }) {
  if (status === 'loading' || status === 'idle') return <Card className="mt-7"><LoadingState>{t('session.list.loading')}</LoadingState></Card>
  if (status === 'error') return <Card className="mt-7"><Feedback role="alert" variant="error">{t('session.list.error')}</Feedback><Button type="button" variant="secondary" className="mt-4" onClick={onRetry}>{t('session.list.retry')}</Button></Card>
  if (sessions.length === 0) return <Card className="mt-7"><EmptyState title={t('session.list.emptyTitle')}>{t('session.list.emptyBody')}</EmptyState></Card>
  const groups = groupConsultantSessions(sessions, now)
  const sections = [
    ['conflicts', 'consultant.workflow.conflicts'], ['incoming', 'consultant.workflow.incoming'], ['waitingStudent', 'consultant.workflow.waitingStudent'],
    ['upcoming', 'consultant.workflow.upcoming'], ['followUp', 'consultant.workflow.followUp'], ['history', 'consultant.workflow.history'],
  ]
  return <section id="consultant-session-list" className="mt-7 scroll-mt-24 space-y-6" aria-label={t('consultant.portal.sessionsTitle')}>
    {sections.filter(([group]) => groups[group].length > 0).map(([group, titleKey]) => <section key={group} aria-labelledby={`session-group-${group}`} className="space-y-3">
      <div className="flex items-center justify-between gap-3"><h2 id={`session-group-${group}`} className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t(titleKey)}</h2><span className="rounded-full bg-[var(--color-canvas)] px-3 py-1 text-xs font-semibold text-[var(--color-muted)]">{groups[group].length}</span></div>
      <div className="space-y-3">{groups[group].map((session) => <SessionCard key={session.id} session={session} language={language} t={t} now={now} onAction={onAction} />)}</div>
    </section>)}
  </section>
}

function SessionCard({ session, language, t, onAction, now }) {
  const [propose, setPropose] = useState({ starts: '', ends: '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const date = safeFormat(session.starts_at, session.time_zone, language, { dateStyle: 'full' })
  const start = safeFormat(session.starts_at, session.time_zone, language, { timeStyle: 'short' })
  const end = safeFormat(session.ends_at, session.time_zone, language, { timeStyle: 'short' })
  const duration = Math.round((Date.parse(session.ends_at) - Date.parse(session.starts_at)) / 60_000)
  const safeMeetingUrl = /^https:\/\//i.test(session.meeting_url || '') ? session.meeting_url : null
  const hasConflict = session.consultation_schedule_conflicts?.some((conflict) => conflict.status === 'needs_replacement')
  const nextActionKey = getConsultantSessionNextActionKey(session, now)
  const sessionStatusLabel = `${session.operational_state === 'historical' ? 'Historical · ' : ''}${t(`consultant.workflow.status.${session.status}`) || session.status.replaceAll('_', ' ')}`
  const isOperational = session.operational_state === 'operational'

  const perform = async (name, values) => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await onAction(session, name, values)
    } catch {
      setError('consultant.workflow.action.error')
    } finally {
      setBusy(false)
    }
  }

  return <Card as="article" className="p-4 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{date}</h3><span className="rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-xs font-semibold text-[var(--color-forest)]">{sessionStatusLabel}</span></div>
    <dl className="mt-4 grid min-w-0 gap-3 text-sm sm:grid-cols-2">
      <SessionDetail label={t('session.start')} value={start} /><SessionDetail label={t('session.end')} value={end} />
      <SessionDetail label={t('consultant.workflow.duration')} value={`${duration} ${t('consultant.workflow.minutes')}`} /><SessionDetail label={t('session.timeZone')} value={session.time_zone} />
      {safeMeetingUrl && <div className="min-w-0"><dt className="font-semibold text-[var(--color-ink)]">{t('session.meeting')}</dt><dd className="mt-1 break-all"><a href={safeMeetingUrl} target="_blank" rel="noreferrer" className="font-medium text-[var(--color-forest)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{safeMeetingUrl}</a></dd></div>}
      {session.location && <SessionDetail label={t('session.location')} value={session.location} />}
    </dl>
    <p className="mt-3 break-words text-sm text-[var(--color-muted)]">{t('consultant.workflow.request')}: {session.consultation_requests?.topic} · {t('consultant.workflow.subjects')}: {(session.consultation_requests?.consultation_request_subjects || []).map((item) => item.subject_id).join(', ') || t('consultant.workflow.unmapped')}</p>
    <Feedback variant={nextActionKey === 'consultant.workflow.next.none' || nextActionKey === 'consultant.workflow.next.wait' || nextActionKey === 'consultant.workflow.next.waitCancellation' || nextActionKey === 'consultant.workflow.next.upcoming' ? 'info' : 'warning'} className="mt-4"><strong>{t('consultant.workflow.next')}:</strong> {t(nextActionKey)}</Feedback>

    {isOperational && session.status === 'awaiting_consultant' && <div className="mt-4 flex flex-wrap gap-2"><Button type="button" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('decision', { decision: 'accept' })}>{t('consultant.workflow.action.accept')}</Button><Button type="button" disabled={busy} variant="secondary" className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('decision', { decision: 'decline' })}>{t('consultant.workflow.action.decline')}</Button></div>}
    {isOperational && (session.status === 'awaiting_consultant' || session.status === 'scheduled' || hasConflict) && <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <Field label={t('consultant.workflow.action.newStart')} type="datetime-local" value={propose.starts} onChange={(value) => setPropose((current) => ({ ...current, starts: value }))} />
      <Field label={t('consultant.workflow.action.newEnd')} type="datetime-local" value={propose.ends} onChange={(value) => setPropose((current) => ({ ...current, ends: value }))} />
      <Field label={t('consultant.workflow.action.timeZone')} value={propose.timeZone} onChange={(value) => setPropose((current) => ({ ...current, timeZone: value }))} />
      <Button type="button" disabled={busy || !propose.starts || !propose.ends} className="min-h-10 w-fit px-4 py-2 text-sm" onClick={() => {
        try {
          const startsAt = localDateTimeToIso(propose.starts, propose.timeZone)
          const endsAt = localDateTimeToIso(propose.ends, propose.timeZone)
          if (Date.parse(endsAt) <= Date.parse(startsAt)) {
            setError('consultant.workflow.action.invalidInterval')
            return
          }
          const values = { starts_at: startsAt, ends_at: endsAt, time_zone: propose.timeZone }
          const conflict = session.consultation_schedule_conflicts?.find((item) => item.status === 'needs_replacement')
          perform(conflict ? 'conflict' : 'decision', conflict ? { id: conflict.id, ...values } : { decision: 'propose', ...values })
        } catch (conversionError) {
          if (conversionError.message === 'invalid-time-zone') setError('consultant.workflow.action.invalidTimeZone')
          else if (conversionError.message === 'ambiguous-local-time') setError('consultant.workflow.action.ambiguousLocalTime')
          else if (conversionError.message === 'invalid-local-time') setError('consultant.workflow.action.invalidLocalTime')
          else setError('consultant.workflow.action.error')
        }
      }}>{hasConflict ? t('consultant.workflow.action.proposeConflict') : t('consultant.workflow.action.propose')}</Button>
    </div>}

    {isOperational && session.status === 'scheduled' && <div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="secondary" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('cancel')}>{t('consultant.workflow.action.cancel')}</Button>{Date.parse(session.ends_at) <= now && <Button type="button" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('complete')}>{t('consultant.workflow.action.complete')}</Button>}</div>}
    {isOperational && (session.consultation_cancellation_requests || []).filter((item) => item.status === 'pending').map((item) => <div key={item.id} className="mt-3 flex flex-wrap gap-2"><Button type="button" disabled={busy || item.requested_by === session.assigned_consultant_id} className="min-h-10 px-4 py-2 text-xs" onClick={() => perform('cancellation-response', { id: item.id, approve: true })}>{t('consultant.workflow.action.approveCancellation')}</Button><Button type="button" variant="secondary" disabled={busy || item.requested_by === session.assigned_consultant_id} className="min-h-10 px-4 py-2 text-xs" onClick={() => perform('cancellation-response', { id: item.id, approve: false })}>{t('consultant.workflow.action.declineCancellation')}</Button></div>)}
    {error && <Feedback role="alert" variant="error" className="mt-3">{t(error)}</Feedback>}
  </Card>
}

function Field({ label, onChange, ...props }) {
  return <label className="block min-w-0 text-sm font-semibold text-[var(--color-ink)]">{label}<input onChange={(event) => onChange(event.target.value)} className="mt-1 block min-h-11 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)]" {...props} /></label>
}

function SessionDetail({ label, value }) {
  return <div className="min-w-0"><dt className="font-semibold text-[var(--color-ink)]">{label}</dt><dd className="mt-1 break-words text-[var(--color-muted)]">{value}</dd></div>
}

function safeFormat(value, timeZone, language, options) {
  try { return formatSessionDateTime(value, timeZone, language, options) } catch { return `${new Date(value).toISOString()} (UTC)` }
}

function formatConsultantSession(session, language) {
  return `${safeFormat(session.starts_at, session.time_zone, language, { dateStyle: 'medium' })}, ${safeFormat(session.starts_at, session.time_zone, language, { timeStyle: 'short' })}–${safeFormat(session.ends_at, session.time_zone, language, { timeStyle: 'short' })}`
}

function PortalStatus({ title, message, alert = false }) {
  return <main className="mx-auto max-w-3xl px-5 py-16 sm:px-6 sm:py-20"><Card className="p-7 text-center sm:p-10"><h1 className="font-serif text-3xl font-semibold text-[var(--color-ink)]">{title}</h1>{message && <p role={alert ? 'alert' : undefined} className="mx-auto mt-4 max-w-xl leading-7 text-[var(--color-muted)]">{message}</p>}</Card></main>
}

function ConsultantLoadingSkeleton({ message }) {
  return <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 sm:px-6 sm:py-10 lg:px-8" aria-busy="true">
    <LoadingState>{message}</LoadingState>
    <div aria-hidden="true" className="mt-6 animate-pulse space-y-5">
      <div className="h-9 w-2/3 rounded-lg bg-slate-200" />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[1, 2, 3, 4].map((item) => <div key={item} className="h-24 rounded-2xl bg-white" />)}</div>
      <div className="grid gap-5 lg:grid-cols-2"><div className="min-h-56 rounded-3xl bg-white" /><div className="min-h-56 rounded-3xl bg-white" /></div>
      <div className="min-h-56 rounded-3xl bg-white" />
    </div>
  </main>
}

export { ConsultantDashboardPage }
