import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { supabase } from '../lib/supabase'
import { formatSessionDateTime } from '../lib/sessionTime'
import { groupConsultantSessions, getConsultantSessionNextActionKey } from '../lib/consultantSessionGroups'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

function ConsultantDashboardPage({ route, onNavigate }) {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [access, setAccess] = useState({ userId: null, status: 'loading' })
  const [sessionData, setSessionData] = useState({ status: 'idle', sessions: [] })
  const [hoursStatus, setHoursStatus] = useState('idle')
  const [hours, setHours] = useState([])
  const [excludedHours, setExcludedHours] = useState([])
  const [scheduleDraft, setScheduleDraft] = useState({ iso_weekday: '1', starts_local: '09:00', ends_local: '17:00', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [actionMessage, setActionMessage] = useState('')
  const [now, setNow] = useState(Date.now())
  const sessionsView = route === 'consultant/sessions'

  useEffect(() => {
    let active = true
    if (!user?.id) {
      setAccess({ userId: null, status: 'denied' })
      return () => { active = false }
    }
    setAccess({ userId: user.id, status: 'loading' })
    getAuthenticatedUserRole(user.id).then(async ({ role, error }) => {
      if (!active) return
      if (error) setAccess({ userId: user.id, status: 'error' })
      else if (role !== 'consultant') setAccess({ userId: user.id, status: 'denied' })
      else {
        const { data: profile, error: profileError } = await supabase.from('consultant_profiles').select('user_id').eq('user_id', user.id).eq('active', true).maybeSingle()
        if (!active) return
        setAccess({ userId: user.id, status: profileError ? 'error' : profile ? 'allowed' : 'denied' })
      }
    }).catch(() => {
      if (active) setAccess({ userId: user.id, status: 'error' })
    })
    return () => { active = false }
  }, [user?.id])

  const currentStatus = user?.id === access.userId ? access.status : 'loading'

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const loadSessions = async () => {
    if (!supabase || !user?.id) {
      setSessionData({ status: 'error', sessions: [] })
      setHoursStatus('error')
      return
    }
    setSessionData((current) => ({ ...current, status: 'loading' }))
    setHoursStatus('loading')
    try {
      const { data, error } = await supabase.from('consultation_sessions')
        .select('id, consultation_request_id, assigned_consultant_id, starts_at, ends_at, time_zone, status, meeting_url, location, rescheduled_from, consultation_requests(id,topic,consultation_request_subjects(subject_id)), consultation_schedule_conflicts(id,status), consultation_cancellation_requests(id,status,requested_by)')
        .order('starts_at', { ascending: true })
      if (error) throw error
      const sessions = data ?? []
      setSessionData({ status: 'ready', sessions })
    } catch {
      setSessionData((current) => ({ ...current, status: 'error' }))
      setHoursStatus('error')
      return
    }
    try {
      const { data: workingHours, error: hoursError } = await supabase.from('consultant_working_hours')
        .select('id,iso_weekday,starts_local,ends_local,time_zone').eq('consultant_id', user.id).order('iso_weekday').order('starts_local')
      if (hoursError) throw hoursError
      setHours(workingHours || [])
      setExcludedHours([])
      setHoursStatus('ready')
    } catch {
      setHoursStatus('error')
    }
  }

  useEffect(() => {
    if (currentStatus === 'allowed') loadSessions()
  }, [currentStatus, user?.id])

  if (currentStatus === 'loading') return <PortalStatus title={t('consultant.portal.accessLoading')} />
  if (currentStatus === 'error') return <PortalStatus title={t('consultant.portal.accessErrorTitle')} message={t('consultant.portal.accessErrorBody')} alert />
  if (currentStatus !== 'allowed') return <PortalStatus title={t('consultant.portal.accessDeniedTitle')} message={t('consultant.portal.accessDeniedBody')} />

  const submitScheduleChange = async (event) => {
    event.preventDefault()
    if (scheduleBusy) return
    setScheduleBusy(true); setActionError(''); setActionMessage('')
    const proposed = [...hours.filter((hour) => !excludedHours.includes(hour.id)).map(({ iso_weekday, starts_local, ends_local, time_zone }) => ({ iso_weekday, starts_local: String(starts_local).slice(0, 5), ends_local: String(ends_local).slice(0, 5), time_zone })), { ...scheduleDraft, iso_weekday: Number(scheduleDraft.iso_weekday) }]
    try {
      const { error } = await supabase.rpc('submit_consultant_schedule_change', { p_proposed_schedule: proposed })
      if (error) setActionError('schedule.error')
      else setActionMessage('hours.success')
    } catch {
      setActionError('schedule.error')
    } finally {
      setScheduleBusy(false)
    }
  }

  const onSessionAction = async (session, name, values = {}) => {
    setActionError(''); setActionMessage('')
    try {
      let result
      if (name === 'decision') result = await supabase.rpc('consultant_decide_booking', { p_session_id: session.id, p_decision: values.decision, p_proposed_starts_at: values.starts_at || null, p_proposed_ends_at: values.ends_at || null, p_time_zone: values.time_zone || null })
      else if (name === 'cancel') result = await supabase.rpc('request_consultation_cancellation', { p_session_id: session.id, p_reason: null })
      else if (name === 'cancellation-response') result = await supabase.rpc('respond_to_consultation_cancellation', { p_cancellation_id: values.id, p_approve: values.approve })
      else if (name === 'conflict') result = await supabase.rpc('consultant_resolve_schedule_conflict', { p_conflict_id: values.id, p_proposed_starts_at: values.starts_at, p_proposed_ends_at: values.ends_at, p_time_zone: values.time_zone })
      else if (name === 'complete') result = await supabase.rpc('consultant_complete_consultation_session', { p_session_id: session.id })
      if (result?.error) {
        setActionError('action.error')
        return
      }
      setActionMessage('action.success')
      await loadSessions()
    } catch {
      setActionError('action.error')
    }
  }

  const feedbackError = actionError ? t(`consultant.workflow.${actionError}`) : ''
  const feedbackMessage = actionMessage ? t(`consultant.workflow.${actionMessage}`) : ''

  return <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6 sm:py-10 lg:px-8">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{t('consultant.portal.eyebrow')}</p>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div>
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-4xl">{t(sessionsView ? 'consultant.portal.sessionsTitle' : 'consultant.portal.title')}</h1>
        <p className="mt-3 max-w-3xl text-base leading-7 text-[var(--color-muted)]">{t('consultant.workflow.intro')}</p>
      </div></div>
    </header>

    <nav aria-label={t('consultant.portal.navigation')} className="mt-7 flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-4">
      <button type="button" aria-current={!sessionsView ? 'page' : undefined} onClick={() => onNavigate('consultant')} className={portalTabClass(!sessionsView)}>{t('consultant.portal.overviewNav')}</button>
      <button type="button" aria-current={sessionsView ? 'page' : undefined} onClick={() => onNavigate('consultant/sessions')} className={portalTabClass(sessionsView)}>{t('consultant.portal.sessionsNav')}</button>
    </nav>
    {feedbackError && <Feedback role="alert" variant="error" className="mt-4">{feedbackError}</Feedback>}
    {feedbackMessage && <Feedback role="status" variant="success" aria-live="polite" className="mt-4">{feedbackMessage}</Feedback>}

    {sessionsView
      ? <ConsultantSessions sessions={sessionData.sessions} status={sessionData.status} language={language} t={t} onRetry={loadSessions} now={now} onAction={onSessionAction} />
      : <div className="mt-7 space-y-6">
        <ConsultantOverview sessions={sessionData.sessions} status={sessionData.status} language={language} t={t} now={now} onOpenSessions={() => onNavigate('consultant/sessions')} onRetry={loadSessions} />
        <Card>
          <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.title')}</h2>
          <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('consultant.workflow.hours.description')}</p>
          {hoursStatus === 'loading' || hoursStatus === 'idle' ? <LoadingState className="mt-4">{t('common.loading')}</LoadingState>
            : hoursStatus === 'error' ? <><Feedback role="alert" variant="error" className="mt-4">{t('session.list.error')}</Feedback><Button type="button" variant="secondary" className="mt-3" onClick={loadSessions}>{t('session.list.retry')}</Button></>
              : hours.length ? <ul className="mt-4 grid gap-2 sm:grid-cols-2">{hours.map((hour) => <li key={hour.id} className="flex min-w-0 items-start gap-3 rounded-xl bg-[var(--color-canvas)] p-3 text-sm">
                <input id={`keep-hour-${hour.id}`} aria-label={t('consultant.workflow.hours.keep')} type="checkbox" checked={!excludedHours.includes(hour.id)} onChange={() => setExcludedHours((current) => current.includes(hour.id) ? current.filter((id) => id !== hour.id) : [...current, hour.id])} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                <label htmlFor={`keep-hour-${hour.id}`} className={`min-w-0 break-words ${excludedHours.includes(hour.id) ? 'text-[var(--color-muted)] line-through' : 'text-[var(--color-ink)]'}`}>{formatWeekday(hour.iso_weekday, language)} · {String(hour.starts_local).slice(0, 5)}–{String(hour.ends_local).slice(0, 5)} · {hour.time_zone}</label>
              </li>)}</ul> : <EmptyState className="mt-4" title={t('consultant.workflow.hours.empty')} />}
          <ScheduleRequest hours={hours} draft={scheduleDraft} setDraft={setScheduleDraft} busy={scheduleBusy} t={t} language={language} onSubmit={submitScheduleChange} />
        </Card>
      </div>}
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
          <div className="min-w-0"><p className="break-words font-semibold text-[var(--color-ink)]">{session.consultation_requests?.topic || t('consultant.workflow.request')}</p><p className="mt-1 text-xs text-[var(--color-muted)]">{formatConsultantSession(session, language)} · {session.time_zone}</p></div><p className="max-w-xl text-sm leading-6 text-[var(--color-muted)]">{t(getNextActionKey(session, now))}</p>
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
  return <section className="mt-7 space-y-6" aria-label={t('consultant.portal.sessionsTitle')}>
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
  const sessionStatusLabel = t(`consultant.workflow.status.${session.status}`) || session.status.replaceAll('_', ' ')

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

    {session.status === 'awaiting_consultant' && <div className="mt-4 flex flex-wrap gap-2"><Button type="button" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('decision', { decision: 'accept' })}>{t('consultant.workflow.action.accept')}</Button><Button type="button" disabled={busy} variant="secondary" className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('decision', { decision: 'decline' })}>{t('consultant.workflow.action.decline')}</Button></div>}
    {(session.status === 'awaiting_consultant' || session.status === 'scheduled' || hasConflict) && <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <Field label={t('consultant.workflow.action.newStart')} type="datetime-local" value={propose.starts} onChange={(value) => setPropose((current) => ({ ...current, starts: value }))} />
      <Field label={t('consultant.workflow.action.newEnd')} type="datetime-local" value={propose.ends} onChange={(value) => setPropose((current) => ({ ...current, ends: value }))} />
      <Field label={t('consultant.workflow.action.timeZone')} value={propose.timeZone} onChange={(value) => setPropose((current) => ({ ...current, timeZone: value }))} />
      <Button type="button" disabled={busy || !propose.starts || !propose.ends} className="min-h-10 w-fit px-4 py-2 text-sm" onClick={() => {
        try {
          const values = { starts_at: new Date(propose.starts).toISOString(), ends_at: new Date(propose.ends).toISOString(), time_zone: propose.timeZone }
          const conflict = session.consultation_schedule_conflicts?.find((item) => item.status === 'needs_replacement')
          perform(conflict ? 'conflict' : 'decision', conflict ? { id: conflict.id, ...values } : { decision: 'propose', ...values })
        } catch { setError('consultant.workflow.action.error') }
      }}>{hasConflict ? t('consultant.workflow.action.proposeConflict') : t('consultant.workflow.action.propose')}</Button>
    </div>}

    {session.status === 'scheduled' && <div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="secondary" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('cancel')}>{t('consultant.workflow.action.cancel')}</Button>{Date.parse(session.ends_at) <= now && <Button type="button" disabled={busy} className="min-h-10 px-4 py-2 text-sm" onClick={() => perform('complete')}>{t('consultant.workflow.action.complete')}</Button>}</div>}
    {(session.consultation_cancellation_requests || []).filter((item) => item.status === 'pending').map((item) => <div key={item.id} className="mt-3 flex flex-wrap gap-2"><Button type="button" disabled={busy || item.requested_by === session.assigned_consultant_id} className="min-h-10 px-4 py-2 text-xs" onClick={() => perform('cancellation-response', { id: item.id, approve: true })}>{t('consultant.workflow.action.approveCancellation')}</Button><Button type="button" variant="secondary" disabled={busy || item.requested_by === session.assigned_consultant_id} className="min-h-10 px-4 py-2 text-xs" onClick={() => perform('cancellation-response', { id: item.id, approve: false })}>{t('consultant.workflow.action.declineCancellation')}</Button></div>)}
    {error && <Feedback role="alert" variant="error" className="mt-3">{t(error)}</Feedback>}
  </Card>
}

