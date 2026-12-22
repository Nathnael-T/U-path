import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { apiRequest, fetchAllPages } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { AdminLearningContent } from './AdminLearningContent'
import { ConsultantApplicationsSection } from './ConsultantApplicationsSection'
import { ConsultationAdminWorkspace } from './ConsultationAdminWorkspace'
import { ADMIN_OVERVIEW_VIEW } from '../lib/routeAccess'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'

const emptyOpportunity = { title: '', organization: '', summary: '', eligibility: '', deadline: '', official_url: '', publication_status: 'draft', application_questions: '', opportunity_type: '', location_scope: '', location_details: '', work_arrangement: '', compensation_type: '', field_of_interest: '' }
const metadataOptions = {
  opportunity_type: ['volunteering', 'internship'],
  location_scope: ['ethiopia', 'international', 'remote'],
  work_arrangement: ['remote', 'in_person', 'hybrid'],
  compensation_type: ['paid', 'voluntary_unpaid', 'expenses_stipend'],
  field_of_interest: ['technology', 'education', 'environment_community', 'business_entrepreneurship', 'health_science', 'other'],
}

function AdminPage() {
  const { t, language } = useLanguage()
  const { user, loading: authLoading } = useAuth()
  const authorized = user?.roles?.includes('admin') === true
  const [loading, setLoading] = useState(true)
  const [dataLoadError, setDataLoadError] = useState(false)
  const [contentLoadError, setContentLoadError] = useState(false)
  const [opportunityLoadError, setOpportunityLoadError] = useState(false)
  const [error, setError] = useState('')
  const [opportunityFieldErrors, setOpportunityFieldErrors] = useState({})
  const [opportunities, setOpportunities] = useState([])
  const [applications, setApplications] = useState([])
  const [consultations, setConsultations] = useState([])
  const [essayExamples, setEssayExamples] = useState([])
  const [practiceQuestions, setPracticeQuestions] = useState([])
  const [consultantApplications, setConsultantApplications] = useState([])
  const [consultantLoadError, setConsultantLoadError] = useState(false)
  const [consultantInvitationStatuses, setConsultantInvitationStatuses] = useState([])
  const [consultantInvitationLoadError, setConsultantInvitationLoadError] = useState(false)
  const [opportunity, setOpportunity] = useState(emptyOpportunity)
  const [editingId, setEditingId] = useState(null)
  const [savingOpportunity, setSavingOpportunity] = useState(false)
  const [opportunityMessage, setOpportunityMessage] = useState('')
  const [activeView, setActiveView] = useState('overview')

  const loadAdminData = useCallback(async () => {
    setLoading(true)
    setError('')
    setDataLoadError(false)
    setContentLoadError(false)
    setOpportunityLoadError(false)
    setConsultantLoadError(false)
    setConsultantInvitationLoadError(false)
    try {
      if (activeView === 'overview') {
        const requestRows = await fetchAllPages('/api/consultations/admin/requests', 'requests')
        setConsultations(requestRows)
        setApplications([])
        setOpportunities([])
      } else if (activeView === 'consultant-applications') {
        const [applicationsResult, invitationsResult] = await Promise.allSettled([
          fetchAllPages('/api/consultant-recruitment/admin/applications', null),
          apiRequest('/api/consultant-recruitment/admin/invitations'),
        ])
        if (applicationsResult.status === 'fulfilled') {
          setConsultantApplications(applicationsResult.value.map((application) => ({
            ...application,
            specializations: (application.subjects || []).map((item) => item.subject),
          })))
        } else {
          setConsultantApplications([])
          setConsultantLoadError(true)
          setError(applicationsResult.reason.message || t('admin.consultant.loadError'))
        }
        if (invitationsResult.status === 'fulfilled') {
          setConsultantInvitationStatuses(invitationsResult.value.invitations.map((invitation) => ({
            ...invitation,
            invitation_status: invitation.status,
          })))
        } else {
          setConsultantInvitationStatuses([])
          setConsultantInvitationLoadError(true)
          setError(invitationsResult.reason.message || t('admin.consultant.inviteStatusError'))
        }
      } else if (activeView === 'consultations' || activeView === 'sessions') {
        return
      } else {
        if (activeView === 'opportunities') {
          const [opportunitiesResult, applicationsResult] = await Promise.all([
            fetchAllPages('/api/opportunities/admin', 'opportunities'),
            fetchAllPages('/api/opportunities/applications', 'applications'),
          ])
          setOpportunities(opportunitiesResult)
          setApplications(applicationsResult)
        } else if (activeView === 'essay-content' || activeView === 'sat-content') {
          const [essays, questions] = await Promise.all([
            fetchAllPages('/api/essays/admin', 'essays'),
            fetchAllPages('/api/learning/admin/questions', 'questions'),
          ])
          setEssayExamples(essays)
          setPracticeQuestions(questions)
        }
      }
    } catch (loadError) {
      setError(loadError.message || t('admin.error.load'))
      if (activeView === 'overview') setDataLoadError(true)
      if (activeView === 'essay-content' || activeView === 'sat-content') setContentLoadError(true)
      if (activeView === 'opportunities') setOpportunityLoadError(true)
      if (activeView === 'consultant-applications') {
        setConsultantLoadError(true)
      }
    } finally {
      setLoading(false)
    }
  }, [activeView, t])

  useEffect(() => { loadAdminData() }, [loadAdminData])

  useEffect(() => {
    const showOverview = () => setActiveView('overview')
    window.addEventListener('collegeprep-admin-home', showOverview)
    return () => window.removeEventListener('collegeprep-admin-home', showOverview)
  }, [])

  const updateOpportunityField = (event) => {
    const { name, value } = event.target
    setOpportunity((current) => ({ ...current, [name]: value }))
    setOpportunityFieldErrors((current) => clearFieldValidation(current, name))
    setError('')
  }

  const saveOpportunity = async (event) => {
    event.preventDefault()
    if (savingOpportunity) return
    setError('')
    setOpportunityFieldErrors({})
    setOpportunityMessage('')
    const invalidMetadata = Object.entries(metadataOptions).some(([field, allowed]) => opportunity[field] && !allowed.includes(opportunity[field]))
    if (invalidMetadata) {
      setError(t('admin.opMeta.validation'))
      return
    }
    setSavingOpportunity(true)
    const payload = {
      title: opportunity.title.trim(),
      organization: opportunity.organization.trim(),
      summary: opportunity.summary.trim(),
      eligibility: opportunity.eligibility.trim(),
      deadline: opportunity.deadline || null,
      official_url: opportunity.official_url.trim(),
      publication_status: opportunity.publication_status,
      application_questions: opportunity.application_questions.split('\n').map((question) => question.trim()).filter(Boolean),
      opportunity_type: opportunity.opportunity_type || null,
      location_scope: opportunity.location_scope || null,
      location_details: opportunity.location_details.trim() || null,
      work_arrangement: opportunity.work_arrangement || null,
      compensation_type: opportunity.compensation_type || null,
      field_of_interest: opportunity.field_of_interest || null,
    }
    try {
      if (editingId) {
        await apiRequest(`/api/opportunities/${editingId}`, { method: 'PATCH', body: payload })
      } else {
        await apiRequest('/api/opportunities', { method: 'POST', body: payload })
      }
      setOpportunity(emptyOpportunity)
      setEditingId(null)
      await loadAdminData()
      setOpportunityMessage(t('cms.saveSuccess'))
    } catch (saveError) {
      const validation = mapApiFieldErrors(saveError, Object.keys(emptyOpportunity))
      setOpportunityFieldErrors(validation.fieldErrors)
      setError(validation.formErrors.length
        ? validation.formErrors.join(' ')
        : (saveError.fieldErrors?.length ? '' : saveError.message || t('admin.error.save')))
    } finally {
      setSavingOpportunity(false)
    }
  }

  const changeStatus = async (table, id, status) => {
    setError('')
    try {
      if (table === 'opportunity_applications') {
        await apiRequest(`/api/opportunities/applications/${id}/status`, { method: 'PATCH', body: { status } })
      } else if (table === 'opportunities') {
        await apiRequest(`/api/opportunities/${id}`, { method: 'PATCH', body: { publication_status: status } })
      } else {
        throw new Error('Unsupported opportunity status change.')
      }
      await loadAdminData()
    } catch (statusError) {
      setError(statusError.message || t('admin.error.status'))
    }
  }

  const reviewConsultantApplication = async ({ id, decision, publicReason, adminNotes }) => {
    try {
      await apiRequest(`/api/consultant-recruitment/admin/applications/${id}/review`, {
        method: 'PATCH',
        body: {
          decision,
          public_rejection_reason: publicReason,
          admin_notes: adminNotes,
        },
      })
      await loadAdminData()
      return true
    } catch (reviewError) {
      setError(reviewError.message)
      return false
    }
  }

  const inviteConsultantApplication = async (applicationId) => {
    try {
      const { invitation, token } = await apiRequest(`/api/consultant-recruitment/admin/applications/${applicationId}/invitations`, {
        method: 'POST',
      })
      await loadAdminData()
      const inviteUrl = new URL(window.location.href)
      inviteUrl.search = `?invite=${encodeURIComponent(token)}`
      inviteUrl.hash = 'consultant-invite'
      return { ok: true, invitationId: invitation.id, inviteUrl: inviteUrl.toString() }
    } catch (inviteError) {
      return { ok: false, message: inviteError.message }
    }
  }

  const markInvitationSent = async (id) => {
    await apiRequest(`/api/consultant-recruitment/admin/invitations/${id}/sent`, { method: 'PATCH' })
    await loadAdminData()
  }

  const failInvitation = async (id) => {
    await apiRequest(`/api/consultant-recruitment/admin/invitations/${id}/failed`, { method: 'PATCH' })
    await loadAdminData()
  }

  if (authLoading || loading && authorized) return <main className="mx-auto max-w-6xl px-6 py-16 lg:px-8"><p className="text-slate-600">{t('admin.view.loading')}</p></main>
  if (!authorized) return <main className="mx-auto max-w-3xl px-6 py-16"><h1 className="text-4xl font-bold">{t('admin.accessRequired')}</h1><p className="mt-5 text-slate-600">{t('admin.restricted')}</p>{error && <p role="alert" className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{error}</p>}</main>

  const pendingConsultations = consultations.filter((item) => item.status === 'new' || item.status === 'under_review').length
  return (
    <main className="mx-auto grid max-w-[1500px] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[250px_minmax(0,1fr)] lg:px-8 lg:py-8">
      <AdminSidebar activeView={activeView} setActiveView={setActiveView} t={t} />
      <div className="min-w-0">
        <div className="mb-6 flex flex-col gap-4 border-b border-[var(--color-border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-terracotta)]">{t('admin.eyebrow')}</p><h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{activeView === 'overview' ? t('admin.view.title') : activeView === 'consultations' ? t('admin.nav.consultations') : activeView === 'sessions' ? t('session.admin.title') : activeView === 'opportunities' ? t('admin.nav.opportunities') : activeView === 'consultant-applications' ? t('admin.consultant.title') : t(activeView === 'essay-content' ? 'admin.content.essays' : 'admin.content.questions')}</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">{activeView === 'overview' ? t('admin.view.description') : activeView === 'consultant-applications' ? t('admin.consultant.description') : activeView === 'sessions' ? t('session.admin.intro') : t('admin.intro')}</p></div>
          <button type="button" onClick={loadAdminData} disabled={loading} className="w-fit rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)] disabled:opacity-60">{loading ? t('common.loading') : t('admin.view.retry')}</button>
        </div>
        {error && <div role="alert" className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between"><span>{error}</span>{dataLoadError && <button type="button" onClick={loadAdminData} className="w-fit font-semibold underline underline-offset-2">{t('admin.view.retry')}</button>}</div>}

        {activeView === 'overview' && <Overview consultations={consultations} pending={pendingConsultations} dataLoadError={dataLoadError} setActiveView={setActiveView} t={t} />}
        {(activeView === 'consultations' || activeView === 'sessions') && <ConsultationAdminWorkspace />}
        {activeView === 'opportunities' && <div className="space-y-6"><ReviewSection title={t('admin.applications')} empty={t('admin.view.noApplications')} count={applications.length} countLabel={t('admin.view.count', { count: applications.length })}>{applications.map((item) => <ReviewItem key={item.id} title={t('admin.opportunityApplication')} subtitle={t('admin.submittedBy', { date: new Date(item.created_at).toLocaleString(language), user: item.user_id })} status={item.status} options={['under_review', 'accepted', 'rejected']} onStatus={(status) => changeStatus('opportunity_applications', item.id, status)} details={<><p><strong>{t('admin.grade')}</strong> {item.grade_level}</p><p><strong>{t('admin.motivation')}</strong> {item.motivation}</p><p><strong>{t('admin.experience')}</strong> {item.relevant_experience || t('admin.notProvided')}</p><p><strong>{t('admin.skills')}</strong> {item.skills || t('admin.notProvided')}</p><p><strong>{t('admin.achievements')}</strong> {item.achievements || t('admin.notProvided')}</p><p><strong>{t('admin.availability')}</strong> {item.availability}</p><p><strong>{t('admin.opportunityQuestions')}</strong> {Object.keys(item.responses || {}).length ? JSON.stringify(item.responses) : t('admin.none')}</p></>} />)}</ReviewSection><OpportunityManager opportunity={opportunity} setOpportunity={setOpportunity} editingId={editingId} setEditingId={setEditingId} savingOpportunity={savingOpportunity} fieldErrors={opportunityFieldErrors} setFieldErrors={setOpportunityFieldErrors} message={opportunityMessage} setMessage={setOpportunityMessage} loading={loading} loadError={opportunityLoadError} onReload={loadAdminData} onFieldChange={updateOpportunityField} onSubmit={saveOpportunity} opportunities={opportunities} t={t} /></div>}
        {activeView === 'consultant-applications' && <ConsultantApplicationsSection applications={consultantApplications} invitationStatuses={consultantInvitationStatuses} loadError={consultantLoadError} invitationLoadError={consultantInvitationLoadError} loading={loading} onReview={reviewConsultantApplication} onInvite={inviteConsultantApplication} onMarkInvitationSent={markInvitationSent} onFailInvitation={failInvitation} />}
        {(activeView === 'essay-content' || activeView === 'sat-content') && <AdminLearningContent type={activeView} essays={essayExamples} questions={practiceQuestions} onReload={loadAdminData} loading={loading} loadError={contentLoadError} />}
      </div>
    </main>
  )
}

function AdminSidebar({ activeView, setActiveView, t }) {
  return <aside className="h-fit rounded-3xl border border-[var(--color-border)] bg-white p-4 shadow-sm lg:sticky lg:top-28" aria-label={t('admin.nav.workspace')}>
    <div className="border-b border-[var(--color-border)] px-3 pb-4"><p className="font-serif text-xl font-semibold text-[var(--color-forest)]">The '<span className="text-[var(--color-terracotta)]">U</span>' Path</p><p className="mt-1 text-xs text-slate-500">{t('admin.title')}</p></div>
    <nav className="mt-4 space-y-5">
      <SidebarSection title={t('admin.nav.management')}><SidebarButton active={activeView === ADMIN_OVERVIEW_VIEW} onClick={() => setActiveView(ADMIN_OVERVIEW_VIEW)}>{t('admin.nav.overview')}</SidebarButton><SidebarButton active={activeView === 'consultations' || activeView === 'sessions'} onClick={() => setActiveView('consultations')}>{t('admin.nav.consultations')}</SidebarButton><SidebarButton active={activeView === 'opportunities'} onClick={() => setActiveView('opportunities')}>{t('admin.nav.opportunities')}</SidebarButton><SidebarButton active={activeView === 'consultant-applications'} onClick={() => setActiveView('consultant-applications')}>{t('admin.consultant.title')}</SidebarButton></SidebarSection>
    </nav>
  </aside>
}

function SidebarSection({ title, children }) { return <section><h2 className="px-3 text-[0.68rem] font-bold uppercase tracking-[0.16em] text-slate-400">{title}</h2><div className="mt-2 space-y-1">{children}</div></section> }
function SidebarButton({ active, onClick, children }) { return <button type="button" aria-current={active ? 'page' : undefined} onClick={onClick} className={`flex min-h-10 w-full items-center gap-3 rounded-xl px-3 py-2 text-start text-sm font-semibold transition ${active ? 'bg-[var(--color-forest-soft)] text-[var(--color-forest)]' : 'text-slate-600 hover:bg-[var(--color-canvas)] hover:text-[var(--color-forest)]'}`}><NavIcon type="section" />{children}</button> }
function NavIcon({ type }) {
  const paths = { section: 'M4 6h16M4 12h16M4 18h16', 'essay-guide': 'M8 4h10v16H6V6h2m2 4h5m-5 4h5', 'sat-practice': 'M4 19h16M6 16l4-5 3 2 5-7', 'common-app': 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5' }
  return <svg aria-hidden="true" className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[type] || paths.section} /></svg>
}

function Overview({ consultations, pending, dataLoadError, setActiveView, t }) {
  const stats = [
    [t('admin.view.pending'), dataLoadError ? '—' : pending, 'consultations', 'M4 6h16M4 12h16M4 18h10'],
    [t('admin.nav.consultations'), dataLoadError ? '—' : consultations.length, 'consultations', 'M4 6h16M4 12h16M4 18h10'],
  ]
  return <>
    <section aria-label={t('admin.view.title')} className="grid gap-4 sm:grid-cols-2">
      {stats.map(([label, value, view, icon]) => <button key={label} type="button" onClick={() => setActiveView(view)} className="rounded-2xl border border-[var(--color-border)] bg-white p-5 text-start shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]"><div className="flex items-center justify-between gap-3"><span className="text-sm font-medium leading-5 text-slate-600">{label}</span><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--color-forest-soft)] text-[var(--color-forest)]"><svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg></span></div><span className="mt-5 block font-serif text-3xl font-semibold text-[var(--color-ink)]">{value}</span></button>)}
    </section>
    <section className="mt-6 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-6" aria-labelledby="admin-pending-heading"><h2 id="admin-pending-heading" className="text-xl font-semibold">{t('admin.view.pendingWork')}</h2><div className="mt-5 space-y-3"><button type="button" onClick={() => setActiveView('consultations')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[var(--color-border)] p-4 text-start transition hover:border-[var(--color-forest)] hover:bg-[var(--color-canvas)]"><span><span className="block font-semibold">{t('admin.view.reviewQueue')}</span><span className="mt-1 block text-sm text-slate-500">{dataLoadError ? '—' : t('admin.view.count', { count: pending })}</span></span><span aria-hidden="true" className="text-xl text-[var(--color-forest)]">→</span></button></div>{consultations.length === 0 && !dataLoadError && <p className="mt-4 text-sm text-slate-500">{t('admin.view.noConsultations')}</p>}</section>
  </>
}

function OpportunityManager({ opportunity, setOpportunity, editingId, setEditingId, savingOpportunity, fieldErrors, setFieldErrors, message, setMessage, loading, loadError, onReload, onFieldChange, onSubmit, opportunities, t }) {
  const formRef = useRef(null)
  const focusForm = () => focusContentForm(formRef.current)
  const startCreate = () => {
    setOpportunity(emptyOpportunity)
    setEditingId(null)
    setFieldErrors({})
    setMessage('')
    focusForm()
  }
  const startEdit = (item) => {
    setEditingId(item.id)
    setOpportunity({ ...emptyOpportunity, ...item, deadline: item.deadline || '', location_details: item.location_details || '', opportunity_type: item.opportunity_type || '', location_scope: item.location_scope || '', work_arrangement: item.work_arrangement || '', compensation_type: item.compensation_type || '', field_of_interest: item.field_of_interest || '', application_questions: (item.application_questions || []).join('\n') })
    setFieldErrors({})
    setMessage('')
    focusForm()
  }
  return <>
    <section className="rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-7" aria-labelledby="opportunity-management">
      <div className="flex flex-col gap-2 border-b border-[var(--color-border)] pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div><h2 id="opportunity-management" className="text-2xl font-semibold">{t('admin.opportunities')}</h2><p className="mt-1 text-sm text-slate-500">{t('admin.view.opportunityForm')}</p></div>
        <div className="flex flex-wrap items-center gap-3"><span className="text-sm font-medium text-slate-500">{t('admin.view.count', { count: opportunities.length })}</span><button type="button" onClick={startCreate} className="rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('admin.createOpportunity')}</button></div>
      </div>
      {loading && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-600">{t('admin.view.loading')}</p>}
      {loadError && <div role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><p>{t('admin.error.load')}</p><button type="button" onClick={onReload} disabled={loading} className="mt-3 rounded-full border border-amber-700 px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800 disabled:opacity-60">{t('admin.view.retry')}</button></div>}
      <div className="mt-5 space-y-3">{!loading && !loadError && opportunities.length === 0 ? <p className="rounded-2xl bg-[var(--color-canvas)] p-4 text-sm text-slate-600">{t('admin.view.noOpportunities')}</p> : opportunities.map((item) => <article key={item.id} className="flex flex-col gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="truncate font-semibold">{item.title}</p><p className="mt-1 text-sm text-slate-600">{item.organization} · {t(`admin.${item.publication_status}`)} · {item.opportunity_type ? t(`op.discovery.${item.opportunity_type}`) : t('admin.opMeta.unknown')}</p></div><button type="button" onClick={() => startEdit(item)} className="w-fit rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold text-[var(--color-forest)] hover:border-[var(--color-forest)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('admin.edit')}</button></article>)}</div>
    </section>
    <section ref={formRef} id="opportunity-creation-form" tabIndex={-1} aria-labelledby="opportunity-form-heading" className="scroll-mt-32 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-forest)] sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="opportunity-form-heading" className="text-2xl font-semibold">{t(editingId ? 'admin.edit' : 'admin.createOpportunity')}</h2></div>
      {savingOpportunity && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-600">{t('admin.saving')}</p>}
      {message && <p role="status" aria-live="polite" className="mt-4 text-sm text-emerald-800">{message}</p>}
      <form onSubmit={onSubmit} className="mt-5 grid gap-4 md:grid-cols-2">
        <AdminInput label={t('admin.titleField')} name="title" value={opportunity.title} onChange={onFieldChange} error={fieldErrors.title} required />
        <AdminInput label={t('admin.organization')} name="organization" value={opportunity.organization} onChange={onFieldChange} error={fieldErrors.organization} required />
        <AdminInput label={t('admin.officialUrl')} name="official_url" type="url" value={opportunity.official_url} onChange={onFieldChange} error={fieldErrors.official_url} required />
        <AdminInput label={t('admin.deadline')} name="deadline" type="date" value={opportunity.deadline} onChange={onFieldChange} error={fieldErrors.deadline} />
        <AdminTextArea label={t('admin.summary')} name="summary" value={opportunity.summary} onChange={onFieldChange} error={fieldErrors.summary} required />
        <AdminTextArea label={t('admin.eligibility')} name="eligibility" value={opportunity.eligibility} onChange={onFieldChange} error={fieldErrors.eligibility} required />
        <AdminSelect label={t('admin.opMeta.type')} name="opportunity_type" value={opportunity.opportunity_type} onChange={onFieldChange} error={fieldErrors.opportunity_type} t={t} options={ [['volunteering', 'op.discovery.volunteering'], ['internship', 'op.discovery.internship']]} />
        <AdminSelect label={t('admin.opMeta.locationScope')} name="location_scope" value={opportunity.location_scope} onChange={onFieldChange} error={fieldErrors.location_scope} t={t} options={[['ethiopia', 'op.discovery.ethiopia'], ['international', 'op.discovery.international'], ['remote', 'op.discovery.remote']]} />
        <AdminInput label={t('admin.opMeta.locationDetails')} name="location_details" value={opportunity.location_details} onChange={onFieldChange} error={fieldErrors.location_details} maxLength={240} />
        <AdminSelect label={t('admin.opMeta.work')} name="work_arrangement" value={opportunity.work_arrangement} onChange={onFieldChange} error={fieldErrors.work_arrangement} t={t} options={[['remote', 'op.discovery.remote'], ['in_person', 'op.discovery.inPerson'], ['hybrid', 'op.discovery.hybrid']]} />
        <AdminSelect label={t('admin.opMeta.compensation')} name="compensation_type" value={opportunity.compensation_type} onChange={onFieldChange} error={fieldErrors.compensation_type} t={t} options={[['paid', 'op.discovery.paid'], ['voluntary_unpaid', 'op.discovery.unpaid'], ['expenses_stipend', 'op.discovery.expenses']]} />
        <AdminSelect label={t('admin.opMeta.field')} name="field_of_interest" value={opportunity.field_of_interest} onChange={onFieldChange} error={fieldErrors.field_of_interest} t={t} options={[['technology', 'op.discovery.technology'], ['education', 'op.discovery.education'], ['environment_community', 'op.discovery.environment'], ['business_entrepreneurship', 'op.discovery.business'], ['health_science', 'op.discovery.health'], ['other', 'op.discovery.other']]} />
        <AdminTextArea label={t('admin.questions')} name="application_questions" value={opportunity.application_questions} onChange={onFieldChange} error={fieldErrors.application_questions} />
        <div className="text-sm font-semibold text-slate-700"><label htmlFor="publication_status">{t('admin.publicationStatus')}</label><select id="publication_status" className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal" name="publication_status" value={opportunity.publication_status} onChange={onFieldChange} {...getFieldErrorProps('publication_status', fieldErrors.publication_status)}><option value="draft">{t('admin.draft')}</option><option value="published">{t('admin.published')}</option><option value="archived">{t('admin.archived')}</option></select><FieldError id="publication_status" error={fieldErrors.publication_status} /></div>
        <div className="flex flex-wrap items-center gap-3 md:col-span-2"><button disabled={savingOpportunity} className="rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white hover:bg-[var(--color-forest-dark)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:opacity-60">{savingOpportunity ? t('admin.saving') : editingId ? t('admin.saveChanges') : t('admin.createOpportunity')}</button>{editingId && <button type="button" onClick={startCreate} className="rounded-full border border-[var(--color-border-strong)] px-5 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('admin.cancelEdit')}</button>}</div>
      </form>
    </section>
  </>
}

function AdminInput({ label, error, ...props }) { const generatedId = useId(); const inputId = props.name || generatedId; return <div className="text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label><input id={inputId} className={`mt-2 w-full rounded-xl border px-4 py-3 font-normal ${error ? 'border-rose-600' : 'border-slate-300'}`} {...getFieldErrorProps(inputId, error)} {...props} /><FieldError id={inputId} error={error} /></div> }
function AdminSelect({ label, name, value, onChange, options, t, error }) { return <div className="text-sm font-semibold text-slate-700"><label htmlFor={name}>{label}</label><select id={name} name={name} value={value} onChange={onChange} {...getFieldErrorProps(name, error)} className={`mt-2 w-full rounded-xl border bg-white px-4 py-3 font-normal ${error ? 'border-rose-600' : 'border-slate-300'}`}><option value="">{t('admin.opMeta.unknown')}</option>{options.map(([option, key]) => <option key={option} value={option}>{t(key)}</option>)}</select><FieldError id={name} error={error} /></div> }
function AdminTextArea({ label, error, ...props }) { const generatedId = useId(); const inputId = props.name || generatedId; return <div className="text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label><textarea id={inputId} className={`mt-2 min-h-28 w-full rounded-xl border px-4 py-3 font-normal ${error ? 'border-rose-600' : 'border-slate-300'}`} {...getFieldErrorProps(inputId, error)} {...props} /><FieldError id={inputId} error={error} /></div> }
function ReviewSection({ title, empty, children, countLabel }) { return <section className="rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-7" aria-labelledby="review-section-heading"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="review-section-heading" className="text-2xl font-semibold">{title}</h2>{countLabel && <span className="rounded-full bg-[var(--color-canvas)] px-3 py-1 text-xs font-semibold text-slate-600">{countLabel}</span>}</div><div className="mt-5 space-y-4">{children || <p className="rounded-2xl bg-[var(--color-canvas)] p-4 text-sm text-slate-600">{empty}</p>}</div></section> }
function ReviewItem({ title, subtitle, status, options, onStatus, details, actions }) { const [open, setOpen] = useState(false); const { t } = useLanguage(); return <article className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4"><div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><h3 className="font-semibold">{title}</h3><p className="mt-1 break-words text-sm text-slate-600">{subtitle}</p><p className={`mt-2 inline-flex rounded-full px-3 py-1 text-xs font-semibold ${statusTone(status)}`}>{t('admin.review', { status: formatStatus(status, t) })}</p></div><div className="flex flex-wrap items-center gap-2">{actions}<button type="button" onClick={() => setOpen((value) => !value)} className="rounded-full border border-[var(--color-border-strong)] bg-white px-3 py-2 text-sm font-semibold">{open ? t('admin.hideDetails') : t('admin.viewDetails')}</button><select aria-label={t('admin.changeStatus', { title })} value={status} onChange={(event) => onStatus(event.target.value)} className="max-w-full rounded-full border border-[var(--color-border-strong)] bg-white px-3 py-2 text-sm font-semibold text-[var(--color-forest)]"><option value={status}>{formatStatus(status, t)}</option>{options.filter((option) => option !== status).map((option) => <option key={option} value={option}>{formatStatus(option, t)}</option>)}</select></div></div>{open && <div className="mt-4 space-y-2 border-t border-[var(--color-border)] pt-4 text-sm leading-6 text-slate-700">{details}</div>}</article> }
function formatStatus(status, t) { return t(`status.${status}`) || status }
function statusTone(status) { return { new: 'bg-sky-50 text-sky-800', under_review: 'bg-amber-50 text-amber-900', accepted: 'bg-emerald-50 text-emerald-900', completed: 'bg-emerald-50 text-emerald-900', rejected: 'bg-rose-50 text-rose-900' }[status] || 'bg-slate-100 text-slate-700' }

export { AdminPage }
