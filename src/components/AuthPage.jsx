import { useEffect, useId, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, Feedback } from './UiPrimitives'
import { PasswordVisibilityButton } from './PasswordVisibilityButton'
import { getAuthenticatedLandingRoute } from '../lib/authRoutes'
import { getAuthenticatedUserRole } from '../lib/roles'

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
    return ['consultation', 'dashboard', 'admin', 'consultant', 'consultant/sessions', 'consultant/profile'].includes(route) ? route : ''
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
  const [callbackRoutingUserId, setCallbackRoutingUserId] = useState('')

  useEffect(() => {
    setMode(initialMode)
    setMessage('')
    setError('')
    setPasswordVisible(false)
    setConfirmationVisible(false)
  }, [initialMode])

  const routeAfterAuthentication = async (userId) => {
    const intendedRoute = consumeReturnRoute()
    const { role, error: roleError } = await getAuthenticatedUserRole(userId)
    if (roleError) throw roleError
    const { data: isAdmin, error: adminError } = await supabase.rpc('is_admin')
    if (adminError) throw adminError
    return getAuthenticatedLandingRoute({ role, isAdmin, intendedRoute })
  }

  useEffect(() => {
    if (mode !== modes.callback || authLoading || !session?.user?.id || callbackRoutingUserId === session.user.id) return
    setCallbackRoutingUserId(session.user.id)
    routeAfterAuthentication(session.user.id).then(onNavigate).catch(() => {
      setError(t('auth.roleLookupError'))
    })
  }, [authLoading, callbackRoutingUserId, mode, onNavigate, session?.user?.id, t])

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
        try {
          onNavigate(await routeAfterAuthentication(result.data.user.id))
        } catch {
          setError(t('auth.roleLookupError'))
        }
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

  if (mode === modes.callback) {
    if (!supabase) {
      return <AuthCard title={t('auth.signInUnavailable')}><p className="text-slate-600">{t('auth.notConfigured')}</p></AuthCard>
    }
    if (error) {
      return <AuthCard title={t('auth.signInUnavailable')}><p role="alert" className="text-rose-800">{error}</p></AuthCard>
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
      {message && <Feedback role="status" className="mb-5 border-0 bg-emerald-50 text-emerald-800">{message}</Feedback>}
      {error && <Feedback role="alert" variant="error" className="mb-5 border-0">{error}</Feedback>}
      <form onSubmit={submit} className="space-y-4">
        {isSignUp && <Field label={t('auth.displayName')} value={displayName} onChange={setDisplayName} autoComplete="name" />}
        {!isReset && <Field label={t('auth.email')} type="email" value={email} onChange={setEmail} autoComplete="email" required />}
        {!isForgot && <PasswordField label={isReset ? t('auth.newPassword') : t('auth.password')} value={password} onChange={setPassword} visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete={isSignUp ? 'new-password' : 'current-password'} required />}
        {(isSignUp || isReset) && <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} visible={confirmationVisible} onToggle={() => setConfirmationVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete="new-password" required />}
        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? t('auth.pleaseWaitButton') : isSignUp ? t('auth.createAccount') : isForgot ? t('auth.sendResetLink') : isReset ? t('auth.updatePassword') : t('nav.signIn')}
        </Button>
      </form>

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
      <input type={type} value={value} onChange={(event) => onChange(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal transition focus:border-[var(--color-forest)]" {...props} />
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
        <input id={inputId} type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} className="w-full rounded-xl border border-[var(--color-border-strong)] bg-white py-3 ps-4 pe-14 font-normal transition focus:border-[var(--color-forest)]" {...props} />
        <PasswordVisibilityButton visible={visible} showLabel={showLabel} hideLabel={hideLabel} onClick={onToggle} />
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
        <Card as="section" className="mt-8 shadow-xl shadow-slate-200 sm:p-8">
          <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
          <div className="mt-6">{children}</div>
        </Card>
      </div>
    </main>
  )
}

export { AuthPage, modes }
