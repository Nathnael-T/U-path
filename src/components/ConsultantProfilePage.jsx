import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { supabase } from '../lib/supabase'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'
import { PasswordVisibilityButton } from './PasswordVisibilityButton'

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

function ConsultantProfilePage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [access, setAccess] = useState('loading')
  const [profile, setProfile] = useState(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmationVisible, setConfirmationVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [hoursStatus, setHoursStatus] = useState('idle')
  const [hours, setHours] = useState([])
  const [excludedHours, setExcludedHours] = useState([])
  const [scheduleDraft, setScheduleDraft] = useState({ iso_weekday: '1', starts_local: '09:00', ends_local: '17:00', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [scheduleError, setScheduleError] = useState('')
  const [scheduleMessage, setScheduleMessage] = useState('')
  const [hoursRefresh, setHoursRefresh] = useState(0)

  useEffect(() => {
    let active = true
    if (!user?.id) {
      setAccess('denied')
      return () => { active = false }
    }
    setAccess('loading')
    getAuthenticatedUserRole(user.id).then(async ({ role, error: roleError }) => {
      if (!active) return
      if (roleError || role !== 'consultant') {
        setAccess('denied')
        return
      }
      const { data, error: profileError } = await supabase.from('consultant_profiles')
        .select('user_id,full_name,email').eq('user_id', user.id).eq('active', true).maybeSingle()
      if (active) {
        setProfile(data)
        setAccess(profileError ? 'error' : data ? 'allowed' : 'denied')
      }
    }).catch(() => {
      if (active) setAccess('error')
    })
    return () => { active = false }
  }, [user?.id])

  useEffect(() => {
    if (access !== 'allowed') return undefined
    let active = true
    const loadWorkingHours = async () => {
      setHoursStatus('loading')
      try {
        const { data, error: hoursError } = await supabase.from('consultant_working_hours')
          .select('id,iso_weekday,starts_local,ends_local,time_zone').eq('consultant_id', user.id).order('iso_weekday').order('starts_local')
        if (hoursError) throw hoursError
        if (active) {
          setHours(data || [])
          setExcludedHours([])
          setHoursStatus('ready')
        }
      } catch {
        if (active) setHoursStatus('error')
      }
    }
    loadWorkingHours()
    return () => { active = false }
  }, [access, hoursRefresh, user?.id])

  const submitScheduleChange = async (event) => {
    event.preventDefault()
    if (scheduleBusy) return
    setScheduleBusy(true)
    setScheduleError('')
    setScheduleMessage('')
    const proposed = [...hours.filter((hour) => !excludedHours.includes(hour.id)).map(({ iso_weekday, starts_local, ends_local, time_zone }) => ({ iso_weekday, starts_local: String(starts_local).slice(0, 5), ends_local: String(ends_local).slice(0, 5), time_zone })), { ...scheduleDraft, iso_weekday: Number(scheduleDraft.iso_weekday) }]
    try {
      const { error: submitError } = await supabase.rpc('submit_consultant_schedule_change', { p_proposed_schedule: proposed })
      if (submitError) setScheduleError('schedule.error')
      else setScheduleMessage('hours.success')
    } catch {
      setScheduleError('schedule.error')
    } finally {
      setScheduleBusy(false)
    }
  }

  const updatePassword = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    setMessage('')
    if (password.length < 6) {
      setError('passwordShort')
      return
    }
    if (password !== confirmation) {
      setError('passwordMismatch')
      return
    }
    setBusy(true)
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) setError('updateError')
      else {
        setPassword('')
        setConfirmation('')
        setMessage('passwordUpdated')
      }
    } catch {
      setError('updateError')
    } finally {
      setBusy(false)
    }
  }

  if (access === 'loading') return <main className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-7 sm:px-6 sm:py-10 lg:px-8" aria-busy="true">
    <LoadingState>{t('consultant.portal.accessLoading')}</LoadingState>
    <div aria-hidden="true" className="mt-6 animate-pulse space-y-5"><div className="h-9 w-2/3 rounded-lg bg-slate-200" /><div className="min-h-40 rounded-3xl bg-white" /><div className="min-h-56 rounded-3xl bg-white" /></div>
  </main>
  if (access !== 'allowed') return <ProfileStatus><Feedback role="alert" variant="error">{t(access === 'error' ? 'consultant.portal.accessErrorBody' : 'consultant.portal.accessDeniedBody')}</Feedback></ProfileStatus>

  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-7 sm:px-6 sm:py-10 lg:px-8">
    <header>
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-[var(--color-terracotta)]">{t('consultant.portal.eyebrow')}</p>
      <h1 className="mt-3 font-serif text-3xl font-semibold tracking-tight text-[var(--color-ink)] sm:text-4xl">{t('consultant.portal.profileTitle')}</h1>
      <p className="mt-3 max-w-3xl text-base leading-7 text-[var(--color-muted)]">{t('consultant.portal.profileIntro')}</p>
    </header>
    {error && <Feedback role="alert" variant="error">{t(`consultant.portal.${error}`)}</Feedback>}
    {message && <Feedback role="status" variant="success" aria-live="polite">{t(`consultant.portal.${message}`)}</Feedback>}
    <Card>
      <h2 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.accountInfo')}</h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <ProfileDetail label={t('consultant.portal.profileName')} value={profile.full_name} />
        <ProfileDetail label={t('consultant.portal.profileEmail')} value={user?.email || profile.email} />
      </dl>
    </Card>
    <Card>
      <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.title')}</h2>
      <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('consultant.workflow.hours.description')}</p>
      {scheduleError && <Feedback role="alert" variant="error" className="mt-4">{t(`consultant.workflow.${scheduleError}`)}</Feedback>}
      {scheduleMessage && <Feedback role="status" variant="success" aria-live="polite" className="mt-4">{t(`consultant.workflow.${scheduleMessage}`)}</Feedback>}
      {hoursStatus === 'loading' || hoursStatus === 'idle' ? <LoadingState className="mt-4">{t('common.loading')}</LoadingState>
        : hoursStatus === 'error' ? <><Feedback role="alert" variant="error" className="mt-4">{t('session.list.error')}</Feedback><Button type="button" variant="secondary" className="mt-3" onClick={() => setHoursRefresh((current) => current + 1)}>{t('session.list.retry')}</Button></>
          : hours.length ? <ul className="mt-4 grid gap-2 sm:grid-cols-2">{hours.map((hour) => <li key={hour.id} className="flex min-w-0 items-start gap-3 rounded-xl bg-[var(--color-canvas)] p-3 text-sm">
            <input id={`keep-hour-${hour.id}`} aria-label={t('consultant.workflow.hours.keep')} type="checkbox" checked={!excludedHours.includes(hour.id)} onChange={() => setExcludedHours((current) => current.includes(hour.id) ? current.filter((id) => id !== hour.id) : [...current, hour.id])} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
            <label htmlFor={`keep-hour-${hour.id}`} className={`min-w-0 break-words ${excludedHours.includes(hour.id) ? 'text-[var(--color-muted)] line-through' : 'text-[var(--color-ink)]'}`}>{formatWeekday(hour.iso_weekday, language)} · {String(hour.starts_local).slice(0, 5)}–{String(hour.ends_local).slice(0, 5)} · {hour.time_zone}</label>
          </li>)}</ul> : <EmptyState className="mt-4" title={t('consultant.workflow.hours.empty')} />}
      <ScheduleRequest hours={hours} draft={scheduleDraft} setDraft={setScheduleDraft} busy={scheduleBusy} t={t} language={language} onSubmit={submitScheduleChange} />
    </Card>
    <Card>
      <h2 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.passwordTitle')}</h2>
      <form onSubmit={updatePassword} className="mt-4 space-y-4">
        <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.portal.newPassword')}
          <span className="relative mt-1 block"><input type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} className="block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white py-2 ps-3 pe-12 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /><PasswordVisibilityButton visible={passwordVisible} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} onClick={() => setPasswordVisible((visible) => !visible)} /></span>
        </label>
        <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.portal.confirmPassword')}
          <span className="relative mt-1 block"><input type={confirmationVisible ? 'text' : 'password'} autoComplete="new-password" minLength={6} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white py-2 ps-3 pe-12 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /><PasswordVisibilityButton visible={confirmationVisible} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} onClick={() => setConfirmationVisible((visible) => !visible)} /></span>
        </label>
        <Button type="submit" disabled={busy}>{busy ? t('consultant.portal.profileSaving') : t('consultant.portal.passwordSave')}</Button>
      </form>
    </Card>
  </main>
}

