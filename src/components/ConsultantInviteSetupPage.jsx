import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'
import { PasswordVisibilityButton } from './PasswordVisibilityButton'

function ConsultantInviteSetupPage({ onNavigate }) {
  const { session, loading } = useAuth()
  const { language, t } = useLanguage()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmationVisible, setConfirmationVisible] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  const activate = async (event) => {
    event.preventDefault()
    setError('')
    if (password.length < 6) { setError(t('consultant.setupShort')); return }
    if (password !== confirmation) { setError(t('consultant.setupMismatch')); return }
    if (!supabase || !session?.user) { setError(t('consultant.setupExpired')); return }

    setSubmitting(true)
    let stage = 'password-update'
    try {
      const { error: passwordError } = await supabase.auth.updateUser({ password })
      if (passwordError) {
        console.warn('[consultant-invite] password-update-failed')
        setError(t('consultant.setupPasswordUpdateError'))
        return
      }
      stage = 'activation-rpc'
      const { data, error: activationError } = await supabase.rpc('complete_consultant_invitation')
      if (activationError) {
        console.warn('[consultant-invite] activation-rpc-error')
        setError(t('consultant.setupActivationRpcError'))
        return
      }
      if (data === false) {
        console.warn('[consultant-invite] activation-rpc-false')
        setError(t('consultant.setupActivationExpired'))
        return
      }
      if (data !== true) {
        console.warn('[consultant-invite] activation-rpc-unexpected-value')
        setError(t('consultant.setupActivationUnexpected'))
        return
      }
      setPassword('')
      setConfirmation('')
      setSuccess(true)
    } catch {
      console.warn(`[consultant-invite] unexpected-exception-during-${stage}`)
      setError(t('consultant.setupUnexpectedException'))
    } finally {
      setSubmitting(false)
    }
  }

  const inviteSessionReady = !loading && Boolean(session?.user)
  return <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="min-h-screen bg-[var(--color-canvas)] px-6 py-12 text-[var(--color-ink)] sm:py-16">
    <div className="mx-auto max-w-xl">
      <button type="button" onClick={() => onNavigate('')} className="font-serif text-xl font-semibold text-[var(--color-forest)]">The '<span className="text-[var(--color-terracotta)]">U</span>' Path</button>
      <section className="mt-8 rounded-3xl border border-[var(--color-border)] bg-white p-6 shadow-sm sm:p-9">
        <h1 className="font-serif text-3xl font-semibold">{success ? t('consultant.setupSuccessTitle') : t('consultant.setupTitle')}</h1>
        {success ? <div role="status" aria-live="polite"><p className="mt-4 leading-7 text-slate-600">{t('consultant.setupSuccess')}</p><button type="button" onClick={() => onNavigate('consultant')} className="mt-6 rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white">{t('consultant.portal.dashboardNav')}</button></div>
          : loading ? <p role="status" className="mt-4 text-slate-600">{t('common.loading')}</p>
            : !inviteSessionReady ? <div><p role="alert" className="mt-4 leading-7 text-slate-600">{t('consultant.setupExpired')}</p><button type="button" onClick={() => onNavigate('auth/signin')} className="mt-6 font-semibold text-[var(--color-forest)] underline underline-offset-4">{t('nav.signIn')}</button></div>
              : <><p className="mt-4 leading-7 text-slate-600">{t('consultant.setupIntro')}</p><p className="mt-3 text-sm text-slate-500">{session.user.email}</p><form onSubmit={activate} className="mt-6 space-y-4">
                <label className="block text-sm font-semibold text-slate-700">{t('consultant.setupPassword')}<span className="relative mt-2 block"><input type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} className="w-full rounded-xl border border-[var(--color-border-strong)] bg-white py-3 ps-4 pe-14 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /><PasswordVisibilityButton visible={passwordVisible} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} onClick={() => setPasswordVisible((visible) => !visible)} /></span></label>
                <label className="block text-sm font-semibold text-slate-700">{t('consultant.setupConfirm')}<span className="relative mt-2 block"><input type={confirmationVisible ? 'text' : 'password'} autoComplete="new-password" minLength={6} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="w-full rounded-xl border border-[var(--color-border-strong)] bg-white py-3 ps-4 pe-14 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]" /><PasswordVisibilityButton visible={confirmationVisible} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} onClick={() => setConfirmationVisible((visible) => !visible)} /></span></label>
                {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
                <button type="submit" disabled={submitting} className="w-full rounded-full bg-[var(--color-forest)] px-5 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60">{submitting ? t('consultant.setupWorking') : t('consultant.setupSubmit')}</button>
              </form></>}
      </section>
    </div>
  </main>
}

export { ConsultantInviteSetupPage }
