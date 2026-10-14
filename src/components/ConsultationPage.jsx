import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'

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
        if (loadError) setError('Consultation history is unavailable until the consultation migration is applied.')
        else setRequests(data ?? [])
        setLoading(false)
      })

    return () => { active = false }
  }, [user])

  const updateField = (event) => {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
    setError('')
    setSuccess('')
  }

  const validate = () => {
    const required = [
      ['account_name', 'Enter your name.'],
      ['account_email', 'Enter your email.'],
      ['topic', 'Enter a consultation topic.'],
      ['grade_level', 'Select your grade level.'],
      ['intended_term', 'Enter your intended application term.'],
      ['target_countries', 'Enter the countries you are considering.'],
      ['background', 'Share some background, experiences, interests, and goals.'],
      ['questions', 'Enter the questions you want to discuss.'],
    ]
    for (const [field, message] of required) {
      if (!form[field].trim()) return message
    }
    if (form.background.trim().length < 20) return 'Background and goals must be at least 20 characters.'
    if (form.questions.trim().length < 10) return 'Questions must be at least 10 characters.'
    if (!/^\S+@\S+\.\S+$/.test(form.account_email.trim())) return 'Enter a valid email address.'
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
      setError('Supabase is not configured, so this request was not saved.')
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
      setError('Your request could not be saved. Check that the consultation migration is applied and try again.')
      return
    }
    setRequests((current) => [data, ...current])
    setForm(formForUser(user))
    setSuccess('Your consultation request was saved successfully.')
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Student support</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight">Request a consultation</h1>
      <p className="mt-5 max-w-3xl text-lg leading-8 text-slate-600">Share what you are working toward so a future support team can understand your questions. A request does not guarantee a consultation, admission, financial aid, or any other outcome.</p>
      <div className="mt-8 grid gap-8 lg:grid-cols-[1.1fr_0.9fr]">
        <form onSubmit={submitRequest} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Account name" name="account_name" value={form.account_name} onChange={updateField} maxLength={160} autoComplete="name" />
            <Field label="Account email" name="account_email" type="email" value={form.account_email} onChange={updateField} maxLength={320} readOnly autoComplete="email" />
            <Field label="Consultation topic" name="topic" value={form.topic} onChange={updateField} maxLength={160} placeholder="For example, application planning" />
            <SelectField label="Grade level" name="grade_level" value={form.grade_level} onChange={updateField} options={['Grade 9', 'Grade 10', 'Grade 11', 'Grade 12', 'Gap year', 'Other']} />
            <Field label="Intended application term" name="intended_term" value={form.intended_term} onChange={updateField} maxLength={100} placeholder="For example, Fall 2028" />
            <Field label="Target countries" name="target_countries" value={form.target_countries} onChange={updateField} maxLength={1000} placeholder="For example, United States and Canada" />
          </div>
          <div className="mt-5 grid gap-5">
            <TextArea label="Background, experiences, interests, and goals" name="background" value={form.background} onChange={updateField} maxLength={3000} />
            <TextArea label="Questions for the consultation" name="questions" value={form.questions} onChange={updateField} maxLength={3000} />
            <SelectField label="Preferred contact method" name="preferred_contact_method" value={form.preferred_contact_method} onChange={updateField} options={['Email', 'Video call', 'Phone call']} />
          </div>
          {error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
          {success && <p role="status" className="mt-5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{success}</p>}
          <button type="submit" disabled={submitting} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{submitting ? 'Saving request…' : 'Submit request'}</button>
        </form>

        <section aria-labelledby="history-heading" className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <h2 id="history-heading" className="text-2xl font-bold">Your request history</h2>
          {loading ? <p className="mt-5 text-slate-600">Loading your requests…</p> : requests.length === 0 ? <p className="mt-5 text-slate-600">You have not submitted a consultation request yet.</p> : <ul className="mt-5 space-y-4">{requests.map((request) => <li key={request.id} className="rounded-2xl bg-slate-50 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><h3 className="font-semibold">{request.topic}</h3><StatusBadge status={request.status} /></div><p className="mt-2 text-sm text-slate-600">{request.intended_term} · {request.preferred_contact_method}</p><p className="mt-1 text-xs text-slate-500">Submitted {new Date(request.created_at).toLocaleDateString()}</p></li>)}</ul>}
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
  return <label className="block text-sm font-semibold text-slate-700">{label}<select className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" name={name} value={value} onChange={onChange}><option value="">Choose one</option>{options.map((option) => <option key={option} value={option}>{option}</option>)}</select></label>
}

function StatusBadge({ status }) {
  const labels = { new: 'New', under_review: 'Under Review', completed: 'Completed' }
  return <span className="rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-800">{labels[status] || 'Status unavailable'}</span>
}

export { ConsultationPage }
