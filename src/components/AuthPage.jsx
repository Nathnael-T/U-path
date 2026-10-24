import { useEffect, useId, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'

const modes = {
  signIn: 'signin',
  signUp: 'signup',
  forgotPassword: 'forgot',
  resetPassword: 'reset',
  verifyEmail: 'verify',
  callback: 'callback',
}

function consumeReturnRoute() {
  try {
    const route = window.sessionStorage.getItem('collegeprep-auth-return-route')
    window.sessionStorage.removeItem('collegeprep-auth-return-route')
    return ['consultation', 'dashboard', 'admin'].includes(route) ? route : ''
  } catch {
    return ''
  }
}

function AuthPage({ initialMode, onNavigate }) {
  const { session, loading: authLoading } = useAuth()
  const { t } = useLanguage()
  const [mode, setMode] = useState(initialMode)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmationVisible, setConfirmationVisible] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setMode(initialMode)
    setMessage('')
    setError('')
    setPasswordVisible(false)
    setConfirmationVisible(false)
  }, [initialMode])

  useEffect(() => {
    if (mode === modes.callback && !authLoading && session) {
      onNavigate(consumeReturnRoute())
    }
  }, [authLoading, mode, onNavigate, session])

  const changeMode = (nextMode) => {
    setMode(nextMode)
    setMessage('')
    setError('')
    setPasswordVisible(false)
    setConfirmationVisible(false)
    onNavigate(`auth/${nextMode}`)
  }

  const validatePassword = () => {
    if (password.length < 6) {
      setError(t('auth.passwordShort'))
      return false
    }
    if (password !== confirmation) {
      setError(t('auth.passwordMismatch'))
      return false
    }
    return true
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setMessage('')

    if (!supabase) {
      setError(t('auth.supabaseMissing'))
      return
    }

    setSubmitting(true)
    let result

    if (mode === modes.signUp) {
      if (!validatePassword()) {
        setSubmitting(false)
        return
      }
      result = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: displayName.trim() || undefined },
          emailRedirectTo: `${window.location.origin}${window.location.pathname}#auth/callback`,
        },
      })
      if (!result.error) {
        setPassword('')
        setConfirmation('')
        setMessage(t('auth.accountCreated'))
        setMode(modes.verifyEmail)
      }
    } else if (mode === modes.signIn) {
      result = await supabase.auth.signInWithPassword({ email, password })
      if (!result.error) {
        setPassword('')
        onNavigate(consumeReturnRoute())
      }
    } else if (mode === modes.forgotPassword) {
      result = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}${window.location.pathname}#auth/reset`,
      })
      if (!result.error) {
        setMessage(t('auth.resetSent'))
      }
    } else if (mode === modes.resetPassword) {
      if (!validatePassword()) {
        setSubmitting(false)
        return
      }
      result = await supabase.auth.updateUser({ password })
      if (!result.error) {
        setPassword('')
        setConfirmation('')
        setMessage(t('auth.passwordUpdated'))
      }
    }

    if (result?.error) {
      setError(result.error.message)
    }
    setSubmitting(false)
  }

  const signInWithGoogle = async () => {
    setError('')
    setMessage('')
    if (!supabase) {
      setError(t('auth.supabaseMissing'))
      return
    }
    setSubmitting(true)
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}${window.location.pathname}#auth/callback`,
      },
    })
    if (oauthError) {
      setError(oauthError.message)
      setSubmitting(false)
    }
  }

  if (mode === modes.callback) {
    if (!supabase) {
      return <AuthCard title={t('auth.signInUnavailable')}><p className="text-slate-600">{t('auth.notConfigured')}</p></AuthCard>
    }
    if (!authLoading && !session) {
      return <AuthCard title={t('auth.notCompleted')}><p className="text-slate-600">{t('auth.expiredLink')}</p></AuthCard>
    }
    return <AuthCard title={t('auth.confirming')}><p className="text-slate-600">{t('auth.pleaseWait')}</p></AuthCard>
  }

  if (mode === modes.verifyEmail) {
    return (
      <AuthCard title={t('auth.checkEmail')}>
        <p className="text-slate-600">{message || t('auth.verifyInstruction')}</p>
        <button type="button" onClick={() => changeMode(modes.signIn)} className="mt-6 font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.returnSignIn')}</button>
      </AuthCard>
    )
  }

  const isSignUp = mode === modes.signUp
  const isForgot = mode === modes.forgotPassword
  const isReset = mode === modes.resetPassword
  const title = isSignUp ? t('auth.createAccount') : isForgot ? t('auth.resetPassword') : isReset ? t('auth.newPasswordTitle') : t('auth.welcome')

  return (
    <AuthCard title={title} onBack={() => onNavigate('')}>
      {message && <p role="status" className="mb-5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="mb-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      <form onSubmit={submit} className="space-y-4">
        {isSignUp && <Field label={t('auth.displayName')} value={displayName} onChange={setDisplayName} autoComplete="name" />}
        {!isReset && <Field label={t('auth.email')} type="email" value={email} onChange={setEmail} autoComplete="email" required />}
        {!isForgot && <PasswordField label={isReset ? t('auth.newPassword') : t('auth.password')} value={password} onChange={setPassword} visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete={isSignUp ? 'new-password' : 'current-password'} required />}
        {(isSignUp || isReset) && <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} visible={confirmationVisible} onToggle={() => setConfirmationVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete="new-password" required />}
        <button type="submit" disabled={submitting} className="w-full rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white transition hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-60">
          {submitting ? t('auth.pleaseWaitButton') : isSignUp ? t('auth.createAccount') : isForgot ? t('auth.sendResetLink') : isReset ? t('auth.updatePassword') : t('nav.signIn')}
        </button>
      </form>

      {!isForgot && !isReset && (
        <>
          <div className="my-6 flex items-center gap-3 text-sm text-slate-400"><span className="h-px flex-1 bg-slate-200" />{t('auth.or')}<span className="h-px flex-1 bg-slate-200" /></div>
          <button type="button" disabled={submitting} onClick={signInWithGoogle} className="w-full rounded-full border border-slate-300 bg-white px-5 py-3 font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">{t('auth.continueGoogle')}</button>
        </>
      )}

      <div className="mt-6 space-y-2 text-center text-sm text-slate-600">
        {mode === modes.signIn && <><button type="button" onClick={() => changeMode(modes.forgotPassword)} className="block w-full font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.forgotPassword')}</button><p>{t('auth.newTo')} <button type="button" onClick={() => changeMode(modes.signUp)} className="font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.createAnAccount')}</button></p></>}
        {isSignUp && <><p>{t('auth.alreadyAccount')} <button type="button" onClick={() => changeMode(modes.signIn)} className="font-semibold text-indigo-700 hover:text-indigo-900">{t('nav.signIn')}</button></p><button type="button" onClick={() => onNavigate('consultant-application')} className="font-semibold text-[var(--color-forest)] underline underline-offset-4">{t('consultant.become')}</button></>}
        {isForgot && <button type="button" onClick={() => changeMode(modes.signIn)} className="font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.returnSignIn')}</button>}
      </div>
    </AuthCard>
  )
}

function Field({ label, type = 'text', value, onChange, ...props }) {
  return (
    <label className="block text-sm font-semibold text-slate-700">
      {label}
      <input type={type} value={value} onChange={(event) => onChange(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal outline-none ring-indigo-200 transition focus:border-indigo-500 focus:ring-4" {...props} />
    </label>
  )
}

function PasswordField({ label, value, onChange, visible, onToggle, showLabel, hideLabel, ...props }) {
  const inputId = useId()
  const toggleLabel = visible ? hideLabel : showLabel
  return (
    <div className="text-sm font-semibold text-slate-700">
      <label htmlFor={inputId}>{label}</label>
      <span className="relative mt-2 block">
        <input id={inputId} type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 pe-28 font-normal outline-none ring-indigo-200 transition focus:border-indigo-500 focus:ring-4" {...props} />
        <button type="button" aria-label={toggleLabel} onClick={onToggle} className="absolute inset-y-1 end-1 rounded-lg px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700">{toggleLabel}</button>
      </span>
    </div>
  )
}

function AuthCard({ title, children, onBack }) {
  const { language } = useLanguage()
  return (
    <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-md">
        <a href="#" onClick={(event) => { event.preventDefault(); onBack?.() }} className="flex flex-col font-serif text-xl font-semibold leading-[0.92] tracking-tight text-[var(--color-forest)]"><span>The '<span className="text-[var(--color-terracotta)]">U</span>'</span><span>Path</span></a>
        <section className="mt-8 rounded-3xl bg-white p-6 shadow-xl shadow-slate-200 sm:p-8">
          <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
          <div className="mt-6">{children}</div>
        </section>
      </div>
    </main>
  )
}

export { AuthPage, modes }
