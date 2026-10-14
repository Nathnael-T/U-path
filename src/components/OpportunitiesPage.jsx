import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'

const initialForm = {
  grade_level: '',
  motivation: '',
  relevant_experience: '',
  skills: '',
  achievements: '',
  availability: '',
  responses: {},
}

function OpportunitiesPage({ onNavigate }) {
  const { user } = useAuth()
  const [opportunities, setOpportunities] = useState([])
  const [applications, setApplications] = useState([])
  const [selectedOpportunity, setSelectedOpportunity] = useState(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [applicationsLoading, setApplicationsLoading] = useState(false)
  const [error, setError] = useState('')
  const [applicationsError, setApplicationsError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    if (!supabase) {
      setError('Supabase is not configured. Add your local environment values to load published opportunities.')
      setLoading(false)
      return undefined
    }

    let active = true
    supabase
      .from('opportunities')
      .select('id, title, organization, summary, eligibility, deadline, official_url, application_questions')
      .eq('publication_status', 'published')
      .order('deadline', { ascending: true, nullsFirst: false })
      .then(({ data, error: loadError }) => {
        if (!active) return
        if (loadError) setError('Published opportunities could not be loaded. Please try again later.')
        else setOpportunities(data ?? [])
        setLoading(false)
      })

    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!user || !supabase) {
      setApplications([])
      setApplicationsLoading(false)
      return undefined
    }

    let active = true
    setApplicationsLoading(true)
    setApplicationsError('')
    supabase
      .from('opportunity_applications')
      .select('id, opportunity_id, grade_level, status, created_at')
      .order('created_at', { ascending: false })
      .then(({ data, error: loadError }) => {
        if (!active) return
        if (loadError) setApplicationsError('Your applications could not be loaded. Apply the Phase 8A migration if it has not been applied yet.')
        else setApplications(data ?? [])
        setApplicationsLoading(false)
      })

    return () => { active = false }
  }, [user])

  const visibleOpportunities = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return opportunities.filter((opportunity) => {
      const matchesSearch = !normalizedSearch || [opportunity.title, opportunity.organization, opportunity.summary, opportunity.eligibility].some((value) => value.toLowerCase().includes(normalizedSearch))
      const matchesFilter = filter === 'all' || (filter === 'deadline' && opportunity.deadline)
      return matchesSearch && matchesFilter
    })
  }, [filter, opportunities, search])

  const handleApplicationSuccess = async (application) => {
    setSuccess('Your application was submitted successfully with status New.')
    setSelectedOpportunity(null)
    setApplications((current) => [application, ...current])
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <header className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Verified opportunities</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">Find your next opportunity</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">Browse opportunities published by CollegePrep administrators. Always open the official source and verify current eligibility, deadlines, and requirements before applying.</p>
      </header>

      {error && <p role="alert" className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {success && <p role="status" className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">{success}</p>}

      <section className="mt-8 rounded-3xl bg-white p-5 shadow-lg shadow-slate-200" aria-label="Opportunity filters">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <label className="text-sm font-semibold text-slate-700">Search opportunities<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Title, organization, or topic" className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4" /></label>
          <label className="text-sm font-semibold text-slate-700">Filter<select value={filter} onChange={(event) => setFilter(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4"><option value="all">All published</option><option value="deadline">Has deadline</option></select></label>
        </div>
      </section>

      <section className="mt-8" aria-labelledby="directory-heading">
        <div className="flex items-end justify-between gap-4"><h2 id="directory-heading" className="text-2xl font-bold tracking-tight">Opportunity directory</h2><span className="text-sm text-slate-500">{loading ? 'Loading…' : `${visibleOpportunities.length} shown`}</span></div>
        {loading && <p className="mt-6 text-slate-600">Loading published opportunities…</p>}
        {!loading && visibleOpportunities.length === 0 && <div className="mt-6 rounded-3xl border border-dashed border-indigo-300 bg-indigo-50 p-8 text-indigo-950"><h3 className="text-xl font-semibold">No published opportunities yet</h3><p className="mt-2 text-sm leading-6">Verified opportunities will appear here after a trusted administrator publishes them. Try a different search if opportunities are already available.</p></div>}
        {!loading && visibleOpportunities.length > 0 && <div className="mt-6 grid gap-6 md:grid-cols-2">{visibleOpportunities.map((opportunity) => <OpportunityCard key={opportunity.id} opportunity={opportunity} user={user} onApply={() => { setSuccess(''); setSelectedOpportunity(opportunity) }} onSignIn={() => onNavigate('auth/signin')} />)}</div>}
      </section>

      {selectedOpportunity && <ApplicationPanel opportunity={selectedOpportunity} onClose={() => setSelectedOpportunity(null)} onSuccess={handleApplicationSuccess} />}

      {user && <section className="mt-12" aria-labelledby="applications-heading"><div className="flex items-end justify-between gap-4"><h2 id="applications-heading" className="text-2xl font-bold tracking-tight">My applications</h2>{applicationsLoading && <span className="text-sm text-slate-500">Loading…</span>}</div>{applicationsError && <p role="alert" className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">{applicationsError}</p>}{!applicationsLoading && !applicationsError && applications.length === 0 && <p className="mt-4 text-slate-600">You have not submitted an application yet.</p>}{!applicationsLoading && !applicationsError && applications.length > 0 && <div className="mt-5 overflow-hidden rounded-3xl bg-white shadow-lg shadow-slate-200"><ul className="divide-y divide-slate-100">{applications.map((application) => <li key={application.id} className="flex flex-col gap-2 p-5 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">{opportunities.find((opportunity) => opportunity.id === application.opportunity_id)?.title || 'Opportunity application'}</p><p className="text-sm text-slate-500">Submitted {new Date(application.created_at).toLocaleDateString()} · {application.grade_level}</p></div><StatusBadge status={application.status} /></li>)}</ul></div>}</section>}
    </main>
  )
}

function OpportunityCard({ opportunity, user, onApply, onSignIn }) {
  return <article className="flex flex-col rounded-3xl bg-white p-6 shadow-lg shadow-slate-200"><div className="flex-1"><p className="text-sm font-semibold uppercase tracking-[0.15em] text-amber-600">{opportunity.organization}</p><h3 className="mt-3 text-xl font-bold">{opportunity.title}</h3><p className="mt-3 leading-7 text-slate-600">{opportunity.summary}</p><p className="mt-4 text-sm leading-6 text-slate-600"><strong className="text-slate-800">Eligibility:</strong> {opportunity.eligibility}</p>{opportunity.deadline && <p className="mt-3 text-sm font-semibold text-slate-700">Deadline: {formatDate(opportunity.deadline)}</p>}</div><div className="mt-6 flex flex-wrap gap-3"><a href={opportunity.official_url} target="_blank" rel="noreferrer" className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700">Official source</a>{user ? <button type="button" onClick={onApply} className="rounded-full bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800">Apply</button> : <button type="button" onClick={onSignIn} className="rounded-full bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800">Sign in to apply</button>}</div></article>
}

function ApplicationPanel({ opportunity, onClose, onSuccess }) {
  const { user } = useAuth()
  const [form, setForm] = useState(initialForm)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const questions = Array.isArray(opportunity.application_questions) ? opportunity.application_questions.filter((question) => typeof question === 'string') : []

  const updateField = (field, value) => setForm((current) => ({ ...current, [field]: value }))

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    if (!user || !supabase) {
      setError('You must be signed in with Supabase configured to submit an application.')
      return
    }
    if (form.grade_level.trim().length < 1 || form.motivation.trim().length < 20 || form.availability.trim().length < 3) {
      setError('Please provide your grade level, at least 20 characters of motivation, and your availability.')
      return
    }

    setSubmitting(true)
    const responses = questions.reduce((result, question, index) => ({ ...result, [String(index)]: form.responses[index] || '' }), {})
    const { data, error: submitError } = await supabase
      .from('opportunity_applications')
      .insert({
        opportunity_id: opportunity.id,
        grade_level: form.grade_level.trim(),
        motivation: form.motivation.trim(),
        relevant_experience: form.relevant_experience.trim() || null,
        skills: form.skills.trim() || null,
        achievements: form.achievements.trim() || null,
        availability: form.availability.trim(),
        responses,
      })
      .select('id, opportunity_id, grade_level, status, created_at')
      .single()
    setSubmitting(false)

    if (submitError) {
      setError(submitError.code === '23505' ? 'You have already submitted an application for this opportunity.' : 'Your application could not be submitted. Please try again.')
      return
    }
    onSuccess(data)
  }

  return <div className="fixed inset-0 z-20 overflow-y-auto bg-slate-900/40 px-4 py-8" role="dialog" aria-modal="true" aria-labelledby="application-title"><div className="mx-auto max-w-2xl rounded-3xl bg-white p-6 shadow-2xl sm:p-8"><div className="flex items-start justify-between gap-4"><div><p className="text-sm font-semibold uppercase tracking-[0.15em] text-amber-600">Application</p><h2 id="application-title" className="mt-2 text-2xl font-bold">{opportunity.title}</h2></div><button type="button" onClick={onClose} aria-label="Close application form" className="rounded-lg p-2 text-2xl text-slate-500 hover:bg-slate-100">×</button></div><p className="mt-4 text-sm text-slate-600">Your application will start with status <strong>New</strong>. Text fields only—do not include sensitive information you do not need to share.</p>{error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}<form onSubmit={submit} className="mt-6 space-y-4"><TextField label="Grade level" value={form.grade_level} onChange={(value) => updateField('grade_level', value)} maxLength={100} required placeholder="For example, Grade 12" /><TextArea label="Why are you applying?" value={form.motivation} onChange={(value) => updateField('motivation', value)} maxLength={3000} required placeholder="Explain your motivation…" /><TextArea label="Relevant experience" value={form.relevant_experience} onChange={(value) => updateField('relevant_experience', value)} maxLength={3000} placeholder="Relevant projects, service, work, or learning…" /><TextArea label="Skills" value={form.skills} onChange={(value) => updateField('skills', value)} maxLength={2000} placeholder="Skills related to this opportunity…" /><TextArea label="Achievements" value={form.achievements} onChange={(value) => updateField('achievements', value)} maxLength={2000} placeholder="Achievements you want the reviewer to know…" /><TextArea label="Availability" value={form.availability} onChange={(value) => updateField('availability', value)} maxLength={1500} required placeholder="When and how much time can you commit?" />{questions.map((question, index) => <TextArea key={`${question}-${index}`} label={question} value={form.responses[index] || ''} onChange={(value) => setForm((current) => ({ ...current, responses: { ...current.responses, [index]: value } }))} maxLength={2000} required />)}<div className="flex flex-wrap justify-end gap-3 pt-3"><button type="button" onClick={onClose} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700">Cancel</button><button type="submit" disabled={submitting} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{submitting ? 'Submitting…' : 'Submit application'}</button></div></form></div></div>
}

function TextField({ label, value, onChange, ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<input value={value} onChange={(event) => onChange(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4" {...props} /></label>
}

function TextArea({ label, value, onChange, ...props }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<textarea value={value} onChange={(event) => onChange(event.target.value)} rows="4" className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4" {...props} /></label>
}

function StatusBadge({ status }) {
  const labels = { new: 'New', under_review: 'Under Review', accepted: 'Accepted', rejected: 'Rejected' }
  return <span className="rounded-full bg-indigo-50 px-3 py-1 text-sm font-semibold text-indigo-800">{labels[status] || 'New'}</span>
}

function formatDate(value) {
  return new Date(`${value}T00:00:00`).toLocaleDateString()
}

export { OpportunitiesPage }
