import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { supabase } from '../lib/supabase'
import { Button, Card, Feedback, LoadingState } from './UiPrimitives'
import { PasswordVisibilityButton } from './PasswordVisibilityButton'

function ConsultantProfilePage() {
  const { user } = useAuth()
  const { t } = useLanguage()
  const [access, setAccess] = useState('loading')
  const [profile, setProfile] = useState(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmationVisible, setConfirmationVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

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

function ProfileStatus({ children }) {
  return <main className="mx-auto max-w-3xl px-5 py-16 sm:px-6 sm:py-20"><Card className="p-7 text-center sm:p-10">{children}</Card></main>
}

function ProfileDetail({ label, value }) {
  return <div><dt className="text-sm font-semibold text-[var(--color-ink)]">{label}</dt><dd className="mt-1 break-words text-sm text-[var(--color-muted)]">{value || ''}</dd></div>
}

export { ConsultantProfilePage }
