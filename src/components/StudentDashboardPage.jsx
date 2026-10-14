import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { subjectLabels } from '../data/satQuestions'

function StudentDashboardPage() {
  const { user } = useAuth()
  const [data, setData] = useState({ attempts: [], applications: [], consultations: [], opportunities: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user || !supabase) {
      setLoading(false)
      setError('Supabase is not configured, so private dashboard data is unavailable.')
      return undefined
    }

    let active = true
    setLoading(true)
    Promise.all([
      supabase.from('practice_attempts').select('id, subject, answered_count, correct_count, completed_at').order('completed_at', { ascending: false }).limit(5),
      supabase.from('opportunity_applications').select('id, opportunity_id, status, created_at').order('created_at', { ascending: false }).limit(10),
      supabase.from('consultation_requests').select('id, topic, status, created_at').order('created_at', { ascending: false }).limit(10),
      supabase.from('opportunities').select('id, title').eq('publication_status', 'published'),
    ]).then(([attemptsResult, applicationsResult, consultationsResult, opportunitiesResult]) => {
      if (!active) return
      const failures = [attemptsResult, applicationsResult, consultationsResult, opportunitiesResult].filter((result) => result.error)
      if (failures.length) setError('Some dashboard data could not be loaded. Apply all migrations and try again.')
      setData({
        attempts: attemptsResult.data ?? [],
        applications: applicationsResult.data ?? [],
        consultations: consultationsResult.data ?? [],
        opportunities: opportunitiesResult.data ?? [],
      })
      setLoading(false)
    })
    return () => { active = false }
  }, [user])

  if (loading) return <main className="mx-auto max-w-6xl px-6 py-16 lg:px-8"><p className="text-slate-600">Loading your private dashboard…</p></main>

  const opportunityNames = Object.fromEntries(data.opportunities.map((item) => [item.id, item.title]))
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Your space</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight">Student dashboard</h1>
      <p className="mt-5 text-lg text-slate-600">Your saved practice attempts, applications, and consultation requests appear here when Supabase is configured.</p>
      {error && <p role="alert" className="mt-6 rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{error}</p>}
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <DashboardCard title="SAT practice" link="#sat-practice" linkLabel="Practice now">
          {data.attempts.length === 0 ? <p className="text-sm text-slate-600">No saved attempts yet.</p> : <ul className="space-y-3">{data.attempts.map((attempt) => <li key={attempt.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{subjectLabels[attempt.subject] || attempt.subject}</p><p className="mt-1 text-slate-600">{attempt.correct_count} correct of {attempt.answered_count} answered</p><p className="mt-1 text-xs text-slate-500">{new Date(attempt.completed_at).toLocaleDateString()}</p></li>)}</ul>}
        </DashboardCard>
        <DashboardCard title="Opportunity applications" link="#opportunities" linkLabel="Explore opportunities">
          {data.applications.length === 0 ? <p className="text-sm text-slate-600">No submitted applications yet.</p> : <ul className="space-y-3">{data.applications.map((application) => <li key={application.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{opportunityNames[application.opportunity_id] || 'Opportunity application'}</p><p className="mt-1 text-slate-600">Status: {formatStatus(application.status)}</p><p className="mt-1 text-xs text-slate-500">{new Date(application.created_at).toLocaleDateString()}</p></li>)}</ul>}
        </DashboardCard>
        <DashboardCard title="Consultation requests" link="#consultation" linkLabel="Request support">
          {data.consultations.length === 0 ? <p className="text-sm text-slate-600">No consultation requests yet.</p> : <ul className="space-y-3">{data.consultations.map((request) => <li key={request.id} className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-semibold">{request.topic}</p><p className="mt-1 text-slate-600">Status: {formatStatus(request.status)}</p><p className="mt-1 text-xs text-slate-500">{new Date(request.created_at).toLocaleDateString()}</p></li>)}</ul>}
        </DashboardCard>
      </div>
      <section aria-labelledby="links-heading" className="mt-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h2 id="links-heading" className="text-2xl font-bold">Keep preparing</h2>
        <div className="mt-5 flex flex-wrap gap-3">{[['#sat-practice', 'SAT Practice'], ['#common-app', 'Common App Guide'], ['#essay-guide', 'Essay Guide'], ['#opportunities', 'Opportunities'], ['#consultation', 'Consultation']].map(([href, label]) => <a key={href} href={href} className="rounded-full border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">{label}</a>)}</div>
      </section>
    </main>
  )
}

function DashboardCard({ title, link, linkLabel, children }) {
  return <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm"><div className="flex items-start justify-between gap-3"><h2 className="text-xl font-bold">{title}</h2><a href={link} className="text-sm font-semibold text-indigo-700 hover:text-indigo-900">{linkLabel}</a></div><div className="mt-5">{children}</div></section>
}

function formatStatus(status) {
  return { new: 'New', under_review: 'Under Review', accepted: 'Accepted', rejected: 'Rejected', completed: 'Completed' }[status] || 'Status unavailable'
}

export { StudentDashboardPage }
