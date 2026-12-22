import { useEffect, useMemo, useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { apiRequest } from '../lib/api'
import { buildPreferredSchedule, validateConsultantApplicationFields } from '../lib/consultantApplication'
import { getConsultationSubjectLabel } from '../lib/consultationSubjects'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'
import { useNotifications } from '../context/NotificationContext'

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7]
const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function wordCountOf(text) {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

function ConsultantApplicationPage() {
  const { t, language } = useLanguage()
  const { notify } = useNotifications()
  const [form, setForm] = useState({ fullName: '', email: '', phoneNumber: '', grade: '', age: '', personalEssay: '' })
  const [subjects, setSubjects] = useState([])
  const [subjectsLoading, setSubjectsLoading] = useState(true)
  const [subjectsError, setSubjectsError] = useState(false)
  const [catalogRefresh, setCatalogRefresh] = useState(0)
  const [selectedSubjects, setSelectedSubjects] = useState([])
  const [workingDays, setWorkingDays] = useState([])
  const [startsLocal, setStartsLocal] = useState('09:00')
  const [endsLocal, setEndsLocal] = useState('17:00')
  const [timeZone, setTimeZone] = useState(browserTimeZone)
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const wordCount = useMemo(() => wordCountOf(form.personalEssay), [form.personalEssay])
  const update = (event) => {
    const field = event.target.name
    setForm((current) => ({ ...current, [field]: event.target.value }))
    setFieldErrors((current) => clearFieldValidation(current, field))
  }

  useEffect(() => {
    let active = true
    setSubjectsLoading(true)
    setSubjectsError(false)
    apiRequest('/api/consultant-recruitment/subjects').then(({ subjects: catalog }) => {
      if (!active) return
      setSubjects(catalog)
      setSubjectsLoading(false)
    }).catch(() => {
      if (!active) return
      setSubjectsError(true)
      setSubjectsLoading(false)
    })
    return () => { active = false }
  }, [catalogRefresh])

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setFieldErrors({})
    setSuccess(false)
    if (subjectsError || subjects.length === 0) { setError(t('consultant.subjectsError')); return }
    const preferredSchedule = buildPreferredSchedule(workingDays, startsLocal, endsLocal, timeZone.trim())
    const localFieldErrors = validateConsultantApplicationFields(form, selectedSubjects, {
      days: workingDays,
      startsLocal,
      endsLocal,
      timeZone: timeZone.trim(),
    })
    if (Object.keys(localFieldErrors).length) {
      const { form: formValidationError, ...inputErrors } = localFieldErrors
      setFieldErrors(Object.fromEntries(Object.entries(inputErrors).map(([field, key]) => [field, t(key)])))
      setError(formValidationError ? t(formValidationError) : '')
      return
    }
    setSubmitting(true)
    try {
      await apiRequest('/api/consultant-recruitment/applications', {
        method: 'POST',
        body: {
          full_name: form.fullName.trim(),
          email: form.email.trim(),
          phone_number: form.phoneNumber.trim(),
          grade: form.grade.trim(),
          age: Number(form.age),
          personal_essay: form.personalEssay.trim(),
          subject_ids: selectedSubjects,
          preferred_schedule: preferredSchedule,
        },
      })
      setSuccess(true)
      setForm({ fullName: '', email: '', phoneNumber: '', grade: '', age: '', personalEssay: '' })
      setFieldErrors({})
      setSelectedSubjects([])
      setWorkingDays([])
    } catch (submitError) {
      if (submitError.status === 409) {
        setError(t('consultant.duplicate'))
      } else {
        const validation = mapApiFieldErrors(submitError,
          ['fullName', 'email', 'phoneNumber', 'grade', 'age', 'personalEssay', 'subjects', 'workingDays', 'startsLocal', 'endsLocal', 'timeZone'],
          {
            full_name: 'fullName',
            phone_number: 'phoneNumber',
            personal_essay: 'personalEssay',
            subject_ids: 'subjects',
            'preferred_schedule.*.starts_local': 'startsLocal',
            'preferred_schedule.*.ends_local': 'endsLocal',
            'preferred_schedule.*.time_zone': 'timeZone',
            'preferred_schedule.*.iso_weekday': 'workingDays',
          })
        setFieldErrors(validation.fieldErrors)
        if (validation.formErrors.length) {
          setError(validation.formErrors.join(' '))
        } else if (submitError.fieldErrors?.length) {
          setError('')
        } else {
          setError('')
          notify(submitError.name === 'ApiError' ? submitError.message : t('consultant.error'), 'error')
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return <main className="mx-auto max-w-3xl px-6 py-12 lg:px-8 lg:py-16">
    <a href="#" className="text-sm font-semibold text-[var(--color-forest)] underline underline-offset-4">← {t('consultant.back')}</a>
    <header className="mt-8"><p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-terracotta)]">The 'U' Path</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">{t('consultant.applyTitle')}</h1><p className="mt-4 leading-7 text-slate-600">{t('consultant.applyIntro')}</p><p className="mt-4 rounded-2xl border border-[var(--color-border)] bg-white p-4 text-sm leading-6 text-slate-600">{t('consultant.accountNotice')}</p></header>

    <section className="mt-8 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-8">
      {success ? <div role="status" aria-live="polite"><h2 className="text-2xl font-semibold">{t('consultant.successTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('consultant.success')}</p></div> : <form noValidate onSubmit={submit} className="space-y-5">
        <ApplicationField label={t('consultant.fullName')} name="fullName" value={form.fullName} onChange={update} maxLength={120} autoComplete="name" required error={fieldErrors.fullName} />
        <ApplicationField label={t('consultant.email')} name="email" type="email" value={form.email} onChange={update} maxLength={320} autoComplete="email" required error={fieldErrors.email} />
        <ApplicationField label={t('consultant.phone')} name="phoneNumber" type="tel" value={form.phoneNumber} onChange={update} maxLength={40} autoComplete="tel" required error={fieldErrors.phoneNumber} />
        <ApplicationField label={t('consultant.grade')} name="grade" value={form.grade} onChange={update} maxLength={80} required error={fieldErrors.grade} />
        <ApplicationField label={t('consultant.age')} name="age" type="number" value={form.age} onChange={update} min={18} max={120} step={1} inputMode="numeric" required error={fieldErrors.age} />
        <fieldset className="space-y-3" aria-invalid={Boolean(fieldErrors.subjects)} aria-describedby={fieldErrors.subjects ? 'subjects-error' : undefined}>
          <legend className="text-sm font-semibold text-slate-700">{t('consultant.subjects')}</legend>
          <p className="text-sm font-normal leading-6 text-slate-600">{t('consultant.subjectsHelp')}</p>
          {subjectsLoading ? <p role="status" aria-live="polite" className="text-sm text-slate-600">{t('consultant.subjectsLoading')}</p>
            : subjectsError ? <div role="alert" className="space-y-2 text-sm text-rose-800"><p>{t('consultant.subjectsError')}</p><button type="button" onClick={() => setCatalogRefresh((value) => value + 1)} className="font-semibold underline underline-offset-4">{t('consultant.retry')}</button></div>
              : <>
                <label className="flex min-h-11 items-start gap-3 rounded-xl border border-[var(--color-border-strong)] p-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={subjects.length > 0 && selectedSubjects.length === subjects.length} onChange={(event) => { setSelectedSubjects(event.target.checked ? subjects.map((subject) => subject.id) : []); setFieldErrors((current) => clearFieldValidation(current, 'subjects')) }} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{t('consultant.allSubjects')}</span>
                </label>
                <div className="grid gap-2 sm:grid-cols-2">{subjects.map((subject) => <label key={subject.id} className="flex min-h-11 items-start gap-3 rounded-xl border border-[var(--color-border-strong)] p-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={selectedSubjects.includes(subject.id)} onChange={(event) => { setSelectedSubjects((current) => event.target.checked ? [...current, subject.id] : current.filter((id) => id !== subject.id)); setFieldErrors((current) => clearFieldValidation(current, 'subjects')) }} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{getConsultationSubjectLabel(subject, t)}</span>
                </label>)}</div>
              </>}
          <FieldError id="subjects" error={fieldErrors.subjects} />
        </fieldset>
        <fieldset className="space-y-4 rounded-2xl border border-[var(--color-border)] p-4">
          <legend className="px-1 text-sm font-semibold text-slate-700">{t('consultant.preferredSchedule')}</legend>
          <p className="text-sm leading-6 text-slate-600">{t('consultant.scheduleApprovalNotice')}</p>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-700">{t('consultant.workingDays')}</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{WEEKDAYS.map((day) => <label key={day} className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--color-border-strong)] px-3 py-2 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
              <input type="checkbox" checked={workingDays.includes(day)} onChange={(event) => { setWorkingDays((current) => event.target.checked ? [...current, day].sort((left, right) => left - right) : current.filter((value) => value !== day)); setFieldErrors((current) => clearFieldValidation(current, 'workingDays')) }} className="h-4 w-4 accent-[var(--color-forest)]" />
              <span>{t(`consultant.weekday.${day}`)}</span>
            </label>)}</div>
            <FieldError id="workingDays" error={fieldErrors.workingDays} />
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <ApplicationField label={t('consultant.startTime')} name="startsLocal" type="time" value={startsLocal} onChange={(event) => { setStartsLocal(event.target.value); setFieldErrors((current) => clearFieldValidation(current, 'startsLocal')) }} required error={fieldErrors.startsLocal} />
            <ApplicationField label={t('consultant.endTime')} name="endsLocal" type="time" value={endsLocal} onChange={(event) => { setEndsLocal(event.target.value); setFieldErrors((current) => clearFieldValidation(current, 'endsLocal')) }} required error={fieldErrors.endsLocal} />
          </div>
          <ApplicationField label={t('consultant.timeZone')} name="timeZone" value={timeZone} onChange={(event) => { setTimeZone(event.target.value); setFieldErrors((current) => clearFieldValidation(current, 'timeZone')) }} maxLength={100} autoComplete="off" required error={fieldErrors.timeZone} />
          <p className="text-xs leading-5 text-slate-500">{t('consultant.timeZoneHint')}</p>
        </fieldset>
        <div className="block text-sm font-semibold text-slate-700"><label htmlFor="personalEssay">{t('consultant.essay')}</label><span className="mt-1 block font-normal text-slate-600">{t('consultant.essayPrompt')}</span>
          <textarea id="personalEssay" name="personalEssay" value={form.personalEssay} onChange={update} maxLength={12000} required {...getFieldErrorProps('personalEssay', fieldErrors.personalEssay)} aria-describedby={fieldErrors.personalEssay ? 'personalEssay-error consultant-essay-help consultant-word-count' : 'consultant-essay-help consultant-word-count'} className={`mt-3 min-h-56 w-full rounded-2xl border bg-white px-4 py-3 font-normal leading-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${fieldErrors.personalEssay ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} />
          <FieldError id="personalEssay" error={fieldErrors.personalEssay} />
          <span id="consultant-essay-help" className="mt-2 block font-normal text-slate-500">{t('consultant.essayHelp')}</span>
          <span id="consultant-word-count" className={`mt-2 block font-semibold ${wordCount > 400 ? 'text-rose-700' : 'text-slate-600'}`} aria-live="polite">{t('consultant.wordCount', { count: new Intl.NumberFormat(language).format(wordCount) })}</span>
        </div>
        {error && <p role="alert" aria-live="assertive" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <button type="submit" disabled={submitting || subjectsLoading || subjectsError || wordCount > 400} className="w-full rounded-full bg-[var(--color-forest)] px-5 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto">{submitting ? t('consultant.submitting') : t('consultant.submit')}</button>
      </form>}
    </section>
  </main>
}

function ApplicationField({ label, ...props }) {
  const { error, ...inputProps } = props
  const inputId = inputProps.name
  return <div className="block text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label><input id={inputId} {...getFieldErrorProps(inputId, error)} className={`mt-2 w-full rounded-xl border bg-white px-4 py-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...inputProps} /><FieldError id={inputId} error={error} /></div>
}

export { ConsultantApplicationPage }
