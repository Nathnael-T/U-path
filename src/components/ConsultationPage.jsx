import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { apiRequest, fetchAllPages } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'
import { BOOKING_DURATION_CHOICES, getConsultantDateOptions, getSlotSelectionKey, getUtcRangeForZonedDate, getZonedDateKey } from '../lib/consultationAvailability'
import { canAdvanceBookingStep } from '../lib/consultationBookingFlow'
import { getConsultationSubjectLabel } from '../lib/consultationSubjects'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'

const blank = { account_name: '', topic: '', grade_level: '', intended_term: '', target_countries: '', background: '', questions: '', contact_method: 'Email', contact_detail: '' }
const STEPS = ['subjects', 'slots', 'details', 'review']

function ConsultationPage() {
  const { user, profile } = useAuth()
  const { t, language } = useLanguage()
  const [form, setForm] = useState({ ...blank, account_name: profile?.display_name || '' })
  const [subjects, setSubjects] = useState([])
  const [subjectsLoading, setSubjectsLoading] = useState(true)
  const [subjectsError, setSubjectsError] = useState(false)
  const [catalogRefresh, setCatalogRefresh] = useState(0)
  const [selected, setSelected] = useState([])
  const [duration, setDuration] = useState(60)
  const [availabilityIndex, setAvailabilityIndex] = useState([])
  const [consultantId, setConsultantId] = useState('')
  const [selectedDate, setSelectedDate] = useState('')
  const [slots, setSlots] = useState([])
  const [requests, setRequests] = useState([])
  const [requestsLoading, setRequestsLoading] = useState(true)
  const [conflicts, setConflicts] = useState([])
  const [conflictPreferenceDrafts, setConflictPreferenceDrafts] = useState({})
  const [conflictBusyId, setConflictBusyId] = useState('')
  const [conflictError, setConflictError] = useState('')
  const [proposalSlots, setProposalSlots] = useState({})
  const [selectedSlot, setSelectedSlot] = useState('')
  const [availabilityLoading, setAvailabilityLoading] = useState(false)
  const [slotsLoading, setSlotsLoading] = useState(false)
  const [availabilityRefresh, setAvailabilityRefresh] = useState(0)
  const [step, setStep] = useState(1)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [availabilityError, setAvailabilityError] = useState('')
  const [historyError, setHistoryError] = useState('')

  useEffect(() => {
    if (profile?.display_name) {
      setForm((current) => current.account_name.trim() ? current : { ...current, account_name: profile.display_name })
    }
  }, [profile?.display_name])

  const loadRequests = useCallback(async () => {
    const [requestRows, sessionRows] = await Promise.all([
      fetchAllPages('/api/consultations/requests', 'requests'),
      fetchAllPages('/api/consultations/sessions', 'sessions'),
    ])
    const scheduledSessions = sessionRows.filter((session) => session.operational_state === 'operational' && session.status === 'scheduled')
    const cancellationRows = await Promise.all(scheduledSessions.map(async (session) => {
      const cancellations = await fetchAllPages(
        `/api/consultations/sessions/${session.id}/cancellations`,
        'cancellations',
        { status: 'pending' },
      )
      return [session.id, cancellations]
    }))
    const cancellationsBySession = new Map(cancellationRows)
    const sessionsByRequest = new Map()
    sessionRows.forEach((session) => {
      const sessions = sessionsByRequest.get(session.consultation_request_id) || []
      sessions.push({
        ...session,
        consultation_cancellation_requests: cancellationsBySession.get(session.id) || [],
      })
      sessionsByRequest.set(session.consultation_request_id, sessions)
    })
    setRequests(requestRows.map((request) => ({
      ...request,
      consultation_request_subjects: request.subjects,
      consultation_sessions: sessionsByRequest.get(request.id) || [],
    })))
  }, [])

  useEffect(() => {
    let alive = true
    const load = async () => {
      setSubjectsLoading(true)
      setRequestsLoading(true)
      setSubjectsError(false)
      setHistoryError('')
      try {
        const { subjects: catalog } = await apiRequest('/api/consultations/subjects')
        if (alive) setSubjects(catalog)
      } catch {
        if (alive) {
          setSubjects([])
          setSubjectsError(true)
        }
      } finally {
        if (alive) setSubjectsLoading(false)
      }
      try {
        await loadRequests()
        if (alive) setHistoryError('')
      } catch {
        if (alive) setHistoryError('unavailable')
      } finally {
        if (alive) setRequestsLoading(false)
      }
      try {
        const rows = await fetchAllPages('/api/consultations/schedule-conflicts/mine', 'conflicts')
        if (!alive) return
        setConflicts(rows)
        setConflictPreferenceDrafts(Object.fromEntries(rows.map((conflict) => {
          const availability = conflict.placement_preference?.availability?.[0]
          return [conflict.id, {
            willing: Boolean(conflict.placement_preference?.willing),
            starts_at: availability ? toLocalDateTimeInput(availability.starts_at) : '',
            ends_at: availability ? toLocalDateTimeInput(availability.ends_at) : '',
          }]
        })))
        setConflictError('')
      } catch (loadError) {
        if (alive) setConflictError(loadError.message)
      }
    }
    load()
    return () => { alive = false }
  }, [loadRequests, catalogRefresh])

  useEffect(() => {
    setAvailabilityIndex([])
    setSlots([])
    setSelectedSlot('')
    setAvailabilityError('')
    if (!selected.length) {
      setAvailabilityLoading(false)
      setConsultantId('')
      setSelectedDate('')
      return undefined
    }
    let alive = true
    setAvailabilityLoading(true)
    const start = new Date()
    const through = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    const query = new URLSearchParams({
      subject_ids: selected.join(','),
      from: start.toISOString(),
      through: through.toISOString(),
      duration_minutes: String(duration),
    })
    apiRequest(`/api/consultations/availability?${query.toString()}`).then(({ availability }) => {
      if (!alive) return
      setAvailabilityLoading(false)
      setAvailabilityIndex(availability)
    }).catch((slotError) => {
      if (!alive) return
      setAvailabilityLoading(false)
      setAvailabilityIndex([])
      setAvailabilityError(slotError?.message || 'unavailable')
    })
    return () => { alive = false }
  }, [selected, duration, availabilityRefresh])

  useEffect(() => {
    if (!selected.length || !consultantId || !selectedDate) {
      setSlots([])
      setSelectedSlot('')
      setSlotsLoading(false)
      return undefined
    }
    let alive = true
    setSlotsLoading(true)
    setSlots([])
    setSelectedSlot('')
    setAvailabilityError('')
    const [selectedZone, selectedDay] = selectedDate.split('|')
    let range
    try {
      range = getUtcRangeForZonedDate(selectedDay)
    } catch {
      setSlotsLoading(false)
      setSlots([])
      setAvailabilityError('unavailable')
      return undefined
    }
    const query = new URLSearchParams({
      subject_ids: selected.join(','),
      from: range.from,
      through: range.through,
      duration_minutes: String(duration),
    })
    apiRequest(`/api/consultations/availability?${query.toString()}`).then(({ availability }) => {
      if (!alive) return
      setSlotsLoading(false)
      setSlots((availability || []).filter((slot) => slot.consultant_id === consultantId
        && slot.time_zone === selectedZone
        && getZonedDateKey(slot.starts_at, slot.time_zone) === selectedDay))
      setAvailabilityError('')
    }).catch((slotError) => {
      if (!alive) return
      setSlotsLoading(false)
      setSlots([])
      setAvailabilityError(slotError?.message || 'unavailable')
    })
    return () => { alive = false }
  }, [selected, consultantId, selectedDate, duration, availabilityRefresh])

  useEffect(() => {
    if (!requests.length) {
      setProposalSlots({})
      return undefined
    }
    let alive = true
    const proposals = requests.flatMap((request) => (request.consultation_sessions || [])
      .filter((session) => session.operational_state === 'operational' && session.status === 'awaiting_student')
      .map((session) => ({ request, session })))
    Promise.all(proposals.map(async ({ request, session }) => {
      const subjectIds = (request.consultation_request_subjects || []).map((row) => row.subject_id)
      if (!subjectIds.length) return [session.id, []]
      const sessionMinutes = sessionDuration(session)
      const query = new URLSearchParams({
        subject_ids: subjectIds.join(','),
        from: new Date().toISOString(),
        through: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        duration_minutes: String(sessionMinutes),
      })
      const { availability } = await apiRequest(`/api/consultations/availability?${query.toString()}`)
      return [session.id, (availability || []).filter((slot) => slot.consultant_id === session.assigned_consultant_id
        && sessionDuration(slot) === sessionMinutes).slice(0, 5)]
    })).then((rows) => { if (alive) setProposalSlots(Object.fromEntries(rows)) }).catch((proposalError) => {
      if (alive) setAvailabilityError(proposalError.message)
    })
    return () => { alive = false }
  }, [requests])

  const subjectNames = useMemo(() => new Map(subjects.map((subject) => [subject.id, subject.name])), [subjects])
  const consultantOptions = useMemo(() => [...new Map(availabilityIndex.map((slot) => [slot.consultant_id, { id: slot.consultant_id, name: slot.display_name }])).values()], [availabilityIndex])
  const dateOptions = useMemo(() => getConsultantDateOptions(availabilityIndex, consultantId), [availabilityIndex, consultantId])
  const selectedSlotRow = slots.find((slot) => getSlotSelectionKey(slot, duration, selected) === selectedSlot)
  const selectedConsultant = consultantOptions.find((consultant) => consultant.id === consultantId)
  const selectedSubjects = subjects.filter((subject) => selected.includes(subject.id))
  const errorMessage = error === 'availability' ? t('booking.errorAvailability') : error
  const availabilityErrorMessage = availabilityError === 'unavailable' ? t('booking.errorAvailability') : availabilityError
  const historyErrorMessage = historyError === 'unavailable' ? t('booking.actionError') : historyError

  const clearSlotChoices = () => {
    setConsultantId('')
    setSelectedDate('')
    setSlots([])
    setSelectedSlot('')
  }
  const toggleSubject = (id) => {
    clearSlotChoices()
    setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
    setFieldErrors((current) => clearFieldValidation(current, 'subjects'))
  }
  const updateBookingField = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }))
    setFieldErrors((current) => clearFieldValidation(current, field))
    setError('')
  }
  const nextFromSelection = () => {
    if (!canAdvanceBookingStep(step, {
      selectedSubjectIds: selected,
      consultantId,
      selectedDate,
      selectedSlot,
      availableSlots: slots,
      duration,
    })) {
      setError(step === 1 ? t('booking.errorChooseSubjects') : t('booking.errorChooseSlot'))
      return
    }
    setError('')
    setStep((current) => current + 1)
  }

  const book = async (event) => {
    event.preventDefault()
    if (busyRef.current) return
    const slot = slots.find((item) => getSlotSelectionKey(item, duration, selected) === selectedSlot)
    if (!slot) {
      setError(t('booking.errorStaleSlot'))
      setStep(2)
      setSelectedSlot('')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError('')
    setFieldErrors({})
    setMessage('')
    try {
      await apiRequest('/api/consultations/bookings', {
        method: 'POST',
        body: {
          account_name: form.account_name,
          topic: form.topic,
          grade_level: form.grade_level,
          intended_term: form.intended_term,
          target_countries: form.target_countries,
          background: form.background,
          questions: form.questions,
          preferred_contact_method: form.contact_method,
          contact_detail: form.contact_detail || null,
          consultant_id: slot.consultant_id,
          subject_ids: selected,
          starts_at: slot.starts_at,
          duration_minutes: duration,
          time_zone: slot.time_zone,
        },
      })
      setMessage(t('booking.success'))
      setForm({ ...blank, account_name: profile?.display_name || '' })
      setSelected([])
      clearSlotChoices()
      setAvailabilityIndex([])
      setStep(1)
      try {
        await loadRequests()
        setHistoryError('')
      } catch {
        setHistoryError(t('booking.actionError'))
      }
    } catch (bookingError) {
      if (bookingError.status === 409) {
        setSelectedSlot('')
        setAvailabilityRefresh((value) => value + 1)
        setError(t('booking.errorStaleSlot'))
        setStep(2)
      } else {
        const validation = mapApiFieldErrors(bookingError,
          ['account_name', 'topic', 'grade_level', 'intended_term', 'target_countries', 'background', 'questions', 'contact_method', 'contact_detail', 'subjects'],
          { subject_ids: 'subjects' })
        setFieldErrors(validation.fieldErrors)
        setError(validation.formErrors.length
          ? validation.formErrors.join(' ')
          : (bookingError.fieldErrors?.length ? '' : bookingError.message || t('booking.errorSubmit')))
        if (bookingError.fieldErrors?.length) setStep(3)
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const runAction = async (action) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
      setMessage(t('booking.actionSuccess'))
      try {
        await loadRequests()
        setHistoryError('')
      } catch {
        setHistoryError(t('booking.actionError'))
      }
    } catch (actionError) {
      setError(actionError.message || t('booking.actionError'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const acceptProposal = (id) => runAction(() => apiRequest(`/api/consultations/sessions/${id}/reschedule-response`, {
    method: 'POST',
    body: { accept: true },
  }))
  const chooseAnotherTime = (proposal, slot) => runAction(() => apiRequest(`/api/consultations/sessions/${proposal.id}/reschedule-response`, {
    method: 'POST',
    body: { accept: false, starts_at: slot.starts_at, ends_at: slot.ends_at, time_zone: slot.time_zone },
  }))
  const requestCancel = (id) => runAction(() => apiRequest(`/api/consultations/sessions/${id}/cancellations`, {
    method: 'POST',
    body: { reason: null },
  }))
  const decideCancel = (id, approve) => runAction(() => apiRequest(`/api/consultations/cancellations/${id}/decision`, {
    method: 'POST',
    body: { approve },
  }))

  const updateConflictPreference = async (conflict) => {
    const draft = conflictPreferenceDrafts[conflict.id] || { willing: false, starts_at: '', ends_at: '' }
    if (conflictBusyId) return
    setConflictBusyId(conflict.id)
    setConflictError('')
    try {
      const availability = draft.willing
        ? [{ starts_at: new Date(draft.starts_at).toISOString(), ends_at: new Date(draft.ends_at).toISOString() }]
        : []
      await apiRequest(`/api/consultations/schedule-conflicts/${conflict.id}/preferences`, {
        method: 'PUT',
        body: { willing: draft.willing, availability },
      })
      const rows = await fetchAllPages('/api/consultations/schedule-conflicts/mine', 'conflicts')
      setConflicts(rows)
      setMessage(t('booking.actionSuccess'))
    } catch (preferenceError) {
      setConflictError(preferenceError.message || t('booking.actionError'))
    } finally {
      setConflictBusyId('')
    }
  }

  const contactDetailLabel = form.contact_method === 'Phone call'
    ? t('booking.phoneNumber')
    : form.contact_method === 'Zoom' ? t('booking.zoomDetail') : t('booking.meetDetail')

  return <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6 sm:py-10 lg:px-8">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-terracotta)]">{t('consultation.eyebrow')}</p>
      <h1 className="mt-2 font-serif text-3xl font-semibold text-[var(--color-ink)] sm:text-4xl">{t('booking.title')}</h1>
      <p className="mt-3 max-w-3xl leading-7 text-[var(--color-muted)]">{t('booking.intro')}</p>
    </header>

    {errorMessage && <Feedback variant="error" role="alert" className="mt-5">{errorMessage}</Feedback>}
    {message && <Feedback variant="success" role="status" className="mt-5" aria-live="polite">{message}</Feedback>}

    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(18rem,0.9fr)] lg:gap-8">
      <Card className="min-w-0 p-4 sm:p-7">
        <ol aria-label={t('booking.stepCount', { current: step, total: STEPS.length })} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {STEPS.map((name, index) => <li key={name} aria-current={step === index + 1 ? 'step' : undefined} className={`rounded-xl px-3 py-2 text-sm ${step === index + 1 ? 'bg-[var(--color-forest)] font-semibold text-white' : 'bg-[var(--color-canvas)] text-[var(--color-muted)]'}`}>
            <span className="me-1 font-semibold">{index + 1}.</span>{t(`booking.steps.${name}`)}
          </li>)}
        </ol>
        <p className="mt-3 text-sm text-[var(--color-muted)]" aria-live="polite">{t('booking.stepCount', { current: step, total: STEPS.length })}</p>

        {step === 1 && <section aria-labelledby="booking-subjects-title" className="mt-6">
          <h2 id="booking-subjects-title" className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('booking.steps.subjects')}</h2>
          <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('booking.subjectsHelp')}</p>
          {subjectsLoading ? <LoadingState className="mt-5">{t('booking.subjectsLoading')}</LoadingState>
            : subjectsError ? <Feedback variant="error" role="alert" className="mt-5">{t('booking.errorAvailability')} <Button type="button" variant="secondary" className="ms-2 min-h-9 px-3 py-1 text-xs" onClick={() => { setSubjectsLoading(true); setSubjectsError(false); setCatalogRefresh((value) => value + 1) }}>{t('booking.retry')}</Button></Feedback>
              : subjects.length === 0 ? <EmptyState className="mt-5" title={t('booking.noSubjects')} />
              : <fieldset className="mt-5" aria-invalid={Boolean(fieldErrors.subjects)} aria-describedby={fieldErrors.subjects ? 'booking-subjects-error' : undefined}>
                <legend className="text-sm font-semibold text-[var(--color-ink)]">{t('booking.subjectSummary')}</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">{subjects.map((subject) => <label key={subject.id} className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border)] p-3 text-sm leading-5 text-[var(--color-ink)] transition hover:bg-[var(--color-canvas)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={selected.includes(subject.id)} onChange={() => toggleSubject(subject.id)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{getConsultationSubjectLabel(subject, t)}</span>
                </label>)}</div>
                <FieldError id="booking-subjects" error={fieldErrors.subjects} />
              </fieldset>}
          <div className="mt-6 flex justify-end"><Button type="button" onClick={nextFromSelection} disabled={subjectsLoading || subjects.length === 0 || selected.length === 0}>{t('booking.continue')}</Button></div>
        </section>}

        {step === 2 && <section aria-labelledby="booking-slot-title" className="mt-6">
          <h2 id="booking-slot-title" className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('booking.steps.slots')}</h2>
          <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('booking.zoneHint')}</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <SelectField label={t('booking.duration')} value={duration} onChange={(event) => { setDuration(Number(event.target.value)); clearSlotChoices(); setAvailabilityError('') }}>
              {BOOKING_DURATION_CHOICES.map((minutes) => <option key={minutes} value={minutes}>{t('booking.durationOption', { minutes })}</option>)}
            </SelectField>
            <SelectField label={t('booking.consultant')} value={consultantId} disabled={!selected.length || availabilityLoading} onChange={(event) => { setConsultantId(event.target.value); setSelectedDate(''); setSelectedSlot(''); setSlots([]) }}>
              <option value="">{t('booking.chooseConsultant')}</option>
              {consultantOptions.map((consultant) => <option key={consultant.id} value={consultant.id}>{consultant.name}</option>)}
            </SelectField>
          </div>

          {availabilityErrorMessage && <div className="mt-4 space-y-2"><Feedback variant="error" role="alert">{availabilityErrorMessage}</Feedback><Button type="button" variant="secondary" className="min-h-9 px-3 py-1 text-xs" onClick={() => setAvailabilityRefresh((value) => value + 1)}>{t('booking.retry')}</Button></div>}
          {availabilityLoading ? <LoadingState className="mt-5">{t('booking.consultantsLoading')}</LoadingState>
            : selected.length > 0 && consultantOptions.length === 0 && !availabilityErrorMessage ? <EmptyState className="mt-5" title={t('booking.noConsultants')} /> : null}

          {consultantId && <div className="mt-4">
            <SelectField label={t('booking.date')} value={selectedDate} disabled={dateOptions.length === 0 || availabilityLoading} onChange={(event) => { setSelectedDate(event.target.value); setSelectedSlot('') }}>
              <option value="">{t('booking.chooseDate')}</option>
              {dateOptions.map(({ date, timeZone }) => <option key={`${timeZone}|${date}`} value={`${timeZone}|${date}`}>{date} · {timeZone}</option>)}
            </SelectField>
            {dateOptions.length === 0 && !availabilityLoading && !availabilityError && <EmptyState className="mt-3" title={t('booking.noDates')} />}
            {dateOptions.length > 0 && <p className="mt-2 text-xs leading-5 text-[var(--color-muted)]">{t('booking.zoneHint')}</p>}
          </div>}

          {consultantId && selectedDate && <fieldset className="mt-5">
            <legend className="text-sm font-semibold text-[var(--color-ink)]">{t('booking.timeSlots')} · {t('booking.durationOption', { minutes: duration })}</legend>
            {slotsLoading ? <LoadingState className="mt-3">{t('booking.slotsLoading')}</LoadingState>
              : availabilityError ? null
                : slots.length === 0 ? <EmptyState className="mt-3" title={t('booking.noSlots')} />
                  : <div className="mt-3 grid max-h-72 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                    {slots.map((slot) => {
                      const value = getSlotSelectionKey(slot, duration, selected)
                      return <label key={value} className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)] ${selectedSlot === value ? 'border-[var(--color-forest)] bg-[var(--color-forest-soft)]' : 'border-[var(--color-border)] hover:bg-[var(--color-canvas)]'}`}>
                        <input type="radio" name="available-slot" checked={selectedSlot === value} onChange={() => setSelectedSlot(value)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                        <span className="min-w-0"><strong className="block">{formatSlot(slot, language)}</strong><span className="mt-1 block text-xs text-[var(--color-muted)]">{slot.time_zone} · {t('booking.durationOption', { minutes: duration })}</span></span>
                      </label>
                    })}
                  </div>}
            {!selectedSlot && slots.length > 0 && <p className="mt-2 text-sm text-[var(--color-muted)]">{t('booking.chooseTime')}</p>}
          </fieldset>}

          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            <Button type="button" variant="secondary" onClick={() => { setStep(1); setError('') }}>{t('booking.back')}</Button>
            <Button type="button" onClick={nextFromSelection} disabled={availabilityLoading || slotsLoading || !canAdvanceBookingStep(2, { selectedSubjectIds: selected, consultantId, selectedDate, selectedSlot, availableSlots: slots, duration })}>{t('booking.continue')}</Button>
          </div>
        </section>}

        {step === 3 && <form className="mt-6 space-y-5" onSubmit={(event) => { event.preventDefault(); setError(''); setStep(4) }}>
          <div><h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('booking.detailsTitle')}</h2><p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('booking.detailsIntro')}</p></div>
          <Field name="account_name" error={fieldErrors.account_name} label={t('consultation.name')} value={form.account_name} onChange={(value) => updateBookingField('account_name', value)} required maxLength={160} autoComplete="name" />
          <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultation.email')}
            <input readOnly type="email" value={user?.email || ''} className="mt-1.5 min-h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" />
            <span className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{t('booking.accountEmailNote')}</span>
          </label>
          <Field name="topic" error={fieldErrors.topic} label={t('consultation.topic')} value={form.topic} onChange={(value) => updateBookingField('topic', value)} required maxLength={160} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="grade_level" error={fieldErrors.grade_level} label={t('consultation.grade')} value={form.grade_level} onChange={(value) => updateBookingField('grade_level', value)} required />
            <Field name="intended_term" error={fieldErrors.intended_term} label={t('consultation.term')} value={form.intended_term} onChange={(value) => updateBookingField('intended_term', value)} required />
          </div>
          <Field name="target_countries" error={fieldErrors.target_countries} label={t('consultation.countries')} value={form.target_countries} onChange={(value) => updateBookingField('target_countries', value)} required />
          <TextArea name="background" error={fieldErrors.background} label={t('consultation.background')} hint={t('booking.backgroundHint')} value={form.background} onChange={(value) => updateBookingField('background', value)} required minLength={20} maxLength={3000} />
          <TextArea name="questions" error={fieldErrors.questions} label={t('consultation.questions')} hint={t('booking.questionsHint')} value={form.questions} onChange={(value) => updateBookingField('questions', value)} required minLength={10} maxLength={3000} />
          <SelectField name="contact_method" error={fieldErrors.contact_method} label={t('consultation.contactMethod')} value={form.contact_method} onChange={(event) => { setForm((current) => ({ ...current, contact_method: event.target.value, contact_detail: '' })); setFieldErrors((current) => clearFieldValidation(clearFieldValidation(current, 'contact_method'), 'contact_detail')) }}>
            <option value="Email">{t('consultation.emailOption')}</option>
            <option value="Phone call">{t('consultation.phoneOption')}</option>
            <option value="Zoom">Zoom</option>
            <option value="Google Meet">{t('booking.googleMeet')}</option>
          </SelectField>
          {form.contact_method !== 'Email' && <Field name="contact_detail" error={fieldErrors.contact_detail} label={contactDetailLabel} value={form.contact_detail} onChange={(value) => updateBookingField('contact_detail', value)} required />}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            <Button type="button" variant="secondary" onClick={() => { setStep(2); setError('') }}>{t('booking.back')}</Button>
            <Button type="submit">{t('booking.review')}</Button>
          </div>
        </form>}

        {step === 4 && <form className="mt-6 space-y-5" onSubmit={book}>
          <div><h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('booking.reviewTitle')}</h2><p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('booking.reviewIntro')}</p></div>
          <Card className="space-y-3 bg-[var(--color-canvas)] p-4 sm:p-5">
            <ReviewRow label={t('booking.subjectSummary')} value={selectedSubjects.map((subject) => getConsultationSubjectLabel(subject, t)).join(', ')} />
            <ReviewRow label={t('booking.consultantSummary')} value={selectedConsultant?.name || ''} />
            <ReviewRow label={t('booking.durationSummary')} value={t('booking.durationOption', { minutes: duration })} />
            <ReviewRow label={t('booking.dateTimeSummary')} value={selectedSlotRow ? formatSlot(selectedSlotRow, language) : ''} />
            <ReviewRow label={t('booking.timeZoneSummary')} value={selectedSlotRow?.time_zone || ''} />
          </Card>
          <div><h3 className="text-sm font-semibold text-[var(--color-ink)]">{t('booking.requestSummary')}</h3><dl className="mt-2 grid gap-3 rounded-2xl border border-[var(--color-border)] p-4 text-sm sm:grid-cols-2">
            <ReviewRow label={t('consultation.name')} value={form.account_name} /><ReviewRow label={t('consultation.email')} value={user?.email || ''} />
            <ReviewRow label={t('consultation.topic')} value={form.topic} /><ReviewRow label={t('consultation.grade')} value={form.grade_level} />
            <ReviewRow label={t('consultation.term')} value={form.intended_term} /><ReviewRow label={t('consultation.countries')} value={form.target_countries} />
            <ReviewRow label={t('consultation.contactMethod')} value={contactMethodLabel(form.contact_method, t)} />
            {form.contact_detail && <ReviewRow label={contactDetailLabel} value={form.contact_detail} />}
            <ReviewRow label={t('consultation.background')} value={form.background} /><ReviewRow label={t('consultation.questions')} value={form.questions} />
          </dl></div>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            <Button type="button" variant="secondary" onClick={() => { setStep(3); setError('') }}>{t('booking.editDetails')}</Button>
            <div className="flex flex-col-reverse gap-3 sm:flex-row">
              <Button type="button" variant="secondary" onClick={() => { setStep(2); setError('') }}>{t('booking.back')}</Button>
              <Button type="submit" disabled={busy || !selectedSlotRow}>{busy ? t('booking.submitting') : t('booking.submit')}</Button>
            </div>
          </div>
        </form>}
      </Card>

      <Card className="min-w-0 p-4 sm:p-7">
        <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('booking.historyTitle')}</h2>
        {historyErrorMessage && <Feedback variant="error" role="alert" className="mt-4">{historyErrorMessage}</Feedback>}
        {requestsLoading ? <LoadingState className="mt-4">{t('consultation.loading')}</LoadingState>
          : historyErrorMessage ? null
            : requests.length === 0 ? <EmptyState className="mt-4" title={t('booking.historyEmpty')} />
            : <ul className="mt-4 space-y-4">{requests.map((request) => <li key={request.id} className="rounded-2xl bg-[var(--color-canvas)] p-4">
              <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold text-[var(--color-ink)]">{request.topic}</h3><span className="text-xs font-semibold text-[var(--color-forest)]">{t('booking.requestStatus', { status: request.workflow_status?.replaceAll('_', ' ') || '' })}</span></div>
              <p className="mt-2 text-xs text-[var(--color-muted)]">{(request.consultation_request_subjects || []).map((item) => getConsultationSubjectLabel({ id: item.subject_id, name: item.consultation_subjects?.name || subjectNames.get(item.subject_id) || item.subject_id }, t)).filter(Boolean).join(', ')}</p>
              <div className="mt-3 space-y-3">{(request.consultation_sessions || []).map((session) => <article key={session.id} className="rounded-xl border border-[var(--color-border)] bg-white p-3 text-sm">
                <p className="font-medium text-[var(--color-ink)]">{formatSlot(session, language)} · {sessionDuration(session)} {t('booking.minutes')} · {session.time_zone}</p>
                <p className="mt-1 text-[var(--color-muted)]">{t('booking.sessionStatus', { status: t(`session.status.${session.status}`) || session.status.replaceAll('_', ' ') })}</p>
                {session.operational_state === 'historical' && <p className="mt-2 text-xs font-semibold text-[var(--color-muted)]">Historical record · read only</p>}
                {session.operational_state === 'operational' && session.status === 'awaiting_student' && <div className="mt-3 flex flex-col items-start gap-2">
                  <Button type="button" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => acceptProposal(session.id)}>{t('booking.acceptProposal')}</Button>
                  {(proposalSlots[session.id] || []).map((slot) => <Button key={slot.starts_at} type="button" variant="secondary" className="min-h-10 rounded-xl px-3 py-2 text-start text-xs" disabled={busy} onClick={() => chooseAnotherTime(session, slot)}>{t('booking.chooseAnother', { time: `${formatSlot(slot, language)} · ${sessionDuration(slot)} ${t('booking.minutes')} · ${slot.time_zone}` })}</Button>)}
                </div>}
                {session.operational_state === 'operational' && session.status === 'scheduled' && <div className="mt-3 flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => requestCancel(session.id)}>{t('booking.requestCancellation')}</Button>
                  {(session.consultation_cancellation_requests || []).filter((item) => item.status === 'pending' && item.requested_by !== user?.id).map((item) => <div key={item.id} className="flex flex-wrap gap-2">
                    <Button type="button" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => decideCancel(item.id, true)}>{t('booking.approveCancellation')}</Button>
                    <Button type="button" variant="secondary" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => decideCancel(item.id, false)}>{t('booking.declineCancellation')}</Button>
                  </div>)}
                </div>}
              </article>)}</div>
            </li>)}</ul>}
        {conflictError && <Feedback role="alert" variant="error" className="mt-4">{conflictError}</Feedback>}
        {conflicts.length > 0 && <section className="mt-6 border-t border-[var(--color-border)] pt-5" aria-labelledby="student-schedule-conflicts">
          <h3 id="student-schedule-conflicts" className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('booking.scheduleConflictTitle')}</h3>
          <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('booking.scheduleConflictDescription')}</p>
          <ul className="mt-4 space-y-3">{conflicts.map((conflict) => {
            const draft = conflictPreferenceDrafts[conflict.id] || { willing: false, starts_at: '', ends_at: '' }
            return <li key={conflict.id} className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="font-semibold text-[var(--color-ink)]">{conflict.session?.request?.topic}</p>
              <p className="mt-1 text-sm text-[var(--color-muted)]">{formatSlot(conflict.session, language)} · {conflict.session?.time_zone}</p>
              <label className="mt-3 flex items-start gap-2 text-sm font-medium text-[var(--color-ink)]">
                <input type="checkbox" checked={draft.willing} onChange={(event) => setConflictPreferenceDrafts((current) => ({
                  ...current,
                  [conflict.id]: { ...draft, willing: event.target.checked },
                }))} className="mt-0.5 h-4 w-4 accent-[var(--color-forest)]" />
                {t('booking.scheduleConflictWilling')}
              </label>
              {draft.willing && <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label={t('booking.scheduleConflictStart')} type="datetime-local" value={draft.starts_at} onChange={(value) => setConflictPreferenceDrafts((current) => ({
                  ...current,
                  [conflict.id]: { ...draft, starts_at: value },
                }))} required />
                <Field label={t('booking.scheduleConflictEnd')} type="datetime-local" value={draft.ends_at} onChange={(value) => setConflictPreferenceDrafts((current) => ({
                  ...current,
                  [conflict.id]: { ...draft, ends_at: value },
                }))} required />
              </div>}
              <Button type="button" variant="secondary" className="mt-3 min-h-10 px-4 py-2 text-xs" disabled={conflictBusyId === conflict.id || (draft.willing && (!draft.starts_at || !draft.ends_at))} onClick={() => updateConflictPreference(conflict)}>
                {conflictBusyId === conflict.id ? t('common.loading') : t('booking.scheduleConflictSave')}
              </Button>
            </li>
          })}</ul>
        </section>}
      </Card>
    </div>
  </main>
}

function Field({ label, hint, value, onChange, name, error, ...props }) {
  const generatedId = useId()
  const inputId = name || props.id || generatedId
  const hintId = hint ? `${inputId}-hint` : undefined
  const describedBy = [error ? `${inputId}-error` : '', hintId].filter(Boolean).join(' ') || undefined
  return <div className="block text-sm font-semibold text-[var(--color-ink)]"><label htmlFor={inputId}>{label}
    <input id={inputId} name={name} value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={describedBy} className={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props} />
  </label><FieldError id={inputId} error={error} />{hint && <span id={hintId} className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{hint}</span>}</div>
}

function TextArea({ label, hint, value, onChange, name, error, ...props }) {
  const generatedId = useId()
  const inputId = name || props.id || generatedId
  const hintId = hint ? `${inputId}-hint` : undefined
  const describedBy = [error ? `${inputId}-error` : '', hintId].filter(Boolean).join(' ') || undefined
  return <div className="block text-sm font-semibold text-[var(--color-ink)]"><label htmlFor={inputId}>{label}
    <textarea id={inputId} name={name} value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={describedBy} className={`mt-1.5 min-h-28 w-full rounded-xl border bg-white px-3 py-2.5 font-normal leading-6 text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props} />
  </label><FieldError id={inputId} error={error} />{hint && <span id={hintId} className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{hint}</span>}</div>
}

