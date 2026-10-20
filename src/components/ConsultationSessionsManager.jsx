import { useCallback, useEffect, useRef, useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'
import { isValidSessionTimeZone, localDateTimeToIso } from '../lib/sessionTime'

function toLocalInput(value, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(value))
    const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
    return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`
  } catch {
    return ''
  }
}

function sessionRequest(session) {
  return Array.isArray(session.consultation_requests)
    ? session.consultation_requests[0]
    : session.consultation_requests
}

function rpcMessage(error, t, action) {
  const message = String(error?.message || '').toLowerCase()
  if (message.includes('does not have the consultant role')) return t('session.schedule.consultantIneligible')
  if (message.includes('overlapping scheduled session')) return t('session.admin.overlap')
  if (message.includes('valid iana time zone')) return t('session.schedule.validationTimeZone')
  if (message.includes('future start time')) return t('session.schedule.validationFuture')
  if (message.includes('only a scheduled session')) return t('session.admin.statusChanged')
  if (message.includes('cannot be completed before')) return t('session.admin.prematureComplete')
  if (message.includes('whole-minute')) return t('session.schedule.validationWholeMinute')
  return t(action === 'reschedule' ? 'session.admin.rescheduleError' : 'session.admin.statusError')
}

function isStaleSessionError(error) {
  const message = String(error?.message || '').toLowerCase()
  return message.includes('only a scheduled session')
    || message.includes('session status changed')
    || message.includes('not found')
}

function canCompleteSession(session, now) {
  const endsAt = Date.parse(session.ends_at)
  return Number.isFinite(endsAt) && endsAt <= now
}

function ConsultationSessionsManager({ consultants }) {
  const { t, language } = useLanguage()
  const [sessions, setSessions] = useState([])
  const [loadState, setLoadState] = useState('loading')
  const [savingId, setSavingId] = useState('')
  const [editingId, setEditingId] = useState('')
  const [operationMessage, setOperationMessage] = useState('')
  const [operationError, setOperationError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const operationLock = useRef(false)
  const fetchLock = useRef(false)

  const loadSessions = useCallback(async () => {
    if (fetchLock.current) return false
    fetchLock.current = true
    try {
      if (!supabase) {
        setLoadState('error')
        return false
      }
      setLoadState((current) => current === 'ready' ? 'refreshing' : 'loading')
      const { data, error } = await supabase.from('consultation_sessions')
        .select('id, consultation_request_id, assigned_consultant_id, starts_at, ends_at, time_zone, meeting_url, location, status, rescheduled_from, consultation_requests(id, account_name, account_email, topic)')
        .order('starts_at', { ascending: true })
      if (error) throw error
      setSessions(data ?? [])
      setLoadState('ready')
      return true
    } catch {
      setLoadState('error')
      return false
    } finally {
      fetchLock.current = false
    }
  }, [])

  useEffect(() => { loadSessions() }, [loadSessions])

  useEffect(() => {
    const nextEnd = Math.min(...sessions
      .filter((session) => session.status === 'scheduled')
      .map((session) => Date.parse(session.ends_at))
      .filter((end) => Number.isFinite(end) && end > now))
    if (!Number.isFinite(nextEnd)) return undefined
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextEnd - now + 10))
    return () => window.clearTimeout(timer)
  }, [sessions, now])

  const showMutationError = async (error, action) => {
    const originalMessage = rpcMessage(error, t, action)
    setOperationError(originalMessage)
    if (isStaleSessionError(error)) {
      const refreshed = await loadSessions()
      setOperationError(refreshed
        ? t('session.admin.staleRefreshed')
        : `${originalMessage} ${t('session.admin.refreshFailed')}`)
    }
  }

  const refreshInProgress = loadState === 'loading' || loadState === 'refreshing'

  const updateStatus = async (session, nextStatus) => {
    if (operationLock.current || !window.confirm(t(nextStatus === 'cancelled' ? 'session.admin.confirmCancel' : 'session.admin.confirmComplete'))) return
    operationLock.current = true
    setSavingId(session.id)
    setOperationMessage('')
    setOperationError('')
    try {
      const { data, error } = await supabase.rpc('admin_update_consultation_session_status', {
        p_session_id: session.id,
        p_new_status: nextStatus,
      })
      if (error || data !== true) {
        await showMutationError(error, 'status')
        return
      }
      setOperationMessage(t(nextStatus === 'cancelled' ? 'session.admin.cancelSuccess' : 'session.admin.completeSuccess'))
      if (!await loadSessions()) setOperationMessage(t('session.admin.operationRefreshFailed'))
    } catch {
      setOperationError(t('session.admin.statusError'))
    } finally {
      operationLock.current = false
      setSavingId('')
    }
  }

  const reschedule = async (session, values) => {
    if (operationLock.current) return false
    operationLock.current = true
    setSavingId(session.id)
    setOperationMessage('')
    setOperationError('')
    try {
      const { data, error } = await supabase.rpc('admin_reschedule_consultation_session', {
        p_session_id: session.id,
        p_assigned_consultant_id: values.consultantId,
        p_starts_at: values.startsAt,
        p_ends_at: values.endsAt,
        p_time_zone: values.timeZone,
        p_meeting_url: values.meetingUrl || null,
        p_location: values.location || null,
      })
      if (error || !data) {
        await showMutationError(error, 'reschedule')
        return false
      }
      setOperationMessage(t('session.admin.rescheduleSuccess'))
      setEditingId('')
      if (!await loadSessions()) setOperationMessage(t('session.admin.operationRefreshFailed'))
      return true
    } catch {
      setOperationError(t('session.admin.rescheduleError'))
      return false
    } finally {
      operationLock.current = false
      setSavingId('')
    }
  }

  const consultantNames = new Map(consultants.map((consultant) => [consultant.id, consultant.label]))

  return <section className="space-y-5" aria-labelledby="consultation-sessions-heading">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h2 id="consultation-sessions-heading" className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('session.admin.title')}</h2><p className="mt-2 text-sm leading-6 text-slate-600">{t('session.admin.intro')}</p></div><button type="button" disabled={refreshInProgress || Boolean(savingId)} onClick={loadSessions} className="w-fit rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold text-[var(--color-forest)] disabled:cursor-not-allowed disabled:opacity-60">{refreshInProgress ? t('session.admin.refreshing') : t('session.admin.refresh')}</button></div>
    {operationError && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{operationError}</p>}
    {operationMessage && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{operationMessage}</p>}
    {loadState === 'loading' && <p aria-live="polite" className="rounded-2xl border border-[var(--color-border)] bg-white p-5 text-slate-600">{t('session.admin.loading')}</p>}
    {loadState === 'error' && <div className="rounded-2xl border border-amber-200 bg-white p-5"><p role="alert" className="text-sm text-amber-900">{t('session.admin.loadError')}</p><button type="button" onClick={loadSessions} className="mt-3 rounded-full border border-[var(--color-border-strong)] px-4 py-2 text-sm font-semibold text-[var(--color-forest)]">{t('session.admin.retry')}</button></div>}
    {loadState === 'refreshing' && <p aria-live="polite" className="text-sm text-slate-600">{t('session.admin.refreshing')}</p>}
    {loadState === 'ready' && sessions.length === 0 && <p className="rounded-2xl border border-[var(--color-border)] bg-white p-5 text-slate-600">{t('session.admin.empty')}</p>}
    {loadState !== 'error' && sessions.length > 0 && <div className="space-y-4">{sessions.map((session) => {
      const request = sessionRequest(session)
      const consultantName = consultantNames.get(session.assigned_consultant_id) || t('session.admin.consultantId', { id: session.assigned_consultant_id })
      const endsAtTimestamp = Date.parse(session.ends_at)
      const endTimeValid = Number.isFinite(endsAtTimestamp)
      const completionAvailable = endTimeValid && canCompleteSession(session, now)
      const meetingUrl = /^https:\/\//i.test(session.meeting_url || '') ? session.meeting_url : ''
      return <article key={session.id} className="rounded-2xl border border-[var(--color-border)] bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold text-[var(--color-ink)]">{request?.topic || t('session.admin.unknownRequest')}</h3><p className="mt-1 text-sm text-slate-600">{request?.account_name || ''}{request?.account_email ? ` · ${request.account_email}` : ''}</p>{session.rescheduled_from && <p className="mt-1 text-xs text-slate-500">{t('session.admin.replacementFor', { id: session.rescheduled_from })}</p>}</div><span className="rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-xs font-semibold text-[var(--color-forest)]">{t(`session.status.${session.status}`)}</span></div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2"><AdminDetail label={t('session.admin.consultant')} value={consultantName} /><AdminDetail label={t('session.admin.date')} value={safeDate(session.starts_at, session.time_zone, language, t)} /><AdminDetail label={t('session.start')} value={safeTime(session.starts_at, session.time_zone, language, t)} /><AdminDetail label={t('session.end')} value={safeTime(session.ends_at, session.time_zone, language, t)} /><AdminDetail label={t('session.timeZone')} value={session.time_zone} />{meetingUrl && <div><dt className="font-semibold text-slate-700">{t('session.meeting')}</dt><dd className="mt-1 break-all"><a href={meetingUrl} target="_blank" rel="noreferrer" className="font-medium text-[var(--color-forest)] underline underline-offset-2">{meetingUrl}</a></dd></div>}{session.location && <AdminDetail label={t('session.location')} value={session.location} />}</dl>
        {session.status === 'scheduled' && <div className="mt-5 flex flex-wrap items-center gap-2"><button type="button" disabled={Boolean(savingId) || refreshInProgress} onClick={() => { setOperationError(''); setEditingId((current) => current === session.id ? '' : session.id) }} className="rounded-full border border-[var(--color-border-strong)] px-4 py-2 text-sm font-semibold text-[var(--color-forest)] disabled:cursor-not-allowed disabled:opacity-50">{editingId === session.id ? t('session.admin.closeReschedule') : t('session.admin.reschedule')}</button><button type="button" disabled={Boolean(savingId) || refreshInProgress} onClick={() => updateStatus(session, 'cancelled')} className="rounded-full border border-rose-300 px-4 py-2 text-sm font-semibold text-rose-800 disabled:cursor-not-allowed disabled:opacity-50">{savingId === session.id ? t('common.loading') : t('session.admin.cancel')}</button><button type="button" disabled={Boolean(savingId) || refreshInProgress || !completionAvailable} onClick={() => updateStatus(session, 'completed')} className="rounded-full bg-[var(--color-forest)] px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{savingId === session.id ? t('common.loading') : t('session.admin.complete')}</button>{!completionAvailable && <p className="basis-full text-xs text-slate-600">{endTimeValid ? t('session.admin.completeAfterEnd') : t('session.admin.invalidEndTime')}</p>}</div>}
        {session.status === 'scheduled' && editingId === session.id && <RescheduleForm session={session} consultants={consultants} saving={savingId === session.id || refreshInProgress} onCancel={() => setEditingId('')} onSubmit={(values) => reschedule(session, values)} t={t} />}
      </article>
    })}</div>}
  </section>
}

function RescheduleForm({ session, consultants, saving, onCancel, onSubmit, t }) {
  const [error, setError] = useState('')
  const [form, setForm] = useState({
    consultantId: session.assigned_consultant_id,
    startsAt: toLocalInput(session.starts_at, session.time_zone),
    endsAt: toLocalInput(session.ends_at, session.time_zone),
    timeZone: session.time_zone,
    meetingUrl: session.meeting_url || '',
    location: session.location || '',
  })
  const update = (key) => (event) => { setError(''); setForm((current) => ({ ...current, [key]: event.target.value })) }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    const timeZone = form.timeZone.trim()
    if (!form.consultantId || !form.startsAt || !form.endsAt || !timeZone) { setError(t('session.schedule.validationRequired')); return }
    if (!isValidSessionTimeZone(timeZone)) { setError(t('session.schedule.validationTimeZone')); return }
    if (form.meetingUrl.trim() && !/^https:\/\//i.test(form.meetingUrl.trim())) { setError(t('session.schedule.validationUrl')); return }
    let startsAt
    let endsAt
    try {
      startsAt = localDateTimeToIso(form.startsAt, timeZone)
      endsAt = localDateTimeToIso(form.endsAt, timeZone)
    } catch {
      setError(t('session.schedule.validationTime'))
      return
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) { setError(t('session.schedule.validationRange')); return }
    if (Date.parse(startsAt) <= Date.now()) { setError(t('session.schedule.validationFuture')); return }
    if ((Date.parse(endsAt) - Date.parse(startsAt)) % 60_000 !== 0) { setError(t('session.schedule.validationWholeMinute')); return }
    const ok = await onSubmit({ consultantId: form.consultantId, startsAt, endsAt, timeZone, meetingUrl: form.meetingUrl.trim(), location: form.location.trim() })
    if (!ok) return
  }

  return <form onSubmit={submit} className="mt-5 space-y-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4" aria-label={t('session.admin.rescheduleForm')}>
    <div><h4 className="font-semibold text-[var(--color-ink)]">{t('session.admin.rescheduleForm')}</h4><p className="mt-1 text-xs leading-5 text-slate-600">{t('session.admin.rescheduleNote')}</p></div>
    <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.consultant')}<select required value={form.consultantId} onChange={update('consultantId')} className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]"><option value="">{t('session.schedule.chooseConsultant')}</option>{consultants.map((consultant) => <option key={consultant.id} value={consultant.id}>{consultant.label}</option>)}</select>{consultants.length === 0 && <span className="mt-1 block text-xs font-normal text-slate-600">{t('session.schedule.noConsultants')}</span>}</label>
    <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm font-semibold text-slate-700">{t('session.schedule.start')}<input required type="datetime-local" value={form.startsAt} onChange={update('startsAt')} className="mt-1.5 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label><label className="block text-sm font-semibold text-slate-700">{t('session.schedule.end')}<input required type="datetime-local" value={form.endsAt} onChange={update('endsAt')} className="mt-1.5 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label></div>
    <p className="-mt-2 text-xs leading-5 text-slate-600">{t('session.schedule.dstFoldNote')}</p>
    <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.timeZone')}<input required value={form.timeZone} onChange={update('timeZone')} maxLength={100} autoCapitalize="none" spellCheck="false" className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
    <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.meetingUrl')}<input type="url" value={form.meetingUrl} onChange={update('meetingUrl')} maxLength={2000} inputMode="url" className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
    <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.location')}<input value={form.location} onChange={update('location')} maxLength={500} className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
    {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="submit" disabled={saving || consultants.length === 0} className="rounded-full bg-[var(--color-forest)] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{saving ? t('session.admin.rescheduling') : t('session.admin.submitReschedule')}</button><button type="button" disabled={saving} onClick={onCancel} className="rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-50">{t('common.cancel')}</button></div>
  </form>
}

function AdminDetail({ label, value }) { return <div><dt className="font-semibold text-slate-700">{label}</dt><dd className="mt-1 break-words text-slate-600">{value}</dd></div> }
function safeDate(value, zone, language, t) { if (!Number.isFinite(Date.parse(value))) return t('session.admin.invalidDate'); try { return new Intl.DateTimeFormat(language, { timeZone: zone, dateStyle: 'full' }).format(new Date(value)) } catch { return new Date(value).toLocaleDateString(language) } }
function safeTime(value, zone, language, t) { if (!Number.isFinite(Date.parse(value))) return t('session.admin.invalidDate'); try { return new Intl.DateTimeFormat(language, { timeZone: zone, timeStyle: 'short' }).format(new Date(value)) } catch { return new Date(value).toLocaleTimeString(language) } }

export { ConsultationSessionsManager }
