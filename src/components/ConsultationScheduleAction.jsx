import { useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'
import { isValidSessionTimeZone, localDateTimeToIso } from '../lib/sessionTime'

function defaultTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function ConsultationScheduleAction({ request, consultants, consultantsUnavailable = false, onSuccess }) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [successfulSubmissionKey, setSuccessfulSubmissionKey] = useState('')
  const [form, setForm] = useState({ consultantId: '', startsAt: '', endsAt: '', timeZone: defaultTimeZone(), meetingUrl: '', location: '' })

  const update = (key) => (event) => {
    setSuccess(false)
    setError('')
    setForm((current) => ({ ...current, [key]: event.target.value }))
  }

  const submissionKey = JSON.stringify({
    consultantId: form.consultantId,
    startsAt: form.startsAt,
    endsAt: form.endsAt,
    timeZone: form.timeZone.trim(),
    meetingUrl: form.meetingUrl.trim(),
    location: form.location.trim(),
  })

  const scheduleAnother = () => {
    setForm((current) => ({ ...current, consultantId: '', startsAt: '', endsAt: '', meetingUrl: '', location: '' }))
    setSuccessfulSubmissionKey('')
    setSuccess(false)
    setError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setSuccess(false)
    if (successfulSubmissionKey && successfulSubmissionKey === submissionKey) {
      setError(t('session.schedule.duplicate'))
      return
    }
    if (!form.consultantId || !form.startsAt || !form.endsAt || !form.timeZone.trim()) {
      setError(t('session.schedule.validationRequired'))
      return
    }
    if (form.meetingUrl.trim() && !/^https:\/\//i.test(form.meetingUrl.trim())) {
      setError(t('session.schedule.validationUrl'))
      return
    }

    let startsAt
    let endsAt
    const timeZone = form.timeZone.trim()
    if (!isValidSessionTimeZone(timeZone)) {
      setError(t('session.schedule.validationTimeZone'))
      return
    }
    try {
      startsAt = localDateTimeToIso(form.startsAt, timeZone)
      endsAt = localDateTimeToIso(form.endsAt, timeZone)
    } catch {
      setError(t('session.schedule.validationTime'))
      return
    }
    if (new Date(endsAt) <= new Date(startsAt)) {
      setError(t('session.schedule.validationRange'))
      return
    }
    if (Date.parse(startsAt) <= Date.now()) {
      setError(t('session.schedule.validationFuture'))
      return
    }
    if ((Date.parse(endsAt) - Date.parse(startsAt)) % 60_000 !== 0) {
      setError(t('session.schedule.validationWholeMinute'))
      return
    }
    if (!supabase) {
      setError(t('session.schedule.migrationsMissing'))
      return
    }

    setSaving(true)
    try {
      const { error: rpcError } = await supabase.rpc('admin_schedule_consultation_session', {
        p_consultation_request_id: request.id,
        p_assigned_consultant_id: form.consultantId,
        p_starts_at: startsAt,
        p_ends_at: endsAt,
        p_time_zone: timeZone,
        p_meeting_url: form.meetingUrl.trim() || null,
        p_location: form.location.trim() || null,
      })
      if (rpcError) {
        const message = String(rpcError.message || '').toLowerCase()
        setError(rpcError.code === 'PGRST202' || message.includes('could not find the function')
          ? t('session.schedule.migrationsMissing')
          : message.includes('only new or under-review')
            ? t('session.schedule.ineligible')
            : message.includes('does not have the consultant role')
              ? t('session.schedule.consultantIneligible')
            : t('session.schedule.error'))
        return
      }
      setSuccessfulSubmissionKey(submissionKey)
      setSuccess(true)
      await onSuccess?.()
    } catch {
      setError(t('session.schedule.error'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => { setOpen((value) => !value); setError('') }} className="rounded-full bg-[var(--color-forest)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--color-forest-dark)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">
        {open ? t('session.schedule.close') : t('session.schedule.action')}
      </button>
      {open && <form onSubmit={submit} className="mt-4 w-full min-w-[min(100%,20rem)] space-y-4 rounded-2xl border border-[var(--color-border)] bg-white p-4 text-start sm:min-w-[24rem]">
        <div><h4 className="font-semibold text-[var(--color-ink)]">{t('session.schedule.title')}</h4><p className="mt-1 text-xs leading-5 text-slate-600">{t('session.schedule.eligibleHint')}</p></div>
        <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.consultant')}
          <select required value={form.consultantId} onChange={update('consultantId')} className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]">
            <option value="">{t('session.schedule.chooseConsultant')}</option>
            {consultants.map((consultant) => <option key={consultant.id} value={consultant.id}>{consultant.label}</option>)}
          </select>
          {consultants.length === 0 && <span className="mt-1 block text-xs font-normal text-slate-600">{t(consultantsUnavailable ? 'session.schedule.consultantsError' : 'session.schedule.noConsultants')}</span>}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.start')}<input required type="datetime-local" value={form.startsAt} onChange={update('startsAt')} className="mt-1.5 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
          <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.end')}<input required type="datetime-local" value={form.endsAt} onChange={update('endsAt')} className="mt-1.5 w-full min-w-0 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
        </div>
        <p className="-mt-2 text-xs leading-5 text-slate-600">{t('session.schedule.dstFoldNote')}</p>
        <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.timeZone')}<input required value={form.timeZone} onChange={update('timeZone')} maxLength={100} autoCapitalize="none" spellCheck="false" placeholder="Africa/Addis_Ababa" className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
        <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.meetingUrl')}<input type="url" value={form.meetingUrl} onChange={update('meetingUrl')} maxLength={2000} inputMode="url" className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
        <label className="block text-sm font-semibold text-slate-700">{t('session.schedule.location')}<input value={form.location} onChange={update('location')} maxLength={500} className="mt-1.5 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2.5 font-normal focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]" /></label>
        {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
        {success && <><p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{t('session.schedule.success')}</p><button type="button" onClick={scheduleAnother} className="w-full rounded-full border border-[var(--color-forest)] px-4 py-2.5 text-sm font-semibold text-[var(--color-forest)]">{t('session.schedule.scheduleAnother')}</button></>}
        <button type="submit" disabled={saving || consultants.length === 0 || successfulSubmissionKey === submissionKey} className="w-full rounded-full bg-[var(--color-forest)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60">{saving ? t('session.schedule.submitting') : t('session.schedule.submit')}</button>
      </form>}
    </div>
  )
}

export { ConsultationScheduleAction }
