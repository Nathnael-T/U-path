import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiRequest, fetchAllPages } from '../lib/api'
import { formatSessionDateTime } from '../lib/sessionTime'
import { getZonedDateKey } from '../lib/consultationAvailability'
import { groupAdminConsultationConflicts } from '../lib/adminConsultationConflictGroups'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'

const SESSION_STATUSES = ['awaiting_consultant', 'awaiting_student', 'scheduled', 'completed', 'cancelled', 'declined', 'rescheduled']
const REQUEST_STATUSES = ['new', 'under_review', 'completed', 'legacy', 'awaiting_consultant', 'awaiting_student', 'confirmed', 'declined', 'cancellation_requested', 'cancelled', 'schedule_conflict']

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
  const [filterRequestStatus, setFilterRequestStatus] = useState('all')
  const [filterDate, setFilterDate] = useState('')
  const [classifyId, setClassifyId] = useState('')
  const [classifySubjects, setClassifySubjects] = useState([])
  const [consultantSubjects, setConsultantSubjects] = useState({})
  const [selectedHistoryRequest, setSelectedHistoryRequest] = useState('')
  const [interactionHistory, setInteractionHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = useCallback(async (announceSuccess = false) => {
    setLoading(true)
    setError('')
    if (announceSuccess) setMessage('')
    try {
      const [catalogResult, consultationRequests, scheduleRequests, pendingConflicts, invitationResult] = await Promise.all([
        apiRequest('/api/consultations/subjects'),
        fetchAllPages('/api/consultations/admin/requests', 'requests'),
        fetchAllPages('/api/consultations/admin/schedule-change-requests', 'schedule_requests', { status: 'pending_admin' }),
        fetchAllPages('/api/consultations/admin/schedule-conflicts', 'conflicts', { status: 'needs_replacement' }),
        apiRequest('/api/consultant-recruitment/admin/invitations'),
      ])
      const acceptedConsultantIds = (invitationResult.invitations || [])
        .filter((invitation) => invitation.status === 'accepted' && invitation.invited_user_id)
        .map((invitation) => invitation.invited_user_id)
      const consultantIds = [...new Set([
        ...acceptedConsultantIds,
        ...scheduleRequests.map((scheduleRequest) => scheduleRequest.consultant_id),
        ...consultationRequests.flatMap((consultationRequest) => (consultationRequest.sessions || [])
          .map((session) => session.assigned_consultant_id)),
      ].filter(Boolean))]
      const schedules = await Promise.all(consultantIds.map(async (consultantId) => {
        const { schedule } = await apiRequest(`/api/consultations/admin/consultants/${consultantId}/schedule`)
        return schedule
      }))
      const activeConsultantSchedules = schedules.filter((schedule) => schedule.active)
      const sessionRows = consultationRequests.flatMap((consultationRequest) => (consultationRequest.sessions || []).map((session) => ({
        ...session,
        consultation_requests: {
          id: consultationRequest.id,
          topic: consultationRequest.topic,
          account_name: consultationRequest.user?.profile?.display_name || consultationRequest.user_id,
          workflow_status: consultationRequest.workflow_status,
          status: consultationRequest.status,
        },
        consultation_request_subjects: (consultationRequest.subjects || []).map((subject) => ({ subject_id: subject.subject_id })),
      })))
      const eventRows = sessionRows.flatMap((session) => (session.events || []).map((event) => ({ ...event, session_id: session.id })))
      const requestRows = consultationRequests.map((consultationRequest) => ({
        ...consultationRequest,
        account_name: consultationRequest.user?.profile?.display_name || consultationRequest.user_id,
        consultation_request_subjects: (consultationRequest.subjects || []).map((subject) => ({ subject_id: subject.subject_id })),
      }))

      setConsultants(activeConsultantSchedules.map(({ user_id, full_name, active }) => ({ user_id, full_name, active })))
      setConsultantSubjects(Object.fromEntries(activeConsultantSchedules.map((schedule) => [
        schedule.user_id,
        (schedule.subjects || []).map((subject) => subject.subject_id),
      ])))
      setSubjects(catalogResult.subjects || [])
      setChanges(scheduleRequests.map((scheduleRequest) => ({
        ...scheduleRequest,
        consultant_id: scheduleRequest.consultant_id,
        consultant: scheduleRequest.consultant,
        proposed_schedule: scheduleRequest.proposed_schedule || [],
      })))
      setConflicts(pendingConflicts.map((conflict) => ({
        ...conflict,
        consultation_sessions: {
          ...conflict.session,
          consultation_requests: conflict.session?.request,
        },
      })))
      setSessions(sessionRows)
      setRequests(requestRows)
      setEvents(eventRows)
      setHasLoaded(true)
      if (announceSuccess) setMessage('refreshed')
    } catch (loadError) {
      setError(loadError.message || 'loadError')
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
    setAssignedSubjects(consultantSubjects[selectedConsultant] || [])
  }, [consultantSubjects, selectedConsultant])

  useEffect(() => {
    if (!selectedHistoryRequest) {
      setInteractionHistory([])
      setHistoryError('')
      return undefined
    }

    let active = true
    setHistoryLoading(true)
    setHistoryError('')
    fetchAllPages(`/api/consultations/admin/requests/${selectedHistoryRequest}/interaction-history`, 'history')
      .then((history) => {
        if (active) setInteractionHistory(history)
      })
      .catch((historyLoadError) => {
        if (active) setHistoryError(historyLoadError.message || t('admin.workspace.historyError'))
      })
      .finally(() => {
        if (active) setHistoryLoading(false)
      })
    return () => { active = false }
  }, [selectedHistoryRequest, t])

  const consultantNames = useMemo(() => new Map(consultants.map((row) => [row.user_id, row.full_name])), [consultants])
  const filteredSessions = sessions.filter((session) => (filterConsultant === 'all' || session.assigned_consultant_id === filterConsultant)
    && (filterStatus === 'all' || session.status === filterStatus)
    && (filterRequestStatus === 'all' || (session.consultation_requests?.workflow_status || session.consultation_requests?.status) === filterRequestStatus)
    && (!filterDate || getZonedDateKey(session.starts_at, session.time_zone) === filterDate))
  const conflictGroups = groupAdminConsultationConflicts(conflicts)
  const filteredRequests = requests.filter((request) => (filterRequestStatus === 'all' || (request.workflow_status || request.status) === filterRequestStatus)
    && (filterConsultant === 'all' || (request.sessions || []).some((session) => session.assigned_consultant_id === filterConsultant)))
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
  const errorMessage = error
    ? ['loadError', 'actionError'].includes(error) ? t(`admin.workspace.${error}`) : error
    : ''
  const statusLabel = (status) => t(`admin.workspace.status.${status}`) || status.replaceAll('_', ' ')

  const saveSubjects = async () => {
    if (busy || !selectedConsultant) return
    setBusy(true); setError(''); setMessage('')
    try {
      const { subjects: savedSubjects } = await apiRequest(`/api/consultations/admin/consultants/${selectedConsultant}/subjects`, {
        method: 'PUT',
        body: { subject_ids: assignedSubjects },
      })
      setConsultantSubjects((current) => ({
        ...current,
        [selectedConsultant]: (savedSubjects || []).map((subject) => subject.subject_id),
      }))
      setMessage('qualifications.saved')
    } catch (saveError) {
      setError(saveError.message || 'actionError')
    } finally {
      setBusy(false)
    }
  }

  const decideSchedule = async (id, approve) => {
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await apiRequest(`/api/consultations/admin/schedule-change-requests/${id}/decision`, {
        method: 'POST',
        body: {
          approve,
          rejection_reason: approve ? null : 'Schedule change not approved.',
        },
      })
      setMessage(approve ? 'schedules.approved' : 'schedules.declined')
      await load()
    } catch (decisionError) {
      setError(decisionError.message || 'actionError')
    } finally {
      setBusy(false)
    }
  }

  const saveClassification = async () => {
    if (busy || !classifyId || !classifySubjects.length) return
    setBusy(true); setError(''); setMessage('')
    try {
      await apiRequest(`/api/consultations/requests/${classifyId}/subjects`, {
        method: 'PATCH',
        body: { subject_ids: classifySubjects },
      })
      setMessage('unmapped.saved')
      setClassifyId('')
      await load()
    } catch (classifyError) {
      setError(classifyError.message || 'actionError')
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
              ['awaitingConsultant', workloadSessions.filter((session) => session.operational_state === 'operational' && session.status === 'awaiting_consultant').length],
              ['awaitingStudent', workloadSessions.filter((session) => session.operational_state === 'operational' && session.status === 'awaiting_student').length],
              ['scheduled', workloadSessions.filter((session) => session.operational_state === 'operational' && session.status === 'scheduled').length],
            ].map(([key, count]) => <Card key={key}><p className="text-sm text-[var(--color-muted)]">{t(`admin.workspace.workload.${key}`)}</p><p className="mt-1 text-2xl font-semibold text-[var(--color-ink)]">{count}</p></Card>)}
          </section>
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.qualifications.title')}</h3>
              {activeConsultants.length === 0 ? <EmptyState className="mt-3" title={t('admin.workspace.qualifications.empty')} /> : <>
                <label className="mt-3 block text-sm font-semibold text-[var(--color-ink)]">{t('admin.workspace.qualifications.consultant')}
                  <select value={selectedConsultant} onChange={(event) => setSelectedConsultant(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]"><option value="">{t('admin.workspace.qualifications.choose')}</option>{activeConsultants.map((consultant) => <option key={consultant.user_id} value={consultant.user_id}>{consultant.full_name}</option>)}</select>
                </label>
                  {selectedConsultant && <><fieldset className="mt-4 grid gap-2 sm:grid-cols-2"><legend className="sr-only">{t('admin.workspace.qualifications.title')}</legend>{subjects.filter((subject) => subject.active).map((subject) => <label key={subject.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-[var(--color-canvas)] p-3 text-sm text-[var(--color-ink)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]"><input type="checkbox" checked={assignedSubjects.includes(subject.id)} onChange={() => setAssignedSubjects((current) => current.includes(subject.id) ? current.filter((id) => id !== subject.id) : [...current, subject.id])} className="h-4 w-4 accent-[var(--color-forest)]" />{subject.name}</label>)}</fieldset><Button type="button" className="mt-4" disabled={busy} onClick={saveSubjects}>{busy ? t('admin.workspace.qualifications.saving') : t('admin.workspace.qualifications.save')}</Button></>}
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
              <strong className="break-words text-[var(--color-ink)]">{request.topic || request.id}</strong><p className="mt-1 break-words text-xs text-[var(--color-muted)]">{request.account_name} · {statusLabel(request.workflow_status || request.status)}</p>
              <Button type="button" variant="quiet" align="start" className="mt-2 min-h-10 rounded-xl px-2 underline" onClick={() => { setClassifyId(request.id); setClassifySubjects((request.consultation_request_subjects || []).map((row) => row.subject_id)) }}>{t('admin.workspace.unmapped.review')}</Button>
              {classifyId === request.id && <div className="mt-3 border-t border-[var(--color-border)] pt-3"><fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-xs font-semibold">{t('admin.workspace.unmapped.review')}</legend>{subjects.filter((subject) => subject.active).map((subject) => <label key={subject.id} className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={classifySubjects.includes(subject.id)} onChange={() => setClassifySubjects((current) => current.includes(subject.id) ? current.filter((id) => id !== subject.id) : [...current, subject.id])} className="h-4 w-4 accent-[var(--color-forest)]" />{subject.name}</label>)}</fieldset><Button type="button" className="mt-3 min-h-10 px-4 py-2 text-xs" disabled={busy || !classifySubjects.length} onClick={saveClassification}>{t('admin.workspace.unmapped.save')}</Button></div>}
            </li>)}</ul>}
          </Card>

          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.conflicts.title')}</h3>
            <h4 className="mt-3 font-semibold text-[var(--color-ink)]">Operational conflicts · live scheduling attention</h4>
            {conflictGroups.operational.length === 0 ? <EmptyState className="mt-2" title="No operational conflicts need attention." /> : <ul className="mt-2 space-y-3">{conflictGroups.operational.map((conflict) => <li key={conflict.id} className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm">
              <p className="break-words"><strong>{consultantNames.get(conflict.consultant_id) || t('admin.workspace.consultantFallback')}</strong> · {conflict.consultation_sessions?.consultation_requests?.topic}</p><p className="mt-1 leading-6 text-[var(--color-muted)]">{formatAdminSession(conflict.consultation_sessions, language, t)}</p><p className="mt-2 text-xs font-medium">{t('admin.workspace.conflicts.next')}</p>
            </li>)}</ul>}
            <h4 className="mt-5 font-semibold text-[var(--color-ink)]">Historical evidence · read only</h4>
            {conflictGroups.history.length === 0 ? <EmptyState className="mt-2" title="No historical or unclassified conflicts." /> : <ul className="mt-2 space-y-3">{conflictGroups.history.map((conflict) => <li key={conflict.id} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 text-sm">
              <p className="break-words"><strong>{consultantNames.get(conflict.consultant_id) || t('admin.workspace.consultantFallback')}</strong> · {conflict.consultation_sessions?.consultation_requests?.topic}</p><p className="mt-1 text-xs font-semibold">{conflict.session?.operational_state || 'unclassified'} · read only</p><p className="mt-1 leading-6 text-[var(--color-muted)]">{formatAdminSession(conflict.consultation_sessions, language, t)}</p>
            </li>)}</ul>}
          </Card>

          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.appointments.title')}</h3>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <FilterSelect label={t('admin.workspace.filterConsultant')} value={filterConsultant} onChange={(event) => setFilterConsultant(event.target.value)}><option value="all">{t('admin.workspace.allConsultants')}</option>{consultants.map((consultant) => <option key={consultant.user_id} value={consultant.user_id}>{consultant.full_name}</option>)}</FilterSelect>
              <FilterSelect label={t('admin.workspace.filterStatus')} value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)}><option value="all">{t('admin.workspace.allStatuses')}</option>{SESSION_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}</FilterSelect>
              <FilterSelect label={t('admin.workspace.filterRequestStatus')} value={filterRequestStatus} onChange={(event) => setFilterRequestStatus(event.target.value)}><option value="all">{t('admin.workspace.allStatuses')}</option>{REQUEST_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}</FilterSelect>
              <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('admin.workspace.filterDate')}<input type="date" value={filterDate} onChange={(event) => setFilterDate(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /></label>
            </div>
            <p className="mt-3 text-xs leading-5 text-[var(--color-muted)]">{t('admin.workspace.timeZoneNote')}</p>
            {filteredSessions.length === 0 ? <EmptyState className="mt-4" title={t('admin.workspace.noMatches')} /> : <ul className="mt-4 divide-y divide-[var(--color-border)]">{filteredSessions.map((session) => <li key={session.id} className="flex min-w-0 flex-col gap-2 py-4 text-sm sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0"><p className="break-words font-semibold text-[var(--color-ink)]">{session.consultation_requests?.topic || t('consultation.topic')}</p><p className="mt-1 break-words text-xs text-[var(--color-muted)]">{session.consultation_requests?.account_name} · {consultantNames.get(session.assigned_consultant_id) || t('admin.workspace.consultantFallback')}</p></div>
              <div className="min-w-0 sm:max-w-[55%] sm:text-end"><span className="inline-flex rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-xs font-semibold text-[var(--color-forest)]">{statusLabel(session.status)}</span><p className="mt-1 text-xs font-semibold text-[var(--color-muted)]">{session.operational_state || 'unclassified'}</p><p className="mt-2 break-words text-[var(--color-muted)]">{formatAdminSession(session, language, t)}</p></div>
            </li>)}</ul>}
          </Card>
          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.workspace.interactionHistory.title')}</h3>
            <label className="mt-3 block max-w-xl text-sm font-semibold text-[var(--color-ink)]">{t('admin.workspace.interactionHistory.request')}
              <select value={selectedHistoryRequest} onChange={(event) => setSelectedHistoryRequest(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]"><option value="">{t('admin.workspace.interactionHistory.choose')}</option>{requests.map((request) => <option key={request.id} value={request.id}>{request.user?.profile?.display_name || request.user_id || request.id} · {new Date(request.created_at).toLocaleDateString(language)}</option>)}</select>
            </label>
            {historyLoading ? <LoadingState className="mt-4">{t('admin.workspace.interactionHistory.loading')}</LoadingState>
              : historyError ? <Feedback role="alert" variant="error" className="mt-4">{historyError}</Feedback>
                : !selectedHistoryRequest || interactionHistory.length === 0 ? <EmptyState className="mt-4" title={t('admin.workspace.interactionHistory.empty')} />
                  : <ol className="mt-4 divide-y divide-[var(--color-border)]">{interactionHistory.map((item) => <li key={`${item.type}-${item.id}`} className="py-3"><div className="flex flex-wrap items-baseline justify-between gap-3"><p className="font-semibold text-[var(--color-ink)]">{item.type === 'message' ? item.sender?.profile?.display_name || item.sender_user_id : t(`admin.workspace.activity.event.${item.event_type}`)}</p><time className="text-xs text-[var(--color-muted)]" dateTime={item.occurred_at}>{new Date(item.occurred_at).toLocaleString(language)}</time></div>{item.type === 'message' ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--color-muted)]">{item.content}</p> : <p className="mt-1 break-words text-sm text-[var(--color-muted)]">{item.previous_status ? `${statusLabel(item.previous_status)} → ${statusLabel(item.new_status)}` : statusLabel(item.new_status)}</p>}</li>)}</ol>}
          </Card>
          <Card>
            <h3 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('admin.nav.consultations')}</h3>
            {filteredRequests.length === 0 ? <EmptyState className="mt-4" title={t('admin.workspace.noRequests')} /> : <ul className="mt-4 divide-y divide-[var(--color-border)]">{filteredRequests.map((request) => {
              const requestSubjects = (request.subjects || []).map((item) => item.subject?.name).filter(Boolean)
              const assignedConsultants = [...new Set((request.sessions || []).map((session) => consultantNames.get(session.assigned_consultant_id)).filter(Boolean))]
              return <li key={request.id} className="py-3"><div className="flex flex-wrap items-baseline justify-between gap-2"><p className="break-words font-semibold text-[var(--color-ink)]">{request.topic || requestSubjects.join(', ') || request.id}</p><time className="text-xs text-[var(--color-muted)]" dateTime={request.created_at}>{new Date(request.created_at).toLocaleDateString(language)}</time></div><p className="mt-1 break-words text-sm text-[var(--color-muted)]">{request.account_name} · {statusLabel(request.workflow_status || request.status)}{assignedConsultants.length ? ` · ${assignedConsultants.join(', ')}` : ''}</p></li>
            })}</ul>}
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
