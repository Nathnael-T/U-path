import { useEffect, useMemo, useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'
import { buildPreferredSchedule, validateConsultantApplication } from '../lib/consultantApplication'
import { getConsultationSubjectLabel } from '../lib/consultationSubjects'

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7]
const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function wordCountOf(text) {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

function ConsultantApplicationPage() {
  const { t, language } = useLanguage()
  const [form, setForm] = useState({ fullName: '', email: '', phoneNumber: '', age: '', personalEssay: '' })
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
  const wordCount = useMemo(() => wordCountOf(form.personalEssay), [form.personalEssay])
  const update = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }))

  useEffect(() => {
    if (!supabase) {
      setSubjectsLoading(false)
      setSubjectsError(true)
      return undefined
    }
    let active = true
    setSubjectsLoading(true)
    setSubjectsError(false)
    supabase.rpc('list_active_consultation_subjects').then(({ data, error: catalogError }) => {
      if (!active) return
      setSubjects(data || [])
      setSubjectsError(Boolean(catalogError))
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
    setSuccess(false)
    if (!supabase) { setError(t('consultant.unavailable')); return }
    if (subjectsError || subjects.length === 0) { setError(t('consultant.subjectsError')); return }
    const preferredSchedule = buildPreferredSchedule(workingDays, startsLocal, endsLocal, timeZone.trim())
    const validationError = validateConsultantApplication(form, selectedSubjects, {
      days: workingDays,
      startsLocal,
      endsLocal,
      timeZone: timeZone.trim(),
    })
    if (validationError) { setError(t(validationError)); return }
    setSubmitting(true)
    try {
      const { error: submitError } = await supabase.functions.invoke('submit-consultant-application', {
        body: {
          fullName: form.fullName.trim(),
          email: form.email.trim(),
          phoneNumber: form.phoneNumber.trim(),
          age: Number(form.age),
          personalEssay: form.personalEssay.trim(),
          subjectIds: selectedSubjects,
          preferredSchedule,
        },
      })
      if (submitError) {
        const status = submitError.context?.status
        setError(status === 503 ? t('consultant.unavailable') : status === 409 ? t('consultant.duplicate') : t('consultant.error'))
        return
      }
      setSuccess(true)
      setForm({ fullName: '', email: '', phoneNumber: '', age: '', personalEssay: '' })
      setSelectedSubjects([])
      setWorkingDays([])
    } catch {
      setError(t('consultant.error'))
    } finally {
      setSubmitting(false)
    }
  }

  return <main className="mx-auto max-w-3xl px-6 py-12 lg:px-8 lg:py-16">
    <a href="#" className="text-sm font-semibold text-[var(--color-forest)] underline underline-offset-4">← {t('consultant.back')}</a>
    <header className="mt-8"><p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-terracotta)]">The 'U' Path</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">{t('consultant.applyTitle')}</h1><p className="mt-4 leading-7 text-slate-600">{t('consultant.applyIntro')}</p><p className="mt-4 rounded-2xl border border-[var(--color-border)] bg-white p-4 text-sm leading-6 text-slate-600">{t('consultant.accountNotice')}</p></header>

    <section className="mt-8 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-8">
      {success ? <div role="status" aria-live="polite"><h2 className="text-2xl font-semibold">{t('consultant.successTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('consultant.success')}</p></div> : <form noValidate onSubmit={submit} className="space-y-5">
        <ApplicationField label={t('consultant.fullName')} name="fullName" value={form.fullName} onChange={update} maxLength={120} autoComplete="name" required />
        <ApplicationField label={t('consultant.email')} name="email" type="email" value={form.email} onChange={update} maxLength={320} autoComplete="email" required />
        <ApplicationField label={t('consultant.phone')} name="phoneNumber" type="tel" value={form.phoneNumber} onChange={update} maxLength={40} autoComplete="tel" required />
        <ApplicationField label={t('consultant.age')} name="age" type="number" value={form.age} onChange={update} min={18} max={120} step={1} inputMode="numeric" required />
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-700">{t('consultant.subjects')}</legend>
          <p className="text-sm font-normal leading-6 text-slate-600">{t('consultant.subjectsHelp')}</p>
          {subjectsLoading ? <p role="status" aria-live="polite" className="text-sm text-slate-600">{t('consultant.subjectsLoading')}</p>
            : subjectsError ? <div role="alert" className="space-y-2 text-sm text-rose-800"><p>{t('consultant.subjectsError')}</p><button type="button" onClick={() => setCatalogRefresh((value) => value + 1)} className="font-semibold underline underline-offset-4">{t('consultant.retry')}</button></div>
              : <>
                <label className="flex min-h-11 items-start gap-3 rounded-xl border border-[var(--color-border-strong)] p-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={subjects.length > 0 && selectedSubjects.length === subjects.length} onChange={(event) => setSelectedSubjects(event.target.checked ? subjects.map((subject) => subject.id) : [])} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{t('consultant.allSubjects')}</span>
                </label>
                <div className="grid gap-2 sm:grid-cols-2">{subjects.map((subject) => <label key={subject.id} className="flex min-h-11 items-start gap-3 rounded-xl border border-[var(--color-border-strong)] p-3 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
                  <input type="checkbox" checked={selectedSubjects.includes(subject.id)} onChange={(event) => setSelectedSubjects((current) => event.target.checked ? [...current, subject.id] : current.filter((id) => id !== subject.id))} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
                  <span>{getConsultationSubjectLabel(subject, t)}</span>
                </label>)}</div>
              </>}
        </fieldset>
        <fieldset className="space-y-4 rounded-2xl border border-[var(--color-border)] p-4">
          <legend className="px-1 text-sm font-semibold text-slate-700">{t('consultant.preferredSchedule')}</legend>
          <p className="text-sm leading-6 text-slate-600">{t('consultant.scheduleApprovalNotice')}</p>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-700">{t('consultant.workingDays')}</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{WEEKDAYS.map((day) => <label key={day} className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--color-border-strong)] px-3 py-2 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-forest)]">
              <input type="checkbox" checked={workingDays.includes(day)} onChange={(event) => setWorkingDays((current) => event.target.checked ? [...current, day].sort((left, right) => left - right) : current.filter((value) => value !== day))} className="h-4 w-4 accent-[var(--color-forest)]" />
              <span>{t(`consultant.weekday.${day}`)}</span>
            </label>)}</div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <ApplicationField label={t('consultant.startTime')} name="startsLocal" type="time" value={startsLocal} onChange={(event) => setStartsLocal(event.target.value)} required />
            <ApplicationField label={t('consultant.endTime')} name="endsLocal" type="time" value={endsLocal} onChange={(event) => setEndsLocal(event.target.value)} required />
          </div>
          <ApplicationField label={t('consultant.timeZone')} name="timeZone" value={timeZone} onChange={(event) => setTimeZone(event.target.value)} maxLength={100} autoComplete="off" required />
          <p className="text-xs leading-5 text-slate-500">{t('consultant.timeZoneHint')}</p>
        </fieldset>
        <label className="block text-sm font-semibold text-slate-700">{t('consultant.essay')}<span className="mt-1 block font-normal text-slate-600">{t('consultant.essayPrompt')}</span>
          <textarea name="personalEssay" value={form.personalEssay} onChange={update} maxLength={12000} required aria-describedby="consultant-essay-help consultant-word-count" className="mt-3 min-h-56 w-full rounded-2xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal leading-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" />
          <span id="consultant-essay-help" className="mt-2 block font-normal text-slate-500">{t('consultant.essayHelp')}</span>
          <span id="consultant-word-count" className={`mt-2 block font-semibold ${wordCount > 400 ? 'text-rose-700' : 'text-slate-600'}`} aria-live="polite">{t('consultant.wordCount', { count: new Intl.NumberFormat(language).format(wordCount) })}</span>
        </label>
        {error && <p role="alert" aria-live="assertive" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <button type="submit" disabled={submitting || subjectsLoading || subjectsError || wordCount > 400} className="w-full rounded-full bg-[var(--color-forest)] px-5 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto">{submitting ? t('consultant.submitting') : t('consultant.submit')}</button>
      </form>}
    </section>
  </main>
}

function ApplicationField({ label, ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<input className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" {...props} /></label>
}

export { ConsultantApplicationPage }
