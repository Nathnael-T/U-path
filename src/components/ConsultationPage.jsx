import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'

const emptyForm = {
  account_name: '',
  account_email: '',
  topic: '',
  grade_level: '',
  intended_term: '',
  target_countries: '',
  background: '',
  questions: '',
  preferred_contact_method: 'Email',
}

function formForUser(user) {
  return {
    ...emptyForm,
    account_name: user?.user_metadata?.display_name || user?.user_metadata?.full_name || '',
    account_email: user?.email || '',
  }
}

function ConsultationPage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [form, setForm] = useState(() => formForUser(user))
  const [requests, setRequests] = useState([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    setForm(formForUser(user))
  }, [user])

  useEffect(() => {
    if (!user || !supabase) {
      setLoading(false)
      return undefined
    }

    let active = true
    setLoading(true)
    supabase
      .from('consultation_requests')
      .select('id, topic, intended_term, preferred_contact_method, status, created_at')
      .order('created_at', { ascending: false })
      .then(({ data, error: loadError }) => {
        if (!active) return
        if (loadError) setError(t('consultation.error.history'))
        else setRequests(data ?? [])
        setLoading(false)
      })

    return () => { active = false }
  }, [user, t])

  const updateField = (event) => {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
    setError('')
    setSuccess('')
  }

  const validate = () => {
    const required = [
      ['account_name', 'consultation.error.name'],
      ['account_email', 'consultation.error.email'],
      ['topic', 'consultation.error.topic'],
      ['grade_level', 'consultation.error.grade'],
      ['intended_term', 'consultation.error.term'],
      ['target_countries', 'consultation.error.countries'],
      ['background', 'consultation.error.background'],
      ['questions', 'consultation.error.questions'],
    ]
    for (const [field, messageKey] of required) {
      if (!form[field].trim()) return t(messageKey)
    }
    if (form.background.trim().length < 20) return t('consultation.error.backgroundLength')
    if (form.questions.trim().length < 10) return t('consultation.error.questionsLength')
    if (!/^\S+@\S+\.\S+$/.test(form.account_email.trim())) return t('consultation.error.emailFormat')
    return ''
  }

  const submitRequest = async (event) => {
    event.preventDefault()
    setError('')
    setSuccess('')
    const validationError = validate()
    if (validationError) {
      setError(validationError)
      return
    }
    if (!supabase) {
      setError(t('consultation.error.notSavedConfig'))
      return
    }

    setSubmitting(true)
    const { data, error: saveError } = await supabase
      .from('consultation_requests')
      .insert({ ...form })
      .select('id, topic, intended_term, preferred_contact_method, status, created_at')
      .single()
    setSubmitting(false)

    if (saveError || !data) {
      setError(t('consultation.error.notSaved'))
      return
    }
    setRequests((current) => [data, ...current])
    setForm(formForUser(user))
    setSuccess(t('consultation.success'))
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">{t('consultation.eyebrow')}</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight">{t('consultation.title')}</h1>
      <p className="mt-5 max-w-3xl text-lg leading-8 text-slate-600">{t('consultation.intro')}</p>
      <div className="mt-8 grid gap-8 lg:grid-cols-[1.1fr_0.9fr]">
        <form onSubmit={submitRequest} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label={t('consultation.name')} name="account_name" value={form.account_name} onChange={updateField} maxLength={160} autoComplete="name" />
            <Field label={t('consultation.email')} name="account_email" type="email" value={form.account_email} onChange={updateField} maxLength={320} readOnly autoComplete="email" />
            <Field label={t('consultation.topic')} name="topic" value={form.topic} onChange={updateField} maxLength={160} placeholder={t('consultation.topicHint')} />
            <SelectField label={t('consultation.grade')} name="grade_level" value={form.grade_level} onChange={updateField} options={['Grade 9', 'Grade 10', 'Grade 11', 'Grade 12', 'Gap year', 'Other'].map((value) => ({ value, label: value.startsWith('Grade ') ? t('consultation.gradeOption', { grade: value.slice(6) }) : t(`consultation.${value === 'Gap year' ? 'gapYear' : 'other'}`) }))} />
            <Field label={t('consultation.term')} name="intended_term" value={form.intended_term} onChange={updateField} maxLength={100} placeholder={t('consultation.termHint')} />
            <Field label={t('consultation.countries')} name="target_countries" value={form.target_countries} onChange={updateField} maxLength={1000} placeholder={t('consultation.countriesHint')} />
          </div>
          <div className="mt-5 grid gap-5">
            <TextArea label={t('consultation.background')} name="background" value={form.background} onChange={updateField} maxLength={3000} />
            <TextArea label={t('consultation.questions')} name="questions" value={form.questions} onChange={updateField} maxLength={3000} />
            <SelectField label="Preferred contact method" name="preferred_contact_method" value={form.preferred_contact_method} onChange={updateField} options={[{ value: 'Email', label: t('consultation.emailOption') }, { value: 'Video call', label: t('consultation.videoOption') }, { value: 'Phone call', label: t('consultation.phoneOption') }]} />
          </div>
          {error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
          {success && <p role="status" className="mt-5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{success}</p>}
          <button type="submit" disabled={submitting} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{submitting ? t('consultation.saving') : t('consultation.submit')}</button>
        </form>

        <section aria-labelledby="history-heading" className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <h2 id="history-heading" className="text-2xl font-bold">{t('consultation.history')}</h2>
          {loading ? <p className="mt-5 text-slate-600">{t('consultation.loading')}</p> : requests.length === 0 ? <p className="mt-5 text-slate-600">{t('consultation.empty')}</p> : <ul className="mt-5 space-y-4">{requests.map((request) => <li key={request.id} className="rounded-2xl bg-slate-50 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><h3 className="font-semibold">{request.topic}</h3><StatusBadge status={request.status} /></div><p className="mt-2 text-sm text-slate-600">{t('consultation.submittedMeta', { term: request.intended_term, method: t(`consultation.method.${request.preferred_contact_method}`) })}</p><p className="mt-1 text-xs text-slate-500">{t('consultation.submitted', { date: new Date(request.created_at).toLocaleDateString(language) })}</p></li>)}</ul>}
        </section>
      </div>
    </main>
  )
}

function Field({ label, name, value, onChange, type = 'text', ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<input className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 read-only:bg-slate-100" type={type} name={name} value={value} onChange={onChange} {...props} /></label>
}

function TextArea({ label, name, value, onChange, ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<textarea className="mt-2 min-h-32 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" name={name} value={value} onChange={onChange} {...props} /></label>
}

function SelectField({ label, name, value, onChange, options }) {
  const { t } = useLanguage()
  return <label className="block text-sm font-semibold text-slate-700">{label}<select className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" name={name} value={value} onChange={onChange}><option value="">{t('consultation.chooseOne')}</option>{options.map((option) => typeof option === 'string' ? <option key={option} value={option}>{option}</option> : <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
}

function StatusBadge({ status }) {
  const { t } = useLanguage()
  return <span className="rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-800">{t(`status.${status}`) || t('status.unavailable')}</span>
}

export { ConsultationPage }
