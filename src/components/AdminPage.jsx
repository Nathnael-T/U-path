import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

const emptyOpportunity = { title: '', organization: '', summary: '', eligibility: '', deadline: '', official_url: '', publication_status: 'draft', application_questions: '' }

function AdminPage() {
  const [authorized, setAuthorized] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [opportunities, setOpportunities] = useState([])
  const [applications, setApplications] = useState([])
  const [consultations, setConsultations] = useState([])
  const [opportunity, setOpportunity] = useState(emptyOpportunity)
  const [editingId, setEditingId] = useState(null)
  const [savingOpportunity, setSavingOpportunity] = useState(false)

  const loadAdminData = async () => {
    if (!supabase) {
      setError('Supabase is not configured. Admin data was not loaded.')
      setLoading(false)
      return
    }
    const { data: isAdmin, error: authError } = await supabase.rpc('is_admin')
    if (authError) {
      setError('Admin authorization could not be checked. Apply the admin migration and try again.')
      setAuthorized(false)
      setLoading(false)
      return
    }
    setAuthorized(Boolean(isAdmin))
    if (!isAdmin) {
      setLoading(false)
      return
    }

    const [opportunitiesResult, applicationsResult, consultationsResult] = await Promise.all([
      supabase.from('opportunities').select('*').order('created_at', { ascending: false }),
      supabase.from('opportunity_applications').select('*').order('created_at', { ascending: false }),
      supabase.from('consultation_requests').select('*').order('created_at', { ascending: false }),
    ])
    const failed = [opportunitiesResult, applicationsResult, consultationsResult].find((result) => result.error)
    if (failed) setError('Some admin data could not be loaded. Check the migration order and database permissions.')
    setOpportunities(opportunitiesResult.data ?? [])
    setApplications(applicationsResult.data ?? [])
    setConsultations(consultationsResult.data ?? [])
    setLoading(false)
  }

  useEffect(() => { loadAdminData() }, [])

  const updateOpportunityField = (event) => setOpportunity((current) => ({ ...current, [event.target.name]: event.target.value }))

  const saveOpportunity = async (event) => {
    event.preventDefault()
    setError('')
    setSavingOpportunity(true)
    const payload = {
      ...opportunity,
      deadline: opportunity.deadline || null,
      application_questions: opportunity.application_questions.split('\n').map((question) => question.trim()).filter(Boolean),
    }
    const request = editingId
      ? supabase.from('opportunities').update(payload).eq('id', editingId).select().single()
      : supabase.from('opportunities').insert(payload).select().single()
    const { error: saveError } = await request
    setSavingOpportunity(false)
    if (saveError) {
      setError('The opportunity could not be saved. Check every field and your admin permissions.')
      return
    }
    setOpportunity(emptyOpportunity)
    setEditingId(null)
    await loadAdminData()
  }

  const changeStatus = async (table, id, status) => {
    setError('')
    const { error: updateError } = await supabase.from(table).update({ status }).eq('id', id)
    if (updateError) setError('That status change was rejected. The record may already be closed or the migration may be missing.')
    else await loadAdminData()
  }

  if (loading) return <main className="mx-auto max-w-6xl px-6 py-16 lg:px-8"><p className="text-slate-600">Checking administrator access…</p></main>
  if (!authorized) return <main className="mx-auto max-w-3xl px-6 py-16 lg:px-8"><h1 className="text-4xl font-bold">Administrator access required</h1><p className="mt-5 text-slate-600">This area is restricted. No role was changed automatically.</p>{error && <p role="alert" className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{error}</p>}</main>

  return (
    <main className="mx-auto max-w-7xl px-6 py-12 lg:px-8 lg:py-16">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Trusted workflow</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight">Admin workspace</h1>
      <p className="mt-5 max-w-3xl text-lg text-slate-600">Verify every opportunity against its official source before publishing. Student submissions are private and should only be reviewed for the intended workflow.</p>
      {error && <p role="alert" className="mt-6 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
      <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8" aria-labelledby="opportunity-management"><h2 id="opportunity-management" className="text-2xl font-bold">Opportunities</h2><form onSubmit={saveOpportunity} className="mt-5 grid gap-4 md:grid-cols-2"><AdminInput label="Title" name="title" value={opportunity.title} onChange={updateOpportunityField} required /><AdminInput label="Organization" name="organization" value={opportunity.organization} onChange={updateOpportunityField} required /><AdminInput label="Official URL" name="official_url" type="url" value={opportunity.official_url} onChange={updateOpportunityField} required /><AdminInput label="Deadline" name="deadline" type="date" value={opportunity.deadline} onChange={updateOpportunityField} /><AdminTextArea label="Summary" name="summary" value={opportunity.summary} onChange={updateOpportunityField} required /><AdminTextArea label="Eligibility" name="eligibility" value={opportunity.eligibility} onChange={updateOpportunityField} required /><AdminTextArea label="Application questions, one per line" name="application_questions" value={opportunity.application_questions} onChange={updateOpportunityField} /><label className="text-sm font-semibold text-slate-700">Publication status<select className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal" name="publication_status" value={opportunity.publication_status} onChange={updateOpportunityField}><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option></select></label><div className="flex items-center gap-3 md:col-span-2"><button disabled={savingOpportunity} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-60">{savingOpportunity ? 'Saving…' : editingId ? 'Save changes' : 'Create opportunity'}</button>{editingId && <button type="button" onClick={() => { setOpportunity(emptyOpportunity); setEditingId(null) }} className="rounded-full border border-slate-300 px-5 py-3 font-semibold">Cancel edit</button>}</div></form><div className="mt-8 space-y-3">{opportunities.map((item) => <div key={item.id} className="flex flex-col gap-3 rounded-2xl bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">{item.title}</p><p className="text-sm text-slate-600">{item.organization} · {item.publication_status}</p></div><button type="button" onClick={() => { setEditingId(item.id); setOpportunity({ ...item, deadline: item.deadline || '', application_questions: (item.application_questions || []).join('\n') }) }} className="rounded-full border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700">Edit</button></div>)}</div></section>
      <ReviewSection title="Applications" empty="No applications to review yet.">{applications.map((item) => <ReviewItem key={item.id} title="Opportunity application" subtitle={`Submitted ${new Date(item.created_at).toLocaleString()} · User ${item.user_id}`} status={item.status} options={['under_review', 'accepted', 'rejected']} onStatus={(status) => changeStatus('opportunity_applications', item.id, status)} details={<><p><strong>Grade:</strong> {item.grade_level}</p><p><strong>Motivation:</strong> {item.motivation}</p><p><strong>Experience:</strong> {item.relevant_experience || 'Not provided'}</p><p><strong>Skills:</strong> {item.skills || 'Not provided'}</p><p><strong>Achievements:</strong> {item.achievements || 'Not provided'}</p><p><strong>Availability:</strong> {item.availability}</p><p><strong>Opportunity questions:</strong> {Object.keys(item.responses || {}).length ? JSON.stringify(item.responses) : 'None'}</p></>} />)}</ReviewSection>
      <ReviewSection title="Consultation requests" empty="No consultation requests to review yet.">{consultations.map((item) => <ReviewItem key={item.id} title={item.topic} subtitle={`${item.account_name} · ${item.account_email} · Submitted ${new Date(item.created_at).toLocaleString()}`} status={item.status} options={['under_review', 'completed']} onStatus={(status) => changeStatus('consultation_requests', item.id, status)} details={<><p><strong>Grade:</strong> {item.grade_level}</p><p><strong>Application term:</strong> {item.intended_term}</p><p><strong>Countries:</strong> {item.target_countries}</p><p><strong>Background and goals:</strong> {item.background}</p><p><strong>Questions:</strong> {item.questions}</p><p><strong>Contact:</strong> {item.preferred_contact_method}</p></>} />)}</ReviewSection>
    </main>
  )
}

function AdminInput({ label, ...props }) { return <label className="text-sm font-semibold text-slate-700">{label}<input className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal" {...props} /></label> }
function AdminTextArea({ label, ...props }) { return <label className="text-sm font-semibold text-slate-700">{label}<textarea className="mt-2 min-h-28 w-full rounded-xl border border-slate-300 px-4 py-3 font-normal" {...props} /></label> }
function ReviewSection({ title, empty, children }) { return <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8" aria-labelledby={`${title}-heading`}><h2 id={`${title}-heading`} className="text-2xl font-bold">{title}</h2><div className="mt-5 space-y-4">{children || <p className="text-slate-600">{empty}</p>}</div></section> }
function ReviewItem({ title, subtitle, status, options, onStatus, details }) { const [open, setOpen] = useState(false); return <article className="rounded-2xl bg-slate-50 p-4"><div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div><h3 className="font-semibold">{title}</h3><p className="mt-1 text-sm text-slate-600">{subtitle}</p><p className="mt-1 text-sm font-semibold text-indigo-700">Current status: {formatStatus(status)}</p></div><div className="flex flex-wrap gap-2"><button type="button" onClick={() => setOpen((value) => !value)} className="rounded-full border border-slate-300 px-3 py-2 text-sm font-semibold">{open ? 'Hide details' : 'View details'}</button><select aria-label={`Change status for ${title}`} value={status} onChange={(event) => onStatus(event.target.value)} className="rounded-full border border-indigo-200 bg-white px-3 py-2 text-sm font-semibold text-indigo-700"><option value={status}>{formatStatus(status)}</option>{options.filter((option) => option !== status).map((option) => <option key={option} value={option}>{formatStatus(option)}</option>)}</select></div></div>{open && <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm leading-6 text-slate-700">{details}</div>}</article> }
function formatStatus(status) { return { new: 'New', under_review: 'Under Review', accepted: 'Accepted', rejected: 'Rejected', completed: 'Completed' }[status] || status }

export { AdminPage }