function SelectField({ label, children, name, error, ...props }) {
  const generatedId = useId()
  const inputId = name || generatedId
  return <div className="block text-sm font-semibold text-[var(--color-ink)]"><label htmlFor={inputId}>{label}
    <select id={inputId} name={name} {...getFieldErrorProps(inputId, error)} className={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props}>{children}</select>
  </label><FieldError id={inputId} error={error} /></div>
}

function ReviewRow({ label, value }) {
  return <div className="min-w-0"><dt className="text-xs font-semibold text-[var(--color-muted)]">{label}</dt><dd className="mt-0.5 break-words text-sm text-[var(--color-ink)]">{value || '—'}</dd></div>
}

function contactMethodLabel(method, t) {
  if (method === 'Phone call') return t('consultation.phoneOption')
  if (method === 'Email') return t('consultation.emailOption')
  if (method === 'Google Meet') return t('booking.googleMeet')
  return method
}

function formatSlot(slot, language) {
  const starts = new Date(slot.starts_at)
  const ends = new Date(slot.ends_at)
  try {
    return `${starts.toLocaleDateString(language, { timeZone: slot.time_zone, dateStyle: 'medium' })}, ${starts.toLocaleTimeString(language, { timeZone: slot.time_zone, timeStyle: 'short' })}–${ends.toLocaleTimeString(language, { timeZone: slot.time_zone, timeStyle: 'short' })}`
  } catch {
    return `${starts.toISOString()}–${ends.toISOString()} (UTC)`
  }
}

function sessionDuration(session) {
  return Math.round((Date.parse(session.ends_at) - Date.parse(session.starts_at)) / 60_000)
}

function toLocalDateTimeInput(value) {
  const date = new Date(value)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

export { ConsultationPage }