function ScheduleRequest({ hours, draft, setDraft, busy, t, language, onSubmit }) {
  const overlapsHour = hours.some((hour) => Number(hour.iso_weekday) === Number(draft.iso_weekday)
    && String(hour.time_zone) === draft.time_zone
    && draft.starts_local < String(hour.ends_local).slice(0, 5)
    && draft.ends_local > String(hour.starts_local).slice(0, 5))
  return <form onSubmit={onSubmit} className="mt-5 border-t border-[var(--color-border)] pt-5">
    <h3 className="font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.submitTitle')}</h3>
    <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.day')}<select value={draft.iso_weekday} onChange={(event) => setDraft((current) => ({ ...current, iso_weekday: event.target.value }))} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{DAY_KEYS.map((day, index) => <option key={day} value={index + 1}>{formatWeekday(index + 1, language)}</option>)}</select></label>
      <Field label={t('consultant.workflow.hours.start')} type="time" required value={draft.starts_local} onChange={(value) => setDraft((current) => ({ ...current, starts_local: value }))} />
      <Field label={t('consultant.workflow.hours.end')} type="time" required value={draft.ends_local} onChange={(value) => setDraft((current) => ({ ...current, ends_local: value }))} />
      <Field label={t('consultant.workflow.hours.zone')} required value={draft.time_zone} onChange={(value) => setDraft((current) => ({ ...current, time_zone: value }))} />
    </div>
    <Button type="submit" disabled={busy || overlapsHour} className="mt-4">{busy ? t('consultant.workflow.hours.submitting') : t('consultant.workflow.hours.submit')}</Button>
  </form>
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

function formatWeekday(isoWeekday, language) {
  const date = new Date(Date.UTC(2024, 0, isoWeekday))
  return new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' }).format(date)
}

function portalTabClass(active) {
  return `min-h-10 rounded-full px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${active ? 'bg-[var(--color-forest)] text-white' : 'border border-[var(--color-border)] bg-white text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]'}`
}

function PortalStatus({ title, message, alert = false }) {
  return <main className="mx-auto max-w-3xl px-5 py-16 sm:px-6 sm:py-20"><Card className="p-7 text-center sm:p-10"><h1 className="font-serif text-3xl font-semibold text-[var(--color-ink)]">{title}</h1>{message && <p role={alert ? 'alert' : undefined} className="mx-auto mt-4 max-w-xl leading-7 text-[var(--color-muted)]">{message}</p>}</Card></main>
}

export { ConsultantDashboardPage }
