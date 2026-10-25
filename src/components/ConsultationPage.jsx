import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'
import { BOOKING_DURATION_CHOICES, getConsultantDateOptions, getSlotSelectionKey, getUtcRangeForZonedDate, getZonedDateKey } from '../lib/consultationAvailability'
import { canAdvanceBookingStep } from '../lib/consultationBookingFlow'
import { getConsultationSubjectLabel } from '../lib/consultationSubjects'

const blank = { account_name: '', topic: '', grade_level: '', intended_term: '', target_countries: '', background: '', questions: '', contact_method: 'Email', contact_detail: '' }
const STEPS = ['subjects', 'slots', 'details', 'review']

function ConsultationPage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [form, setForm] = useState({ ...blank, account_name: user?.user_metadata?.display_name || user?.user_metadata?.full_name || '' })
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
  const [availabilityError, setAvailabilityError] = useState('')
  const [historyError, setHistoryError] = useState('')

  const loadRequests = useCallback(async () => {
    const { data, error: loadError } = await supabase.from('consultation_requests')
      .select('id, topic, workflow_status, created_at, consultation_request_subjects(subject_id, consultation_subjects(name)), consultation_sessions(id, assigned_consultant_id, starts_at, ends_at, time_zone, status, rescheduled_from, meeting_url, location, consultation_cancellation_requests(id, requested_by, status))')
      .order('created_at', { ascending: false })
    if (loadError) throw loadError
    setRequests(data || [])
  }, [])

  useEffect(() => {
    if (!supabase) {
      setSubjectsLoading(false)
      setRequestsLoading(false)
      return undefined
    }
    let alive = true
    Promise.all([
      supabase.from('consultation_subjects').select('id,name').eq('active', true).order('sort_order'),
      loadRequests(),
    ]).then(([catalog]) => {
      if (!alive) return
      setSubjects(catalog.data || [])
      setSubjectsLoading(false)
      setRequestsLoading(false)
      setSubjectsError(Boolean(catalog.error))
      if (catalog.error) setError('availability')
    }).catch(() => {
      if (!alive) return
      setSubjectsLoading(false)
      setRequestsLoading(false)
      setSubjectsError(true)
      setHistoryError('unavailable')
    })
    return () => { alive = false }
  }, [loadRequests, catalogRefresh])

  useEffect(() => {
    setAvailabilityIndex([])
    setSlots([])
    setSelectedSlot('')
    setAvailabilityError('')
    if (!selected.length || !supabase) {
      setAvailabilityLoading(false)
      setConsultantId('')
      setSelectedDate('')
      return undefined
    }
    let alive = true
    setAvailabilityLoading(true)
    const start = new Date()
    const through = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    supabase.rpc('list_consultation_availability', {
      p_subject_ids: selected,
      p_from: start.toISOString(),
      p_through: through.toISOString(),
      p_duration_minutes: duration,
    }).then(({ data, error: slotError }) => {
      if (!alive) return
      setAvailabilityLoading(false)
      if (slotError) {
        setAvailabilityIndex([])
        setAvailabilityError(slotError.message || 'unavailable')
      } else {
        setAvailabilityIndex(data || [])
      }
    }).catch((slotError) => {
      if (!alive) return
      setAvailabilityLoading(false)
      setAvailabilityIndex([])
      setAvailabilityError(slotError?.message || 'unavailable')
    })
    return () => { alive = false }
  }, [selected, duration, availabilityRefresh])

  useEffect(() => {
    if (!selected.length || !consultantId || !selectedDate || !supabase) {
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
    supabase.rpc('list_consultation_availability', {
      p_subject_ids: selected,
      p_from: range.from,
      p_through: range.through,
      p_duration_minutes: duration,
    }).then(({ data, error: slotError }) => {
      if (!alive) return
      setSlotsLoading(false)
      if (slotError) {
        setSlots([])
        setAvailabilityError(slotError.message || 'unavailable')
        return
      }
      setSlots((data || []).filter((slot) => slot.consultant_id === consultantId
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
    if (!supabase || !requests.length) {
      setProposalSlots({})
      return undefined
    }
    let alive = true
    const proposals = requests.flatMap((request) => (request.consultation_sessions || [])
      .filter((session) => session.status === 'awaiting_student')
      .map((session) => ({ request, session })))
    Promise.all(proposals.map(async ({ request, session }) => {
      const subjectIds = (request.consultation_request_subjects || []).map((row) => row.subject_id)
      if (!subjectIds.length) return [session.id, []]
      const sessionMinutes = sessionDuration(session)
      const { data } = await supabase.rpc('list_consultation_availability', {
        p_subject_ids: subjectIds,
        p_from: new Date().toISOString(),
        p_through: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        p_duration_minutes: sessionMinutes,
      })
      return [session.id, (data || []).filter((slot) => slot.consultant_id === session.assigned_consultant_id
        && sessionDuration(slot) === sessionMinutes).slice(0, 5)]
    })).then((rows) => { if (alive) setProposalSlots(Object.fromEntries(rows)) }).catch(() => {})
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
    setMessage('')
    try {
      const { error: bookingError } = await supabase.rpc('submit_consultation_booking_with_duration', {
        p_account_name: form.account_name,
        p_topic: form.topic,
        p_grade_level: form.grade_level,
        p_intended_term: form.intended_term,
        p_target_countries: form.target_countries,
        p_background: form.background,
        p_questions: form.questions,
        p_contact_method: form.contact_method,
        p_contact_detail: form.contact_detail,
        p_consultant_id: slot.consultant_id,
        p_subject_ids: selected,
        p_starts_at: slot.starts_at,
        p_duration_minutes: duration,
        p_time_zone: slot.time_zone,
      })
      if (bookingError) {
        if (/unavailable|no longer available|available start time|overlapping appointment|required break/i.test(bookingError.message || '')) {
          setSelectedSlot('')
          setAvailabilityRefresh((value) => value + 1)
          setError(t('booking.errorStaleSlot'))
          setStep(2)
        } else {
          setError(bookingError.message || t('booking.errorSubmit'))
        }
        return
      }
      setMessage(t('booking.success'))
      setForm({ ...blank, account_name: user?.user_metadata?.display_name || user?.user_metadata?.full_name || '' })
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
    } catch {
      setError(t('booking.errorSubmit'))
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
      const { error: actionError } = await action()
      if (actionError) {
        setError(actionError.message || t('booking.actionError'))
        return
      }
      setMessage(t('booking.actionSuccess'))
      try {
        await loadRequests()
        setHistoryError('')
      } catch {
        setHistoryError(t('booking.actionError'))
      }
    } catch {
      setError(t('booking.actionError'))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const acceptProposal = (id) => runAction(() => supabase.rpc('student_respond_to_reschedule', { p_session_id: id, p_accept: true }))
  const chooseAnotherTime = (proposal, slot) => runAction(() => supabase.rpc('student_reject_and_rebook', { p_session_id: proposal.id, p_starts_at: slot.starts_at, p_ends_at: slot.ends_at, p_time_zone: slot.time_zone }))
  const requestCancel = (id) => runAction(() => supabase.rpc('request_consultation_cancellation', { p_session_id: id, p_reason: null }))
  const decideCancel = (id, approve) => runAction(() => supabase.rpc('respond_to_consultation_cancellation', { p_cancellation_id: id, p_approve: approve }))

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
              : <fieldset className="mt-5">
                <legend className="text-sm font-semibold text-[var(--color-ink)]">{t('booking.subjectSummary')}</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">{subjects.map((subject) => <label key={subject.id} className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border)] p-3 text-sm leading-5 text-[var(--color-ink)] transition hover:bg-[var(--color-canvas)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={selected.includes(subject.id)} onChange={() => toggleSubject(subject.id)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{getConsultationSubjectLabel(subject, t)}</span>
                </label>)}</div>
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
          <Field label={t('consultation.name')} value={form.account_name} onChange={(value) => setForm((current) => ({ ...current, account_name: value }))} required maxLength={160} autoComplete="name" />
          <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultation.email')}
            <input readOnly type="email" value={user?.email || ''} className="mt-1.5 min-h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-canvas)] px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" />
            <span className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{t('booking.accountEmailNote')}</span>
          </label>
          <Field label={t('consultation.topic')} value={form.topic} onChange={(value) => setForm((current) => ({ ...current, topic: value }))} required maxLength={160} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('consultation.grade')} value={form.grade_level} onChange={(value) => setForm((current) => ({ ...current, grade_level: value }))} required />
            <Field label={t('consultation.term')} value={form.intended_term} onChange={(value) => setForm((current) => ({ ...current, intended_term: value }))} required />
          </div>
          <Field label={t('consultation.countries')} value={form.target_countries} onChange={(value) => setForm((current) => ({ ...current, target_countries: value }))} required />
          <TextArea label={t('consultation.background')} hint={t('booking.backgroundHint')} value={form.background} onChange={(value) => setForm((current) => ({ ...current, background: value }))} required minLength={20} maxLength={3000} />
          <TextArea label={t('consultation.questions')} hint={t('booking.questionsHint')} value={form.questions} onChange={(value) => setForm((current) => ({ ...current, questions: value }))} required minLength={10} maxLength={3000} />
          <SelectField label={t('consultation.contactMethod')} value={form.contact_method} onChange={(event) => setForm((current) => ({ ...current, contact_method: event.target.value, contact_detail: '' }))}>
            <option value="Email">{t('consultation.emailOption')}</option>
            <option value="Phone call">{t('consultation.phoneOption')}</option>
            <option value="Zoom">Zoom</option>
            <option value="Google Meet">{t('booking.googleMeet')}</option>
          </SelectField>
          {form.contact_method !== 'Email' && <Field label={contactDetailLabel} value={form.contact_detail} onChange={(value) => setForm((current) => ({ ...current, contact_detail: value }))} required />}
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
                {session.status === 'awaiting_student' && <div className="mt-3 flex flex-col items-start gap-2">
                  <Button type="button" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => acceptProposal(session.id)}>{t('booking.acceptProposal')}</Button>
                  {(proposalSlots[session.id] || []).map((slot) => <Button key={slot.starts_at} type="button" variant="secondary" className="min-h-10 rounded-xl px-3 py-2 text-start text-xs" disabled={busy} onClick={() => chooseAnotherTime(session, slot)}>{t('booking.chooseAnother', { time: `${formatSlot(slot, language)} · ${sessionDuration(slot)} ${t('booking.minutes')} · ${slot.time_zone}` })}</Button>)}
                </div>}
                {session.status === 'scheduled' && <div className="mt-3 flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => requestCancel(session.id)}>{t('booking.requestCancellation')}</Button>
                  {(session.consultation_cancellation_requests || []).filter((item) => item.status === 'pending' && item.requested_by !== user?.id).map((item) => <div key={item.id} className="flex flex-wrap gap-2">
                    <Button type="button" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => decideCancel(item.id, true)}>{t('booking.approveCancellation')}</Button>
                    <Button type="button" variant="secondary" className="min-h-10 px-4 py-2 text-xs" disabled={busy} onClick={() => decideCancel(item.id, false)}>{t('booking.declineCancellation')}</Button>
                  </div>)}
                </div>}
              </article>)}</div>
            </li>)}</ul>}
      </Card>
    </div>
  </main>
}

function Field({ label, hint, value, onChange, ...props }) {
  const hintId = hint ? `${props.id || label.replaceAll(' ', '-')}-hint` : undefined
  return <label className="block text-sm font-semibold text-[var(--color-ink)]">{label}
    <input value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={hintId} className="mt-1.5 min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)]" {...props} />
    {hint && <span id={hintId} className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{hint}</span>}
  </label>
}

function TextArea({ label, hint, value, onChange, ...props }) {
  const hintId = hint ? `${props.id || label.replaceAll(' ', '-')}-hint` : undefined
  return <label className="block text-sm font-semibold text-[var(--color-ink)]">{label}
    <textarea value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={hintId} className="mt-1.5 min-h-28 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal leading-6 text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)]" {...props} />
    {hint && <span id={hintId} className="mt-1 block text-xs font-normal text-[var(--color-muted)]">{hint}</span>}
  </label>
}

function SelectField({ label, children, ...props }) {
  return <label className="block text-sm font-semibold text-[var(--color-ink)]">{label}
    <select className="mt-1.5 min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)]" {...props}>{children}</select>
  </label>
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

export { ConsultationPage }
