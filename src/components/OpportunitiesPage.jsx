import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { apiRequest, fetchAllPages } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { filterOpportunities, getDeadlinePresentation, sortOpportunitiesByDeadline } from '../lib/opportunityFilters'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'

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
  const { t, language } = useLanguage()
  const [opportunities, setOpportunities] = useState([])
  const [applications, setApplications] = useState([])
  const [selectedOpportunity, setSelectedOpportunity] = useState(null)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [deadlineFilter, setDeadlineFilter] = useState('all')
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false)
  const [metadataFilters, setMetadataFilters] = useState({ location: 'all', workArrangement: 'all', compensation: 'all', field: 'all' })
  const [bookmarkedIds, setBookmarkedIds] = useState(() => new Set())
  const [bookmarkPendingIds, setBookmarkPendingIds] = useState(() => new Set())
  const [bookmarkError, setBookmarkError] = useState('')
  const [bookmarksLoading, setBookmarksLoading] = useState(false)
  const bookmarkRequestIds = useRef(new Set())
  const [loading, setLoading] = useState(true)
  const [applicationsLoading, setApplicationsLoading] = useState(false)
  const [error, setError] = useState('')
  const [applicationsError, setApplicationsError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    let active = true
    fetchAllPages('/api/opportunities', 'opportunities')
      .then((rows) => {
        if (!active) return
        setOpportunities(rows)
        setLoading(false)
      })
      .catch((loadError) => {
        if (!active) return
        setError(loadError.message || t('opportunities.error.load'))
        setLoading(false)
      })

    return () => { active = false }
  }, [t])

  useEffect(() => {
    if (!user) {
      setApplications([])
      setApplicationsLoading(false)
      return undefined
    }

    let active = true
    setApplicationsLoading(true)
    setApplicationsError('')
    fetchAllPages('/api/opportunities/applications', 'applications')
      .then((rows) => {
        if (!active) return
        setApplications(rows)
        setApplicationsLoading(false)
      })
      .catch((loadError) => {
        if (!active) return
        setApplicationsError(loadError.message || t('opportunities.error.applications'))
        setApplicationsLoading(false)
      })

    return () => { active = false }
  }, [user, t])

  useEffect(() => {
    if (!user) {
      setBookmarkedIds(new Set())
      setBookmarksLoading(false)
      return undefined
    }
    let active = true
    setBookmarkError('')
    setBookmarksLoading(true)
    fetchAllPages('/api/opportunities/bookmarks', 'bookmarks')
      .then((rows) => {
      if (!active) return
      setBookmarkedIds(new Set(rows.map((item) => item.opportunity_id)))
    })
      .catch(() => { if (active) setBookmarkError(t('op.discovery.bookmarksError')) })
      .finally(() => { if (active) setBookmarksLoading(false) })
    return () => { active = false }
  }, [user, t])

  const visibleOpportunities = useMemo(() => {
    const matching = filterOpportunities(opportunities, { search, type: typeFilter, deadline: deadlineFilter, ...metadataFilters })
    return sortOpportunitiesByDeadline(matching)
  }, [deadlineFilter, metadataFilters, opportunities, search, typeFilter])

  const resetFilters = () => {
    setSearch('')
    setTypeFilter('all')
    setDeadlineFilter('all')
    setMetadataFilters({ location: 'all', workArrangement: 'all', compensation: 'all', field: 'all' })
  }

  const updateMetadataFilter = (name, value) => setMetadataFilters((current) => ({ ...current, [name]: value }))

  const toggleBookmark = async (opportunity) => {
    if (!user) {
      navigateToSignIn()
      return
    }
    if (bookmarkRequestIds.current.has(opportunity.id)) return
    bookmarkRequestIds.current.add(opportunity.id)
    setBookmarkError('')
    setBookmarkPendingIds((current) => new Set(current).add(opportunity.id))
    const wasSaved = bookmarkedIds.has(opportunity.id)
    let mutationError = null
    try {
      if (wasSaved) {
        await apiRequest(`/api/opportunities/bookmarks/${opportunity.id}`, { method: 'DELETE' })
      } else {
        await apiRequest(`/api/opportunities/bookmarks/${opportunity.id}`, { method: 'POST' })
      }
    } catch (bookmarkMutationError) {
      mutationError = bookmarkMutationError
    } finally {
      bookmarkRequestIds.current.delete(opportunity.id)
      setBookmarkPendingIds((current) => { const next = new Set(current); next.delete(opportunity.id); return next })
    }
    if (mutationError) {
      setBookmarkError(mutationError.status === 409
        ? t('opportunities.error.bookmarkDuplicate')
        : t('op.discovery.saveError'))
      return
    }
    setBookmarkedIds((current) => {
      const next = new Set(current)
      if (wasSaved) next.delete(opportunity.id)
      else next.add(opportunity.id)
      return next
    })
  }

  const navigateToSignIn = () => {
    try { window.sessionStorage.setItem('collegeprep-auth-return-route', 'opportunities') } catch { /* Sign-in still works when storage is unavailable. */ }
    onNavigate('auth/signin')
  }

  const handleApplicationSuccess = async (application) => {
    setSuccess(t('opportunities.success'))
    setSelectedOpportunity(null)
    setApplications((current) => [application, ...current])
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <header className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">{t('opportunities.eyebrow')}</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">{t('opportunities.title')}</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">{t('opportunities.intro')}</p>
      </header>

      {error && <p role="alert" className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {success && <p role="status" className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">{success}</p>}
      {bookmarkError && <p role="alert" className="mt-8 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">{bookmarkError}</p>}

      <section className="mt-8" aria-label={t('opportunities.filters')}>
        <label className="block max-w-4xl text-sm font-semibold text-slate-700">{t('opportunities.search')}<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('opportunities.searchHint')} className="mt-2 w-full rounded-2xl border border-[var(--color-border-strong)] bg-white px-5 py-4 text-base font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4" /></label>
        <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label={t('op.discovery.type')}>
          {['all', 'volunteering', 'internship'].map((type) => <button key={type} type="button" aria-pressed={typeFilter === type} onClick={() => setTypeFilter(type)} className={`rounded-full border px-4 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${typeFilter === type ? 'border-[var(--color-forest)] bg-[var(--color-forest)] text-white' : 'border-[var(--color-border-strong)] bg-white text-[var(--color-forest)] hover:border-[var(--color-forest)]'}`}>{t(type === 'all' ? 'op.discovery.all' : `op.discovery.${type}`)}</button>)}
          <label className="ms-auto flex w-full items-center gap-2 text-sm font-semibold text-slate-700 sm:w-auto"><span>{t('op.discovery.deadlineLabel')}</span><select aria-label={t('op.discovery.deadlineLabel')} value={deadlineFilter} onChange={(event) => setDeadlineFilter(event.target.value)} className={`min-w-40 rounded-full border px-4 py-2 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4 ${deadlineFilter === 'all' ? 'border-[var(--color-border-strong)] bg-white' : 'border-[var(--color-forest)] bg-[var(--color-forest-soft)]'}`}><option value="all">{t('op.discovery.deadlineAll')}</option><option value="upcoming">{t('op.discovery.deadlineUpcoming')}</option><option value="past">{t('op.discovery.deadlinePast')}</option><option value="none">{t('op.discovery.deadlineNone')}</option></select></label>
          <button type="button" aria-expanded={moreFiltersOpen} aria-controls="opportunity-more-filters" onClick={() => setMoreFiltersOpen((value) => !value)} className={`rounded-full border px-4 py-2 text-sm font-semibold hover:border-[var(--color-forest)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${moreFiltersOpen || Object.values(metadataFilters).some((value) => value !== 'all') ? 'border-[var(--color-forest)] bg-[var(--color-forest-soft)] text-[var(--color-forest)]' : 'border-[var(--color-border-strong)] bg-white text-[var(--color-forest)]'}`}>{t(moreFiltersOpen ? 'op.discovery.fewerFilters' : 'op.discovery.moreFilters')}</button>
          <button type="button" onClick={resetFilters} className="rounded-full px-4 py-2 text-sm font-semibold text-[var(--color-terracotta)] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('op.discovery.clear')}</button>
        </div>
        {moreFiltersOpen && <div id="opportunity-more-filters" className="mt-4 grid gap-4 rounded-2xl border border-[var(--color-border)] bg-white/60 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetadataFilter label={t('op.discovery.location')} value={metadataFilters.location} onChange={(value) => updateMetadataFilter('location', value)} t={t} options={[['ethiopia', 'ethiopia'], ['international', 'international'], ['remote', 'remote']]} />
          <MetadataFilter label={t('op.discovery.work')} value={metadataFilters.workArrangement} onChange={(value) => updateMetadataFilter('workArrangement', value)} t={t} options={[['remote', 'remote'], ['in_person', 'inPerson'], ['hybrid', 'hybrid']]} />
          <MetadataFilter label={t('op.discovery.compensation')} value={metadataFilters.compensation} onChange={(value) => updateMetadataFilter('compensation', value)} t={t} options={[['paid', 'paid'], ['voluntary_unpaid', 'unpaid'], ['expenses_stipend', 'expenses']]} />
          <MetadataFilter label={t('op.discovery.field')} value={metadataFilters.field} onChange={(value) => updateMetadataFilter('field', value)} t={t} options={[['technology', 'technology'], ['education', 'education'], ['environment_community', 'environment'], ['business_entrepreneurship', 'business'], ['health_science', 'health'], ['other', 'other']]} />
        </div>}
      </section>

      <section className="mt-8" aria-labelledby="directory-heading">
        <div className="flex items-end justify-between gap-4"><h2 id="directory-heading" className="text-2xl font-bold tracking-tight">{t('opportunities.directory')}</h2><span className="text-sm text-slate-500">{loading ? t('common.loading') : t('opportunities.count', { count: visibleOpportunities.length })}</span></div>
        {loading && <p className="mt-6 text-slate-600">{t('opportunities.loading')}</p>}
        {!loading && visibleOpportunities.length === 0 && <div className="mt-6 rounded-3xl border border-dashed border-[var(--color-border-strong)] bg-white/60 p-8"><h3 className="text-xl font-semibold">{search || typeFilter !== 'all' || deadlineFilter !== 'all' || Object.values(metadataFilters).some((value) => value !== 'all') ? t('opportunities.emptyFiltered.title') : t('opportunities.empty.title')}</h3><p className="mt-2 text-sm leading-6 text-slate-600">{search || typeFilter !== 'all' || deadlineFilter !== 'all' || Object.values(metadataFilters).some((value) => value !== 'all') ? t('opportunities.emptyFiltered.description') : t('opportunities.empty.description')}</p>{(search || typeFilter !== 'all' || deadlineFilter !== 'all' || Object.values(metadataFilters).some((value) => value !== 'all')) && <button type="button" onClick={resetFilters} className="mt-4 rounded-full bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">{t('op.discovery.clear')}</button>}</div>}
        {!loading && visibleOpportunities.length > 0 && <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{visibleOpportunities.map((opportunity) => <OpportunityCard key={opportunity.id} opportunity={opportunity} user={user} saved={bookmarkedIds.has(opportunity.id)} saving={bookmarksLoading || bookmarkPendingIds.has(opportunity.id)} onToggleSave={() => toggleBookmark(opportunity)} onApply={() => { setSuccess(''); setSelectedOpportunity(opportunity) }} onSignIn={navigateToSignIn} />)}</div>}
      </section>

      {selectedOpportunity && <ApplicationPanel opportunity={selectedOpportunity} onClose={() => setSelectedOpportunity(null)} onSuccess={handleApplicationSuccess} />}

      {user && <section className="mt-12" aria-labelledby="applications-heading"><div className="flex items-end justify-between gap-4"><h2 id="applications-heading" className="text-2xl font-bold tracking-tight">{t('opportunities.myApplications')}</h2>{applicationsLoading && <span className="text-sm text-slate-500">{t('common.loading')}</span>}</div>{applicationsError && <p role="alert" className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">{applicationsError}</p>}{!applicationsLoading && !applicationsError && applications.length === 0 && <p className="mt-4 text-slate-600">{t('opportunities.emptyApplications')}</p>}{!applicationsLoading && !applicationsError && applications.length > 0 && <div className="mt-5 overflow-hidden rounded-3xl bg-white shadow-lg shadow-slate-200"><ul className="divide-y divide-slate-100">{applications.map((application) => <li key={application.id} className="flex flex-col gap-2 p-5 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">{opportunities.find((opportunity) => opportunity.id === application.opportunity_id)?.title || t('opportunities.applicationFallback')}</p><p className="text-sm text-slate-500">{t('opportunities.submitted', { date: new Date(application.created_at).toLocaleDateString(language), grade: application.grade_level })}</p></div><StatusBadge status={application.status} /></li>)}</ul></div>}</section>}
    </main>
  )
}

function OpportunityCard({ opportunity, user, saved, saving, onToggleSave, onApply, onSignIn }) {
  const { t, language } = useLanguage()
  const metadata = []
  if (opportunity.work_arrangement) metadata.push(t(`op.discovery.${opportunity.work_arrangement === 'in_person' ? 'inPerson' : opportunity.work_arrangement}`))
  if (opportunity.compensation_type) metadata.push(t(`op.discovery.${{ paid: 'paid', voluntary_unpaid: 'unpaid', expenses_stipend: 'expenses' }[opportunity.compensation_type]}`))
  if (opportunity.field_of_interest) metadata.push(t(`op.discovery.${{ technology: 'technology', education: 'education', environment_community: 'environment', business_entrepreneurship: 'business', health_science: 'health', other: 'other' }[opportunity.field_of_interest]}`))
  const locationLabel = opportunity.location_scope ? t(`op.discovery.${opportunity.location_scope === 'international' ? 'international' : opportunity.location_scope}`) : ''
  const deadline = getDeadlinePresentation(opportunity.deadline, language, t)
  const typeClass = opportunity.opportunity_type === 'internship' ? 'bg-[#F4E0D3] text-[#80452E]' : 'bg-[#F1E8C8] text-[#55513C]'
  return <article className="flex min-h-[410px] flex-col rounded-[18px] border border-[#E5E1D8] bg-[#FDFBF6] p-6">
    <div className="flex-1">
      <p className="text-sm font-semibold text-slate-600">{opportunity.organization}</p>
      <h3 className="mt-2 font-serif text-[22px] font-bold leading-tight text-[var(--color-forest)]">{opportunity.title}</h3>
      <p className="mt-4 text-base leading-[1.6] text-slate-600">{opportunity.summary}</p>
      <p className="mt-4 text-sm leading-6 text-slate-600"><strong className="text-slate-800">{t('opportunities.eligibility')}</strong> {opportunity.eligibility}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {opportunity.opportunity_type && <span className={`max-w-full rounded-full px-3 py-1.5 text-xs font-medium ${typeClass}`}>{t(`op.discovery.${opportunity.opportunity_type}`)}</span>}
        {locationLabel || opportunity.location_details ? <span aria-label={`${t('op.discovery.location')}: ${[locationLabel, opportunity.location_details].filter(Boolean).join(', ')}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#F1E8C8] px-3 py-1.5 text-xs font-medium text-[#55513C]"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0"><path d="M16 8.3c0 4.1-6 9-6 9s-6-4.9-6-9a6 6 0 1 1 12 0Z" stroke="currentColor" strokeWidth="1.5"/><circle cx="10" cy="8" r="2" stroke="currentColor" strokeWidth="1.5"/></svg><span className="break-words">{[locationLabel, opportunity.location_details].filter(Boolean).join(' · ') || t('op.discovery.locationPin')}</span></span> : null}
        {metadata.map((label) => <span key={label} className="max-w-full break-words rounded-full bg-[#ECEEE8] px-3 py-1.5 text-xs font-medium text-[#50574E]">{label}</span>)}
      </div>
      <div className="mt-5 rounded-xl border-t border-[#E5E1D8] pt-4 text-sm">
        <p className={`font-semibold ${deadline.expired ? 'text-[var(--color-terracotta)]' : 'text-[var(--color-forest)]'}`}>{deadline.relative}</p>
        {deadline.exact && <p className="mt-1 text-slate-600">{t('op.discovery.deadlineExact', { date: deadline.exact })}</p>}
      </div>
    </div>
    <button type="button" onClick={onToggleSave} disabled={saving} aria-label={`${user ? t(saved ? 'op.discovery.saved' : 'op.discovery.save') : t('op.discovery.signInToSave')}: ${opportunity.title}`} aria-busy={saving} className={`mt-5 inline-flex min-h-10 w-fit items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-wait disabled:opacity-60 ${saved ? 'border-[var(--color-forest)] bg-[var(--color-forest-soft)] text-[var(--color-forest)]' : 'border-[#C9CEC5] bg-transparent text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]'}`}>
      <svg aria-hidden="true" viewBox="0 0 20 20" fill={saved ? 'currentColor' : 'none'} className="h-4 w-4"><path d="m10 2.5 2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.5-4.6 2.5.9-5.2-3.8-3.7 5.2-.8L10 2.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/></svg>{saving ? t('op.discovery.bookmarkLoading') : user && saved ? t('op.discovery.saved') : user ? t('op.discovery.save') : t('op.discovery.signInToSave')}
    </button>
    <div className="mt-4 flex flex-wrap gap-3 border-t border-[#E5E1D8] pt-4"><a href={opportunity.official_url} target="_blank" rel="noreferrer" className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700">{t('opportunities.officialSource')}</a>{!deadline.expired && (user ? <button type="button" onClick={onApply} className="rounded-full bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800">{t('opportunities.apply')}</button> : <button type="button" onClick={onSignIn} className="rounded-full bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800">{t('opportunities.signInToApply')}</button>)}</div>
  </article>
}

function MetadataFilter({ label, value, onChange, t, options }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}<select value={value} onChange={(event) => onChange(event.target.value)} className={`mt-2 w-full rounded-xl border px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4 ${value === 'all' ? 'border-[var(--color-border-strong)] bg-white' : 'border-[var(--color-forest)] bg-[var(--color-forest-soft)]'}`}><option value="all">{t('op.discovery.any')}</option>{options.map(([option, labelKey]) => <option key={option} value={option}>{t(`op.discovery.${labelKey}`)}</option>)}</select></label>
}

function ApplicationPanel({ opportunity, onClose, onSuccess }) {
  const { user } = useAuth()
  const { t } = useLanguage()
  const [form, setForm] = useState(initialForm)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const questions = Array.isArray(opportunity.application_questions) ? opportunity.application_questions.filter((question) => typeof question === 'string') : []

  const updateField = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }))
    setFieldErrors((current) => clearFieldValidation(current, field))
    setError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setFieldErrors({})
    if (!user) {
      setError(t('opportunities.error.account'))
      return
    }
    if (form.grade_level.trim().length < 1 || form.motivation.trim().length < 20 || form.availability.trim().length < 3) {
      setError(t('opportunities.error.required'))
      return
    }

    setSubmitting(true)
    const responses = questions.reduce((result, question, index) => ({ ...result, [String(index)]: form.responses[index] || '' }), {})
    try {
      const { application } = await apiRequest('/api/opportunities/applications', {
        method: 'POST',
        body: {
        opportunity_id: opportunity.id,
        grade_level: form.grade_level.trim(),
        motivation: form.motivation.trim(),
        relevant_experience: form.relevant_experience.trim() || null,
        skills: form.skills.trim() || null,
        achievements: form.achievements.trim() || null,
        availability: form.availability.trim(),
        responses,
        },
      })
      onSuccess(application)
    } catch (submitError) {
      if (submitError.status === 409) {
        setError(t('opportunities.error.duplicate'))
      } else if (submitError.status === 404) {
        setError(t('opportunities.error.unavailable'))
      } else {
        const validation = mapApiFieldErrors(submitError,
          ['grade_level', 'motivation', 'relevant_experience', 'skills', 'achievements', 'availability'],
          {})
        setFieldErrors(validation.fieldErrors)
        setError(validation.formErrors.length
          ? validation.formErrors.join(' ')
          : (submitError.fieldErrors?.length ? '' : submitError.message || t('opportunities.error.submit')))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return <div className="fixed inset-0 z-20 overflow-y-auto bg-slate-900/40 px-4 py-8" role="dialog" aria-modal="true" aria-labelledby="application-title"><div className="mx-auto max-w-2xl rounded-3xl bg-white p-6 shadow-2xl sm:p-8"><div className="flex items-start justify-between gap-4"><div><p className="text-sm font-semibold uppercase tracking-[0.15em] text-amber-600">{t('opportunities.application')}</p><h2 id="application-title" className="mt-2 text-2xl font-bold">{opportunity.title}</h2></div><button type="button" onClick={onClose} aria-label={t('opportunities.closeApplication')} className="rounded-lg p-2 text-2xl text-slate-500 hover:bg-slate-100">×</button></div><p className="mt-4 text-sm text-slate-600">{t('opportunities.applicationNotice')}</p>{error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}<form onSubmit={submit} className="mt-6 space-y-4"><TextField name="grade_level" label={t('opportunities.grade')} value={form.grade_level} onChange={(value) => updateField('grade_level', value)} error={fieldErrors.grade_level} maxLength={100} required placeholder={t('opportunities.gradeHint')} /><TextArea name="motivation" label={t('opportunities.motivation')} value={form.motivation} onChange={(value) => updateField('motivation', value)} error={fieldErrors.motivation} maxLength={3000} required placeholder={t('opportunities.motivationHint')} /><TextArea name="relevant_experience" label={t('opportunities.experience')} value={form.relevant_experience} onChange={(value) => updateField('relevant_experience', value)} error={fieldErrors.relevant_experience} maxLength={3000} placeholder={t('opportunities.experienceHint')} /><TextArea name="skills" label={t('opportunities.skills')} value={form.skills} onChange={(value) => updateField('skills', value)} error={fieldErrors.skills} maxLength={2000} placeholder={t('opportunities.skillsHint')} /><TextArea name="achievements" label={t('opportunities.achievements')} value={form.achievements} onChange={(value) => updateField('achievements', value)} error={fieldErrors.achievements} maxLength={2000} placeholder={t('opportunities.achievementsHint')} /><TextArea name="availability" label={t('opportunities.availability')} value={form.availability} onChange={(value) => updateField('availability', value)} error={fieldErrors.availability} maxLength={1500} required placeholder={t('opportunities.availabilityHint')} />{questions.map((question, index) => <TextArea key={`${question}-${index}`} label={question} value={form.responses[index] || ''} onChange={(value) => setForm((current) => ({ ...current, responses: { ...current.responses, [index]: value } }))} maxLength={2000} required />)}<div className="flex flex-wrap justify-end gap-3 pt-3"><button type="button" onClick={onClose} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700">{t('opportunities.cancel')}</button><button type="submit" disabled={submitting} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{submitting ? t('opportunities.submitting') : t('opportunities.submit')}</button></div></form></div></div>
}

function TextField({ label, value, onChange, name, error, ...props }) {
  const generatedId = useId()
  const inputId = name || generatedId
  return <div className="block text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label><input id={inputId} name={name} value={value} onChange={(event) => onChange(event.target.value)} {...getFieldErrorProps(inputId, error)} className={`mt-2 w-full rounded-xl border px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4 ${error ? 'border-rose-600' : 'border-slate-300'}`} {...props} /><FieldError id={inputId} error={error} /></div>
}

function TextArea({ label, value, onChange, name, error, ...props }) {
  const generatedId = useId()
  const inputId = name || generatedId
  return <div className="block text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label><textarea id={inputId} name={name} value={value} onChange={(event) => onChange(event.target.value)} rows="4" {...getFieldErrorProps(inputId, error)} className={`mt-2 w-full rounded-xl border px-4 py-3 font-normal outline-none ring-indigo-200 focus:border-indigo-500 focus:ring-4 ${error ? 'border-rose-600' : 'border-slate-300'}`} {...props} /><FieldError id={inputId} error={error} /></div>
}

function StatusBadge({ status }) {
  const { t } = useLanguage()
  return <span className="rounded-full bg-indigo-50 px-3 py-1 text-sm font-semibold text-indigo-800">{t(`status.${status}`) || t('status.new')}</span>
}

export { OpportunitiesPage }
