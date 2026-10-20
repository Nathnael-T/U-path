import { useMemo, useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'

function wordCountOf(text) {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

function ConsultantApplicationPage() {
  const { t, language } = useLanguage()
  const [form, setForm] = useState({ fullName: '', email: '', phoneNumber: '', grade: '', personalEssay: '' })
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const wordCount = useMemo(() => wordCountOf(form.personalEssay), [form.personalEssay])
  const update = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }))

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setSuccess(false)
    if (!supabase) { setError(t('consultant.unavailable')); return }
    if (wordCount > 400) { setError(t('consultant.error')); return }
    setSubmitting(true)
    try {
      const { error: submitError } = await supabase.functions.invoke('submit-consultant-application', {
        body: {
          fullName: form.fullName.trim(),
          email: form.email.trim(),
          phoneNumber: form.phoneNumber.trim(),
          grade: form.grade.trim(),
          personalEssay: form.personalEssay.trim(),
        },
      })
      if (submitError) {
        const status = submitError.context?.status
        setError(status === 503 ? t('consultant.unavailable') : t('consultant.error'))
        return
      }
      setSuccess(true)
      setForm({ fullName: '', email: '', phoneNumber: '', grade: '', personalEssay: '' })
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
      {success ? <div role="status" aria-live="polite"><h2 className="text-2xl font-semibold">{t('consultant.successTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('consultant.success')}</p></div> : <form onSubmit={submit} className="space-y-5">
        <ApplicationField label={t('consultant.fullName')} name="fullName" value={form.fullName} onChange={update} maxLength={120} autoComplete="name" required />
        <ApplicationField label={t('consultant.email')} name="email" type="email" value={form.email} onChange={update} maxLength={320} autoComplete="email" required />
        <ApplicationField label={t('consultant.phone')} name="phoneNumber" type="tel" value={form.phoneNumber} onChange={update} maxLength={40} autoComplete="tel" required />
        <ApplicationField label={t('consultant.grade')} name="grade" value={form.grade} onChange={update} maxLength={80} required />
        <label className="block text-sm font-semibold text-slate-700">{t('consultant.essay')}<span className="mt-1 block font-normal text-slate-600">{t('consultant.essayPrompt')}</span>
          <textarea name="personalEssay" value={form.personalEssay} onChange={update} maxLength={12000} required aria-describedby="consultant-essay-help consultant-word-count" className="mt-3 min-h-56 w-full rounded-2xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal leading-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" />
          <span id="consultant-essay-help" className="mt-2 block font-normal text-slate-500">{t('consultant.essayHelp')}</span>
          <span id="consultant-word-count" className={`mt-2 block font-semibold ${wordCount > 400 ? 'text-rose-700' : 'text-slate-600'}`} aria-live="polite">{t('consultant.wordCount', { count: new Intl.NumberFormat(language).format(wordCount) })}</span>
        </label>
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <button type="submit" disabled={submitting || wordCount > 400} className="w-full rounded-full bg-[var(--color-forest)] px-5 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto">{submitting ? t('consultant.submitting') : t('consultant.submit')}</button>
      </form>}
    </section>
  </main>
}

function ApplicationField({ label, ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<input className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" {...props} /></label>
}

export { ConsultantApplicationPage }
