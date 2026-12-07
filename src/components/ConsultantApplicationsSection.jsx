import { useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { getConsultationSubjectLabel } from '../lib/consultationSubjects'

const invitationStatusLabels = {
  preparing: 'admin.consultant.invitePreparing',
  sent: 'admin.consultant.inviteSent',
  accepted: 'admin.consultant.inviteAccepted',
  expired: 'admin.consultant.inviteExpired',
  failed: 'admin.consultant.inviteFailed',
}

function ConsultantApplicationsSection({ applications, invitationStatuses, loadError, invitationLoadError, loading, onReview, onInvite, onMarkInvitationSent, onFailInvitation }) {
  const { t, language } = useLanguage()
  if (loadError) return <section className="rounded-3xl border border-amber-200 bg-amber-50 p-6 text-amber-950" role="alert"><h2 className="text-xl font-semibold">{t('admin.consultant.title')}</h2><p className="mt-3 text-sm leading-6">{t('admin.consultant.loadError')}</p></section>
  if (loading) return <p role="status" aria-live="polite" className="rounded-2xl border border-[var(--color-border)] bg-white p-5 text-sm text-slate-600">{t('admin.consultant.loading')}</p>
  if (applications.length === 0) return <section className="rounded-3xl border border-[var(--color-border)] bg-white p-6 shadow-sm"><h2 className="text-2xl font-semibold">{t('admin.consultant.title')}</h2><p className="mt-4 rounded-2xl bg-[var(--color-canvas)] p-5 text-sm text-slate-600">{t('admin.consultant.empty')}</p></section>

  return <section className="space-y-4" aria-labelledby="consultant-applications-heading"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 id="consultant-applications-heading" className="text-2xl font-semibold">{t('admin.consultant.title')}</h2><p className="mt-1 text-sm text-slate-600">{t('admin.consultant.description')}</p></div><span className="rounded-full bg-[var(--color-forest-soft)] px-3 py-1 text-sm font-semibold text-[var(--color-forest)]">{t('admin.view.count', { count: applications.length })}</span></div>
    {invitationLoadError && <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">{t('admin.consultant.inviteStatusError')}</p>}
    {applications.map((application) => <ConsultantApplicationItem key={application.id} application={application} invitation={invitationStatuses.find((item) => item.application_id === application.id)} invitationLoadError={invitationLoadError} onReview={onReview} onInvite={onInvite} onMarkInvitationSent={onMarkInvitationSent} onFailInvitation={onFailInvitation} language={language} t={t} />)}
  </section>
}

function ConsultantApplicationItem({ application, invitation, invitationLoadError, onReview, onInvite, onMarkInvitationSent, onFailInvitation, language, t }) {
  const [notes, setNotes] = useState(application.admin_notes ?? '')
  const [publicReason, setPublicReason] = useState(application.public_rejection_reason ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [inviting, setInviting] = useState(false)
  const [preparedInvitation, setPreparedInvitation] = useState(null)
  const pending = application.status === 'pending'
  const statusLabel = t(`admin.consultant.${application.status}`)
  const invitationStatus = invitation?.invitation_status
  const specializations = (application.specializations || []).map((subject) => getConsultationSubjectLabel(subject, t)).join(', ')
  const preferredSchedule = (application.preferred_schedule || []).map((item) => {
    const weekday = t(`consultant.weekday.${item.iso_weekday}`)
    return `${weekday} ${item.starts_local.slice(0, 5)}–${item.ends_local.slice(0, 5)} ${item.time_zone}`
  }).join('; ')

  const sendInvitation = async () => {
    if (!window.confirm(t('consultant.invite.confirm'))) return
    setInviting(true); setError(''); setSuccess('')
    try {
      const result = await onInvite(application.id)
      if (result?.ok) {
        setPreparedInvitation({ id: result.invitationId, url: result.inviteUrl })
        setSuccess(t('consultant.invite.prepared'))
      } else {
        setError(result?.message || t('admin.consultant.inviteError'))
      }
    } catch (inviteError) {
      setError(inviteError.message || t('admin.consultant.inviteError'))
    } finally {
      setInviting(false)
    }
  }

  const updateInvitationDelivery = async (id, failed) => {
    setBusy(true); setError(''); setSuccess('')
    try {
      if (failed) await onFailInvitation(id)
      else await onMarkInvitationSent(id)
      setPreparedInvitation(null)
      setSuccess(t(failed ? 'consultant.invite.deliveryFailed' : 'consultant.invite.markedSent'))
    } catch (deliveryError) {
      setError(deliveryError.message || t('admin.consultant.inviteError'))
    } finally {
      setBusy(false)
    }
  }

  const review = async (decision) => {
    const confirmKey = decision === 'approved' ? 'admin.consultant.approveConfirm' : 'admin.consultant.rejectConfirm'
    if (!window.confirm(t(confirmKey))) return
    setBusy(true); setError(''); setSuccess('')
    const ok = await onReview({
      id: application.id,
      decision,
      publicReason: decision === 'rejected' ? publicReason.trim() : null,
      adminNotes: notes.trim() || null,
    })
    setBusy(false)
    if (ok) setSuccess(t('admin.consultant.reviewSuccess'))
    else setError(t('admin.consultant.reviewError'))
  }

  return <article className="rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-7">
    <header className="flex flex-col gap-3 border-b border-[var(--color-border)] pb-4 sm:flex-row sm:items-start sm:justify-between"><div><h3 className="text-xl font-semibold">{application.full_name}</h3><p className="mt-1 text-sm text-slate-600">{t('admin.consultant.submitted', { date: new Date(application.submitted_at).toLocaleString(language) })}</p>{application.reviewed_at && <p className="mt-1 text-sm text-slate-600">{t('admin.consultant.reviewed', { date: new Date(application.reviewed_at).toLocaleString(language) })}</p>}</div><span className={`w-fit rounded-full px-3 py-1 text-sm font-semibold ${application.status === 'approved' ? 'bg-emerald-50 text-emerald-900' : application.status === 'rejected' ? 'bg-rose-50 text-rose-900' : 'bg-amber-50 text-amber-950'}`}>{t('admin.consultant.status', { status: statusLabel })}</span></header>
    <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2"><Detail label={t('admin.consultant.name')} value={application.full_name} /><Detail label={t('admin.consultant.email')} value={application.email} /><Detail label={t('admin.consultant.phone')} value={application.phone_number} /><Detail label={t('admin.consultant.age')} value={application.age ?? t('admin.notProvided')} /><Detail label={t('admin.consultant.grade')} value={application.grade} /><Detail label={t('admin.consultant.subjects')} value={specializations || t('admin.notProvided')} /><Detail label={t('admin.consultant.preferredSchedule')} value={preferredSchedule || t('admin.notProvided')} /></dl>
    <div className="mt-5 rounded-2xl bg-[var(--color-canvas)] p-4"><h4 className="font-semibold">{t('admin.consultant.essay')}</h4><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{application.personal_essay}</p></div>
    <div className="mt-5 grid gap-4 lg:grid-cols-2"><NotePanel title={t('admin.consultant.internalNotes')} help={t('admin.consultant.internalNotesHelp')} maxLength={4000} value={notes} onChange={setNotes} disabled={!pending || busy} /><NotePanel title={t('admin.consultant.publicReason')} help={t('admin.consultant.publicReasonHelp')} maxLength={2000} value={publicReason} onChange={setPublicReason} disabled={!pending || busy} /></div>
    {!pending && <div className="mt-4 space-y-2 text-sm"><p><strong>{t('admin.consultant.reviewer')}:</strong> {application.reviewed_by || t('admin.notProvided')}</p>{application.public_rejection_reason && <p><strong>{t('admin.consultant.publicReason')}:</strong> {application.public_rejection_reason}</p>}{application.admin_notes && <p><strong>{t('admin.consultant.internalNotes')}:</strong> {application.admin_notes}</p>}</div>}
    {pending && <div className="mt-5 flex flex-wrap gap-3"><button type="button" disabled={busy} onClick={() => review('approved')} className="rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white disabled:opacity-60">{busy ? t('common.loading') : t('admin.consultant.approve')}</button><button type="button" disabled={busy} onClick={() => review('rejected')} className="rounded-full border border-rose-300 bg-white px-5 py-3 font-semibold text-rose-800 disabled:opacity-60">{t('admin.consultant.reject')}</button></div>}
    {application.status === 'approved' && <div className="mt-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4"><h4 className="font-semibold">{t('admin.consultant.invitationHeading')}</h4>{invitationLoadError ? <p className="mt-2 text-sm text-amber-900">{t('admin.consultant.inviteStatusError')}</p> : invitationStatus ? <div className="mt-2 space-y-1 text-sm text-slate-700"><p>{t(invitationStatusLabels[invitationStatus] || 'admin.consultant.inviteFailed')}</p>{invitationStatus === 'sent' && invitation.expires_at && <p>{t('admin.consultant.inviteExpires', { date: new Date(invitation.expires_at).toLocaleString(language) })}</p>}{['expired', 'failed'].includes(invitationStatus) && <p className="text-slate-600">{t('admin.consultant.inviteRetryHelp')}</p>}</div> : <p className="mt-2 text-sm text-slate-600">{t('admin.consultant.inviteNotSent')}</p>}{preparedInvitation && <div className="mt-3 space-y-3"><p className="text-sm text-slate-700">{t('consultant.invite.manualDelivery')}</p><label className="block text-xs font-semibold text-slate-600">{t('consultant.invite.linkLabel')}<input type="text" readOnly value={preparedInvitation.url} onFocus={(event) => event.currentTarget.select()} className="mt-1 w-full rounded-lg border border-[var(--color-border-strong)] bg-white px-3 py-2 font-normal text-slate-700" /></label><div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => updateInvitationDelivery(preparedInvitation.id, false)} className="rounded-full bg-[var(--color-forest)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{t('consultant.invite.markSent')}</button><button type="button" disabled={busy} onClick={() => updateInvitationDelivery(preparedInvitation.id, true)} className="rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-60">{t('consultant.invite.markFailed')}</button></div></div>}{!invitationLoadError && (!invitationStatus || ['expired', 'failed'].includes(invitationStatus)) && <button type="button" disabled={busy || inviting} onClick={sendInvitation} className="mt-3 rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">{inviting ? t('consultant.invite.preparing') : t('consultant.invite.prepare')}</button>}{invitationStatus === 'preparing' && !preparedInvitation && <><p role="status" className="mt-3 text-sm text-slate-600">{t('admin.consultant.invitePreparing')}</p><button type="button" disabled={busy} onClick={() => updateInvitationDelivery(invitation.id, true)} className="mt-3 rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-60">{t('consultant.invite.markFailed')}</button></>}</div>}
    {success && <p role="status" className="mt-4 text-sm text-emerald-800">{success}</p>}{error && <p role="alert" className="mt-4 text-sm text-rose-800">{error}</p>}
  </article>
}

function Detail({ label, value }) { return <div className="min-w-0"><dt className="font-semibold text-slate-600">{label}</dt><dd className="mt-1 break-words text-slate-800">{value}</dd></div> }
function NotePanel({ title, help, value, onChange, maxLength, disabled }) { return <label className="block text-sm font-semibold text-slate-700">{title}<span className="mt-1 block font-normal text-slate-500">{help}</span><textarea value={value} onChange={(event) => onChange(event.target.value)} maxLength={maxLength} disabled={disabled} className="mt-2 min-h-24 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal disabled:bg-slate-50 disabled:text-slate-500" /></label> }

export { ConsultantApplicationsSection }