function ScheduleRequest({ hours, draft, setDraft, busy, t, language, onSubmit }) {
  const overlapsHour = hours.some((hour) => Number(hour.iso_weekday) === Number(draft.iso_weekday)
    && String(hour.time_zone) === draft.time_zone
    && draft.starts_local < String(hour.ends_local).slice(0, 5)
    && draft.ends_local > String(hour.starts_local).slice(0, 5))
  return <form onSubmit={onSubmit} className="mt-5 border-t border-[var(--color-border)] pt-5">
    <h3 className="font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.submitTitle')}</h3>
    <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.day')}<select value={draft.iso_weekday} onChange={(event) => setDraft((current) => ({ ...current, iso_weekday: event.target.value }))} className="mt-1 block min-h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{DAY_KEYS.map((day, index) => <option key={day} value={index + 1}>{formatWeekday(index + 1, language)}</option>)}</select></label>
      <ScheduleField label={t('consultant.workflow.hours.start')} type="time" required value={draft.starts_local} onChange={(value) => setDraft((current) => ({ ...current, starts_local: value }))} />
      <ScheduleField label={t('consultant.workflow.hours.end')} type="time" required value={draft.ends_local} onChange={(value) => setDraft((current) => ({ ...current, ends_local: value }))} />
      <ScheduleField label={t('consultant.workflow.hours.zone')} required value={draft.time_zone} onChange={(value) => setDraft((current) => ({ ...current, time_zone: value }))} />
    </div>
    <Button type="submit" disabled={busy || overlapsHour} className="mt-4">{busy ? t('consultant.workflow.hours.submitting') : t('consultant.workflow.hours.submit')}</Button>
  </form>
}

function ScheduleField({ label, onChange, ...props }) {
  return <label className="block min-w-0 text-sm font-semibold text-[var(--color-ink)]">{label}<input onChange={(event) => onChange(event.target.value)} className="mt-1 block min-h-11 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)]" {...props} /></label>
}

function formatWeekday(isoWeekday, language) {
  const date = new Date(Date.UTC(2024, 0, isoWeekday))
  return new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' }).format(date)
}

function ProfileStatus({ children }) {
  return <main className="mx-auto max-w-3xl px-5 py-16 sm:px-6 sm:py-20"><Card className="p-7 text-center sm:p-10">{children}</Card></main>
}

function ProfileDetail({ label, value }) {
  return <div><dt className="text-sm font-semibold text-[var(--color-ink)]">{label}</dt><dd className="mt-1 break-words text-sm text-[var(--color-muted)]">{value || ''}</dd></div>
}

export { ConsultantProfilePage }
