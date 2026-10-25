import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { formatSessionDateTime } from '../lib/sessionTime'
import { getZonedDateKey } from '../lib/consultationAvailability'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'

const SESSION_STATUSES = ['awaiting_consultant', 'awaiting_student', 'scheduled', 'completed', 'cancelled', 'declined', 'rescheduled']

function ConsultationAdminWorkspace() {
  const { t, language } = useLanguage()
  const [consultants, setConsultants] = useState([])
  const [subjects, setSubjects] = useState([])
  const [changes, setChanges] = useState([])
  const [conflicts, setConflicts] = useState([])
  const [sessions, setSessions] = useState([])
  const [events, setEvents] = useState([])
  const [requests, setRequests] = useState([])
  const [selectedConsultant, setSelectedConsultant] = useState('')
  const [assignedSubjects, setAssignedSubjects] = useState([])
  const [filterConsultant, setFilterConsultant] = useState('all')
  const [filterStatus, setFilterStatus] = useState('all')
  const [filterDate, setFilterDate] = useState('')
  const [classifyId, setClassifyId] = useState('')
  const [classifySubjects, setClassifySubjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [subjectsLoading, setSubjectsLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = useCallback(async (announceSuccess = false) => {
    setLoading(true)
    setError('')
    if (announceSuccess) setMessage('')
    try {
      const [profiles, catalog, scheduleRequests, pendingConflicts, bookings, consultationRequests] = await Promise.all([
        supabase.from('consultant_profiles').select('user_id,full_name,email,active').order('full_name'),
        supabase.from('consultation_subjects').select('id,name,active').order('sort_order'),
        supabase.from('consultant_schedule_change_requests').select('id,consultant_id,proposed_schedule,base_schedule_revision,status,requested_at').eq('status', 'pending').order('requested_at'),
        supabase.from('consultation_schedule_conflicts').select('id,consultant_id,session_id,status,created_at,consultation_sessions(id,starts_at,ends_at,time_zone,status,consultation_requests(id,topic,account_name))').eq('status', 'needs_replacement').order('created_at'),
        supabase.from('consultation_sessions').select('id,consultation_request_id,assigned_consultant_id,starts_at,ends_at,time_zone,status,consultation_requests(id,topic,account_name),consultation_request_subjects(subject_id)').order('starts_at', { ascending: false }),
        supabase.from('consultation_requests').select('id,account_name,topic,status,workflow_status,created_at,consultation_request_subjects(subject_id)').order('created_at', { ascending: false }),
      ])
      const failed = [profiles, catalog, scheduleRequests, pendingConflicts, bookings, consultationRequests].some((result) => result.error)
      if (failed) {
        setError('loadError')
        return
      }
      setConsultants(profiles.data || [])
      setSubjects(catalog.data || [])
      setChanges(scheduleRequests.data || [])
      setConflicts(pendingConflicts.data || [])
      setSessions(bookings.data || [])
      setRequests(consultationRequests.data || [])
      const sessionIds = (bookings.data || []).map((session) => session.id)
      if (sessionIds.length) {
        const { data: eventRows, error: eventError } = await supabase.from('consultation_session_events')
          .select('id,session_id,event_type,previous_status,new_status,related_session_id,occurred_at')
          .in('session_id', sessionIds)
          .order('occurred_at', { ascending: false })
        if (eventError) {
          setError('loadError')
          return
        }
        setEvents(eventRows || [])
      } else {
        setEvents([])
      }
      setHasLoaded(true)
      if (announceSuccess) setMessage('refreshed')
    } catch {
      setError('loadError')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!selectedConsultant) {
      setAssignedSubjects([])
      return undefined
    }
    let alive = true
    setSubjectsLoading(true)
    supabase.from('consultant_subjects').select('subject_id').eq('consultant_id', selectedConsultant)
      .then(({ data, error: queryError }) => {
        if (!alive) return
        setSubjectsLoading(false)
        if (queryError) setError('actionError')
        else setAssignedSubjects((data || []).map((row) => row.subject_id))
      }).catch(() => {
        if (alive) {
          setSubjectsLoading(false)
          setError('actionError')
        }
      })
    return () => { alive = false }
  }, [selectedConsultant])

  const consultantNames = useMemo(() => new Map(consultants.map((row) => [row.user_id, row.full_name])), [consultants])
  const filteredSessions = sessions.filter((session) => (filterConsultant === 'all' || session.assigned_consultant_id === filterConsultant)
    && (filterStatus === 'all' || session.status === filterStatus)
    && (!filterDate || getZonedDateKey(session.starts_at, session.time_zone) === filterDate))
  const workloadSessions = sessions.filter((session) => filterConsultant === 'all' || session.assigned_consultant_id === filterConsultant)
  const sessionById = new Map(sessions.map((session) => [session.id, session]))
  const filteredEvents = events.filter((event) => {
    const session = sessionById.get(event.session_id)
    return session
      && (filterConsultant === 'all' || session.assigned_consultant_id === filterConsultant)
      && (!filterDate || getZonedDateKey(session.starts_at, session.time_zone) === filterDate)
  })
  const unmapped = requests.filter((request) => !request.consultation_request_subjects?.length || request.workflow_status === 'legacy')
  const activeConsultants = consultants.filter((consultant) => consultant.active)
  const errorMessage = error ? t(`admin.workspace.${error}`) || t('admin.workspace.actionError') : ''
  const statusLabel = (status) => t(`admin.workspace.status.${status}`) || status.replaceAll('_', ' ')

  const saveSubjects = async () => {
    if (busy || !selectedConsultant) return
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: saveError } = await supabase.rpc('admin_set_consultant_subjects', { p_consultant_id: selectedConsultant, p_subject_ids: assignedSubjects })
      if (saveError) setError('actionError')
      else setMessage('qualifications.saved')
    } catch {
      setError('actionError')
    } finally {
      setBusy(false)
    }
  }

  const decideSchedule = async (id, approve) => {
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: decisionError } = await supabase.rpc('admin_decide_consultant_schedule_change', {
        p_request_id: id,
        p_approve: approve,
        p_rejection_reason: approve ? null : 'Schedule change not approved.',
      })
      if (decisionError) setError('actionError')
      else setMessage(approve ? 'schedules.approved' : 'schedules.declined')
      await load()
    } catch {
      setError('actionError')
    } finally {
      setBusy(false)
    }
  }

  const saveClassification = async () => {
    if (busy || !classifyId || !classifySubjects.length) return
    setBusy(true); setError(''); setMessage('')
    try {
      const { error: classifyError } = await supabase.rpc('admin_classify_consultation_request', { p_request_id: classifyId, p_subject_ids: classifySubjects })
      if (classifyError) setError('actionError')
      else {
        setMessage('unmapped.saved')
        setClassifyId('')
        await load()
      }
    } catch {
      setError('actionError')
    } finally {
      setBusy(false)
    }
  }

  return <section className="space-y-6" aria-labelledby="consultation-workspace-title">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-terracotta)]">{t('admin.workspace.eyebrow')}</p><h2 id="consultation-workspace-title" className="mt-2 font-serif text-3xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.title')}</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--color-muted)]">{t('admin.workspace.intro')}</p></div>
      <Button type="button" variant="secondary" onClick={() => load(true)} disabled={loading}>{t('admin.workspace.refresh')}</Button>
    </header>
    {errorMessage && <Feedback role="alert" variant="error">{errorMessage}</Feedback>}
    {message && <Feedback role="status" variant="success" aria-live="polite">{message === 'refreshed' ? t('admin.workspace.refreshed') : t(`admin.workspace.${message}`) || t('admin.workspace.actionError')}</Feedback>}
    {loading && hasLoaded && <LoadingState>{t('admin.workspace.refreshing')}</LoadingState>}
    {!hasLoaded && loading ? <Card><LoadingState>{t('admin.workspace.loading')}</LoadingState></Card>
      : !hasLoaded ? <Card><EmptyState title={t('admin.workspace.loadError')}><Button type="button" variant="secondary" className="mt-3" onClick={() => load()}>{t('admin.workspace.retry')}</Button></EmptyState></Card>
        : <div className="space-y-5" aria-busy={loading || busy}>
          <section aria-label={t('admin.workspace.workload.title')} className="grid gap-3 sm:grid-cols-3">
            {[
              ['awaitingConsultant', workloadSessions.filter((session) => session.status === 'awaiting_consultant').length],
              ['awaitingStudent', workloadSessions.filter((session) => session.status === 'awaiting_student').length],
              ['scheduled', workloadSessions.filter((session) => session.status === 'scheduled').length],
            ].map(([key, count]) => <Card key={key}><p className="text-sm text-[var(--color-muted)]">{t(`admin.workspace.workload.${key}`)}</p><p className="mt-1 text-2xl font-semibold text-[var(--color-ink)]">{count}</p></Card>)}
          </section>
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.qualifications.title')}</h3>
              {activeConsultants.length === 0 ? <EmptyState className="mt-3" title={t('admin.workspace.qualifications.empty')} /> : <>
                <label className="mt-3 block text-sm font-semibold text-[var(--color-ink)]">{t('admin.workspace.qualifications.consultant')}
                  <select value={selectedConsultant} onChange={(event) => setSelectedConsultant(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]"><option value="">{t('admin.workspace.qualifications.choose')}</option>{activeConsultants.map((consultant) => <option key={consultant.user_id} value={consultant.user_id}>{consultant.full_name} · {consultant.email}</option>)}</select>
                </label>
                {selectedConsultant && (subjectsLoading ? <LoadingState className="mt-4">{t('common.loading')}</LoadingState>
                  : <><fieldset className="mt-4 grid gap-2 sm:grid-cols-2"><legend className="sr-only">{t('admin.workspace.qualifications.title')}</legend>{subjects.filter((subject) => subject.active).map((subject) => <label key={subject.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-[var(--color-canvas)] p-3 text-sm text-[var(--color-ink)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]"><input type="checkbox" checked={assignedSubjects.includes(subject.id)} onChange={() => setAssignedSubjects((current) => current.includes(subject.id) ? current.filter((id) => id !== subject.id) : [...current, subject.id])} className="h-4 w-4 accent-[var(--color-forest)]" />{subject.name}</label>)}</fieldset><Button type="button" className="mt-4" disabled={busy} onClick={saveSubjects}>{busy ? t('admin.workspace.qualifications.saving') : t('admin.workspace.qualifications.save')}</Button></>)}
              </>}
            </Card>

            <Card>
              <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.schedules.title')}</h3>
              {changes.length === 0 ? <EmptyState className="mt-3" title={t('admin.workspace.schedules.empty')} /> : <ul className="mt-3 space-y-3">{changes.map((change) => <li key={change.id} className="rounded-2xl bg-[var(--color-canvas)] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2"><p className="font-semibold text-[var(--color-ink)]">{consultantNames.get(change.consultant_id) || t('admin.workspace.consultantFallback')}</p><time className="text-xs text-[var(--color-muted)]" dateTime={change.requested_at}>{new Date(change.requested_at).toLocaleString(language)}</time></div>
                <ul className="mt-3 space-y-1 text-sm text-[var(--color-muted)]">{(change.proposed_schedule || []).map((block, index) => <li key={index}>{formatWeekday(block.iso_weekday, language)} · {String(block.starts_local).slice(0, 5)}–{String(block.ends_local).slice(0, 5)} · {block.time_zone}</li>)}</ul>
                <div className="mt-4 flex flex-wrap gap-2"><Button type="button" disabled={busy} className="min-h-10 px-4 py-2 text-xs" onClick={() => decideSchedule(change.id, true)}>{t('admin.workspace.schedules.approve')}</Button><Button type="button" variant="secondary" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => decideSchedule(change.id, false)}>{t('admin.workspace.schedules.decline')}</Button></div>
              </li>)}</ul>}
            </Card>
          </div>

          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.unmapped.title')}</h3><p className="mt-1 text-sm leading-6 text-[var(--color-muted)]">{t('admin.workspace.unmapped.intro')}</p>
            {unmapped.length === 0 ? <EmptyState className="mt-3" title={t('admin.workspace.unmapped.empty')} /> : <ul className="mt-4 grid gap-3 md:grid-cols-2">{unmapped.map((request) => <li key={request.id} className="min-w-0 rounded-2xl bg-[var(--color-canvas)] p-4">
              <strong className="break-words text-[var(--color-ink)]">{request.topic}</strong><p className="mt-1 break-words text-xs text-[var(--color-muted)]">{request.account_name} · {statusLabel(request.workflow_status || request.status)}</p>
              <Button type="button" variant="quiet" align="start" className="mt-2 min-h-10 rounded-xl px-2 underline" onClick={() => { setClassifyId(request.id); setClassifySubjects((request.consultation_request_subjects || []).map((row) => row.subject_id)) }}>{t('admin.workspace.unmapped.review')}</Button>
              {classifyId === request.id && <div className="mt-3 border-t border-[var(--color-border)] pt-3"><fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-xs font-semibold">{t('admin.workspace.unmapped.review')}</legend>{subjects.filter((subject) => subject.active).map((subject) => <label key={subject.id} className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={classifySubjects.includes(subject.id)} onChange={() => setClassifySubjects((current) => current.includes(subject.id) ? current.filter((id) => id !== subject.id) : [...current, subject.id])} className="h-4 w-4 accent-[var(--color-forest)]" />{subject.name}</label>)}</fieldset><Button type="button" className="mt-3 min-h-10 px-4 py-2 text-xs" disabled={busy || !classifySubjects.length} onClick={saveClassification}>{t('admin.workspace.unmapped.save')}</Button></div>}
            </li>)}</ul>}
          </Card>

          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.conflicts.title')}</h3>
            {conflicts.length === 0 ? <EmptyState className="mt-3" title={t('admin.workspace.conflicts.empty')} /> : <ul className="mt-3 space-y-3">{conflicts.map((conflict) => <li key={conflict.id} className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm">
              <p className="break-words"><strong>{consultantNames.get(conflict.consultant_id) || t('admin.workspace.consultantFallback')}</strong> · {conflict.consultation_sessions?.consultation_requests?.topic}</p><p className="mt-1 leading-6 text-[var(--color-muted)]">{formatAdminSession(conflict.consultation_sessions, language, t)}</p><p className="mt-2 text-xs font-medium">{t('admin.workspace.conflicts.next')}</p>
            </li>)}</ul>}
          </Card>

          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.appointments.title')}</h3>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <FilterSelect label={t('admin.workspace.filterConsultant')} value={filterConsultant} onChange={(event) => setFilterConsultant(event.target.value)}><option value="all">{t('admin.workspace.allConsultants')}</option>{consultants.map((consultant) => <option key={consultant.user_id} value={consultant.user_id}>{consultant.full_name}</option>)}</FilterSelect>
              <FilterSelect label={t('admin.workspace.filterStatus')} value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)}><option value="all">{t('admin.workspace.allStatuses')}</option>{SESSION_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}</FilterSelect>
              <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('admin.workspace.filterDate')}<input type="date" value={filterDate} onChange={(event) => setFilterDate(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /></label>
            </div>
            <p className="mt-3 text-xs leading-5 text-[var(--color-muted)]">{t('admin.workspace.timeZoneNote')}</p>
            {filteredSessions.length === 0 ? <EmptyState className="mt-4" title={t('admin.workspace.noMatches')} /> : <ul className="mt-4 divide-y divide-[var(--color-border)]">{filteredSessions.map((session) => <li key={session.id} className="flex min-w-0 flex-col gap-2 py-4 text-sm sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0"><p className="break-words font-semibold text-[var(--color-ink)]">{session.consultation_requests?.topic || t('consultation.topic')}</p><p className="mt-1 break-words text-xs text-[var(--color-muted)]">{session.consultation_requests?.account_name} · {consultantNames.get(session.assigned_consultant_id) || t('admin.workspace.consultantFallback')}</p></div>
              <div className="min-w-0 sm:max-w-[55%] sm:text-end"><span className="inline-flex rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-xs font-semibold text-[var(--color-forest)]">{statusLabel(session.status)}</span><p className="mt-2 break-words text-[var(--color-muted)]">{formatAdminSession(session, language, t)}</p></div>
            </li>)}</ul>}
          </Card>
          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.activity.title')}</h3>
            <p className="mt-1 text-sm leading-6 text-[var(--color-muted)]">{t('admin.workspace.activity.description')}</p>
            {filteredEvents.length === 0 ? <EmptyState className="mt-4" title={t('admin.workspace.activity.empty')} /> : <ol className="mt-4 divide-y divide-[var(--color-border)]">
              {filteredEvents.map((event) => {
                const session = sessionById.get(event.session_id)
                const stateChange = event.previous_status
                  ? `${statusLabel(event.previous_status)} → ${statusLabel(event.new_status)}`
                  : statusLabel(event.new_status)
                return <li key={event.id} className="py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="font-semibold text-[var(--color-ink)]">{t(`admin.workspace.activity.event.${event.event_type}`)}</p>
                    <time className="text-xs text-[var(--color-muted)]" dateTime={event.occurred_at}>{formatAdminEventTime(event, session, language, t)}</time>
                  </div>
                  <p className="mt-1 break-words text-sm text-[var(--color-muted)]">{session?.consultation_requests?.topic || t('consultation.topic')} · {consultantNames.get(session?.assigned_consultant_id) || t('admin.workspace.consultantFallback')} · {stateChange}</p>
                </li>
              })}
            </ol>}
          </Card>
        </div>}
  </section>
}

function FilterSelect({ label, children, ...props }) {
  return <label className="block text-sm font-semibold text-[var(--color-ink)]">{label}<select className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" {...props}>{children}</select></label>
}

function formatWeekday(isoWeekday, language) {
  return new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, isoWeekday)))
}

function formatAdminSession(session, language, t) {
  if (!session?.starts_at || !session?.ends_at || !session?.time_zone) return t('admin.workspace.appointmentTimeUnavailable')
  try {
    const date = formatSessionDateTime(session.starts_at, session.time_zone, language, { dateStyle: 'medium' })
    const start = formatSessionDateTime(session.starts_at, session.time_zone, language, { timeStyle: 'short' })
    const end = formatSessionDateTime(session.ends_at, session.time_zone, language, { timeStyle: 'short' })
    const duration = Math.round((Date.parse(session.ends_at) - Date.parse(session.starts_at)) / 60_000)
    return `${date}, ${start}–${end} · ${duration} ${t('consultant.workflow.minutes')} · ${session.time_zone}`
  } catch {
    return t('admin.workspace.appointmentTimeUnavailable')
  }
}

function formatAdminEventTime(event, session, language, t) {
  try {
    return formatSessionDateTime(event.occurred_at, session.time_zone, language, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return t('admin.workspace.appointmentTimeUnavailable')
  }
}

export { ConsultationAdminWorkspace }
