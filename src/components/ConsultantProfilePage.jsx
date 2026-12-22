import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { apiRequest } from '../lib/api'
import { Button, Card, EmptyState, Feedback, LoadingState } from './UiPrimitives'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

function ConsultantProfilePage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [access, setAccess] = useState('loading')
  const [profile, setProfile] = useState(null)
  const [hoursStatus, setHoursStatus] = useState('idle')
  const [hours, setHours] = useState([])
  const [schedulePeriods, setSchedulePeriods] = useState([])
  const [excludedHours, setExcludedHours] = useState([])
  const [scheduleDraft, setScheduleDraft] = useState({ iso_weekday: '1', starts_local: '09:00', ends_local: '17:00', time_zone: 'Africa/Addis_Ababa' })
  const [scheduleScope, setScheduleScope] = useState('recurring')
  const [weekStart, setWeekStart] = useState(getCurrentWeekMonday())
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [scheduleError, setScheduleError] = useState('')
  const [scheduleFieldErrors, setScheduleFieldErrors] = useState({})
  const [scheduleMessage, setScheduleMessage] = useState('')
  const [hoursRefresh, setHoursRefresh] = useState(0)
  const existingWeekException = scheduleScope === 'weekly_exception'
    ? schedulePeriods.find((period) => period.week_start === weekStart)
    : null
  const editableHours = existingWeekException
    ? existingWeekException.schedule.map((hour, index) => ({ ...hour, id: `exception-${weekStart}-${index}` }))
    : hours

  useEffect(() => {
    setExcludedHours([])
  }, [scheduleScope, weekStart])

  useEffect(() => {
    let active = true
    if (!user?.id) {
      setAccess('denied')
      return () => { active = false }
    }
    setAccess('loading')
    const { role, error: roleError } = getAuthenticatedUserRole(user)
    if (roleError || role !== 'consultant') {
      setAccess('denied')
      return () => { active = false }
    }
    apiRequest('/api/consultations/consultant/schedule').then(({ schedule }) => {
      if (!active) return
      setProfile(schedule)
      setAccess(schedule?.active ? 'allowed' : 'denied')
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
        const { schedule } = await apiRequest('/api/consultations/consultant/schedule')
        if (active) {
          setProfile(schedule)
          setHours(schedule.working_hours || [])
          setSchedulePeriods(schedule.schedule_periods || [])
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
    setScheduleFieldErrors({})
    setScheduleMessage('')
    const proposed = [...editableHours.filter((hour) => !excludedHours.includes(hour.id)).map(({ iso_weekday, starts_local, ends_local, time_zone }) => ({ iso_weekday, starts_local: String(starts_local).slice(0, 5), ends_local: String(ends_local).slice(0, 5), time_zone })), { ...scheduleDraft, iso_weekday: Number(scheduleDraft.iso_weekday) }]
    try {
      if (scheduleScope === 'weekly_exception' && !isMonday(weekStart)) {
        setScheduleError('')
        setScheduleFieldErrors({ weekStart: 'Choose a Monday for the weekly exception.' })
        return
      }
      await apiRequest('/api/consultations/consultant/schedule-change-requests', {
        method: 'POST',
        body: scheduleScope === 'weekly_exception'
          ? { scope: scheduleScope, week_start: weekStart, schedule: proposed }
          : { scope: scheduleScope, schedule: proposed },
      })
      setScheduleMessage('hours.success')
    } catch (submitError) {
      const validation = mapApiFieldErrors(submitError,
        ['scope', 'weekStart', 'iso_weekday', 'starts_local', 'ends_local', 'time_zone'],
        {
          week_start: 'weekStart',
          'schedule.*.iso_weekday': 'iso_weekday',
          'schedule.*.starts_local': 'starts_local',
          'schedule.*.ends_local': 'ends_local',
          'schedule.*.time_zone': 'time_zone',
        })
      setScheduleFieldErrors(validation.fieldErrors)
      setScheduleError(validation.formErrors.length
        ? validation.formErrors.join(' ')
        : (submitError.fieldErrors?.length ? '' : submitError.message || 'schedule.error'))
    } finally {
      setScheduleBusy(false)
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
    <Card>
      <h2 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.accountInfo')}</h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <ProfileDetail label={t('consultant.portal.profileName')} value={profile?.full_name || user?.display_name} />
        <ProfileDetail label={t('consultant.portal.profileEmail')} value={user?.email} />
      </dl>
    </Card>
    <Card>
      <h2 className="font-serif text-2xl font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.title')}</h2>
      <p className="mt-2 text-sm leading-6 text-[var(--color-muted)]">{t('consultant.workflow.hours.description')}</p>
      {scheduleError && <Feedback role="alert" variant="error" className="mt-4">{scheduleError.startsWith('schedule.') ? t(`consultant.workflow.${scheduleError}`) : scheduleError}</Feedback>}
      {scheduleMessage && <Feedback role="status" variant="success" aria-live="polite" className="mt-4">{t(`consultant.workflow.${scheduleMessage}`)}</Feedback>}
      {hoursStatus === 'loading' || hoursStatus === 'idle' ? <LoadingState className="mt-4">{t('common.loading')}</LoadingState>
        : hoursStatus === 'error' ? <><Feedback role="alert" variant="error" className="mt-4">{t('session.list.error')}</Feedback><Button type="button" variant="secondary" className="mt-3" onClick={() => setHoursRefresh((current) => current + 1)}>{t('session.list.retry')}</Button></>
          : editableHours.length ? <ul className="mt-4 grid gap-2 sm:grid-cols-2">{editableHours.map((hour) => <li key={hour.id} className="flex min-w-0 items-start gap-3 rounded-xl bg-[var(--color-canvas)] p-3 text-sm">
            <input id={`keep-hour-${hour.id}`} aria-label={t('consultant.workflow.hours.keep')} type="checkbox" checked={!excludedHours.includes(hour.id)} onChange={() => setExcludedHours((current) => current.includes(hour.id) ? current.filter((id) => id !== hour.id) : [...current, hour.id])} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-forest)]" />
            <label htmlFor={`keep-hour-${hour.id}`} className={`min-w-0 break-words ${excludedHours.includes(hour.id) ? 'text-[var(--color-muted)] line-through' : 'text-[var(--color-ink)]'}`}>{formatWeekday(hour.iso_weekday, language)} · {String(hour.starts_local).slice(0, 5)}–{String(hour.ends_local).slice(0, 5)} · {hour.time_zone}</label>
          </li>)}</ul> : <EmptyState className="mt-4" title={t('consultant.workflow.hours.empty')} />}
          {schedulePeriods.length > 0 && <div className="mt-5 border-t border-[var(--color-border)] pt-4"><h3 className="font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.exceptions')}</h3><ul className="mt-2 space-y-2 text-sm text-[var(--color-muted)]">{schedulePeriods.map((period) => <li key={period.week_start} className="rounded-xl bg-[var(--color-canvas)] p-3"><strong>{period.week_start}</strong> · {period.schedule.map((block) => `${formatWeekday(block.iso_weekday, language)} ${block.starts_local.slice(0, 5)}–${block.ends_local.slice(0, 5)} ${block.time_zone}`).join('; ')}</li>)}</ul></div>}
          <ScheduleRequest hours={editableHours} draft={scheduleDraft} setDraft={setScheduleDraft} scope={scheduleScope} setScope={setScheduleScope} weekStart={weekStart} setWeekStart={setWeekStart} fieldErrors={scheduleFieldErrors} setFieldErrors={setScheduleFieldErrors} setScheduleError={setScheduleError} busy={scheduleBusy} t={t} language={language} onSubmit={submitScheduleChange} />
    </Card>
    <Card>
      <h2 className="font-serif text-xl font-semibold text-[var(--color-ink)]">{t('consultant.portal.passwordTitle')}</h2>
          <Feedback className="mt-4">{t('consultant.profile.passwordUnavailable')}</Feedback>
    </Card>
  </main>
}

function ScheduleRequest({ hours, draft, setDraft, scope, setScope, weekStart, setWeekStart, fieldErrors, setFieldErrors, setScheduleError, busy, t, language, onSubmit }) {
  const overlapsHour = hours.some((hour) => Number(hour.iso_weekday) === Number(draft.iso_weekday)
    && String(hour.time_zone) === draft.time_zone
    && draft.starts_local < String(hour.ends_local).slice(0, 5)
    && draft.ends_local > String(hour.starts_local).slice(0, 5))
  return <form onSubmit={onSubmit} className="mt-5 border-t border-[var(--color-border)] pt-5">
    <h3 className="font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.submitTitle')}</h3>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.scope')}
        <select value={scope} onChange={(event) => { setScope(event.target.value); setFieldErrors((current) => clearFieldValidation(current, 'scope')); setScheduleError('') }} {...getFieldErrorProps('schedule-scope', fieldErrors.scope)} className={`mt-1 block min-h-11 w-full rounded-xl border bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${fieldErrors.scope ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`}>
          <option value="recurring">{t('consultant.workflow.hours.recurring')}</option>
          <option value="weekly_exception">{t('consultant.workflow.hours.weeklyException')}</option>
        </select>
        <FieldError id="schedule-scope" error={fieldErrors.scope} />
      </label>
      {scope === 'weekly_exception' && <ScheduleField id="schedule-week-start" label={t('consultant.workflow.hours.weekStart')} type="date" required value={weekStart} error={fieldErrors.weekStart} onChange={(value) => { setWeekStart(value); setFieldErrors((current) => clearFieldValidation(current, 'weekStart')); setScheduleError('') }} />}
    </div>
    <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label className="block text-sm font-semibold text-[var(--color-ink)]">{t('consultant.workflow.hours.day')}<select value={draft.iso_weekday} onChange={(event) => { setDraft((current) => ({ ...current, iso_weekday: event.target.value })); setFieldErrors((current) => clearFieldValidation(current, 'iso_weekday')); setScheduleError('') }} {...getFieldErrorProps('schedule-day', fieldErrors.iso_weekday)} className={`mt-1 block min-h-11 w-full rounded-xl border bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${fieldErrors.iso_weekday ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`}>{DAY_KEYS.map((day, index) => <option key={day} value={index + 1}>{formatWeekday(index + 1, language)}</option>)}</select><FieldError id="schedule-day" error={fieldErrors.iso_weekday} /></label>
      <ScheduleField id="schedule-start" label={t('consultant.workflow.hours.start')} type="time" required value={draft.starts_local} error={fieldErrors.starts_local} onChange={(value) => { setDraft((current) => ({ ...current, starts_local: value })); setFieldErrors((current) => clearFieldValidation(current, 'starts_local')); setScheduleError('') }} />
      <ScheduleField id="schedule-end" label={t('consultant.workflow.hours.end')} type="time" required value={draft.ends_local} error={fieldErrors.ends_local} onChange={(value) => { setDraft((current) => ({ ...current, ends_local: value })); setFieldErrors((current) => clearFieldValidation(current, 'ends_local')); setScheduleError('') }} />
      <ScheduleField id="schedule-zone" label={t('consultant.workflow.hours.zone')} required value={draft.time_zone} error={fieldErrors.time_zone} onChange={(value) => { setDraft((current) => ({ ...current, time_zone: value })); setFieldErrors((current) => clearFieldValidation(current, 'time_zone')); setScheduleError('') }} />
    </div>
    <Button type="submit" disabled={busy || overlapsHour} className="mt-4">{busy ? t('consultant.workflow.hours.submitting') : t('consultant.workflow.hours.submit')}</Button>
  </form>
}

function ScheduleField({ label, onChange, error, id, ...props }) {
  const inputId = id || label
  return <label htmlFor={inputId} className="block min-w-0 text-sm font-semibold text-[var(--color-ink)]">{label}<input id={inputId} onChange={(event) => onChange(event.target.value)} {...getFieldErrorProps(inputId, error)} className={`mt-1 block min-h-11 w-full min-w-0 rounded-xl border bg-white px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:bg-[var(--color-canvas)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props} /><FieldError id={inputId} error={error} /></label>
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

function getCurrentWeekMonday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Addis_Ababa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  const date = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)))
  const daysSinceMonday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - daysSinceMonday)
  return date.toISOString().slice(0, 10)
}

function isMonday(value) {
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1
}

export { ConsultantProfilePage }
