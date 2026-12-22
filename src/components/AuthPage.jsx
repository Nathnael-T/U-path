import { useEffect, useId, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { Button, Card, Feedback } from './UiPrimitives'
import { PasswordVisibilityButton } from './PasswordVisibilityButton'
import { getAuthenticatedLandingRoute } from '../lib/authRoutes'
import { getAuthenticatedUserRole } from '../lib/roles'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'
import { useNotifications } from '../context/NotificationContext'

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
  const { user, loading: authLoading, signIn, signUp } = useAuth()
  const { t } = useLanguage()
  const { notify } = useNotifications()
  const [mode, setMode] = useState(initialMode)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [confirmationVisible, setConfirmationVisible] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [callbackRoutingUserId, setCallbackRoutingUserId] = useState('')

  useEffect(() => {
    setMode(initialMode)
    setMessage('')
    setError('')
    setFieldErrors({})
    setPasswordVisible(false)
    setConfirmationVisible(false)
  }, [initialMode])

  const routeAfterAuthentication = (authenticatedUser) => {
    const intendedRoute = consumeReturnRoute()
    const { role, error: roleError } = getAuthenticatedUserRole(authenticatedUser)
    if (roleError) throw roleError
    return getAuthenticatedLandingRoute({ role, isAdmin: role === 'admin', intendedRoute })
  }

  const clearAuthFieldError = (field) => {
    setFieldErrors((current) => clearFieldValidation(current, field))
    setError('')
  }

  useEffect(() => {
    if (mode !== modes.callback || authLoading || !user?.id || callbackRoutingUserId === user.id) return
    setCallbackRoutingUserId(user.id)
    Promise.resolve().then(() => routeAfterAuthentication(user)).then(onNavigate).catch(() => {
      setError(t('auth.roleLookupError'))
    })
  }, [authLoading, callbackRoutingUserId, mode, onNavigate, user, t])

  const changeMode = (nextMode) => {
    setMode(nextMode)
    setMessage('')
    setError('')
    setFieldErrors({})
    setPasswordVisible(false)
    setConfirmationVisible(false)
    onNavigate(`auth/${nextMode}`)
  }

  const validatePassword = () => {
    if (password.length < 12) {
      const passwordError = 'Your password must contain at least 12 characters.'
      setError(passwordError)
      setFieldErrors((current) => ({ ...current, password: passwordError }))
      return false
    }
    if (password !== confirmation) {
      setError(t('auth.passwordMismatch'))
      setFieldErrors((current) => ({ ...current, confirmation: t('auth.passwordMismatch') }))
      return false
    }
    return true
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setMessage('')
    setFieldErrors({})

    setSubmitting(true)
    try {
      if (mode === modes.signUp) {
        if (!validatePassword()) return
        const authenticatedUser = await signUp({ email, password, displayName })
        setPassword('')
        setConfirmation('')
        setDisplayName('')
        onNavigate(routeAfterAuthentication(authenticatedUser))
      } else if (mode === modes.signIn) {
        const authenticatedUser = await signIn({ email, password })
        setPassword('')
        onNavigate(routeAfterAuthentication(authenticatedUser))
      } else {
        setError(t('auth.recoveryUnavailable'))
      }
    } catch (submitError) {
      const validation = mapApiFieldErrors(submitError, ['email', 'password', 'displayName'], {
        display_name: 'displayName',
      })
      setFieldErrors(validation.fieldErrors)
      if (validation.formErrors.length) {
        setError(validation.formErrors.join(' '))
      } else if (submitError.fieldErrors?.length) {
        setError('')
      } else {
        setError('')
        notify(submitError.name === 'ApiError' ? submitError.message : t('auth.roleLookupError'), 'error')
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (mode === modes.callback) {
    if (error) {
      return <AuthCard title={t('auth.signInUnavailable')}><p role="alert" className="text-rose-800">{error}</p></AuthCard>
    }
    if (!authLoading && !user) {
      return <AuthCard title={t('auth.notCompleted')}><p className="text-slate-600">{t('auth.expiredLink')}</p></AuthCard>
    }
    return <AuthCard title={t('auth.confirming')}><p className="text-slate-600">{t('auth.pleaseWait')}</p></AuthCard>
  }

  if (mode === modes.verifyEmail) {
    return (
      <AuthCard title={t('auth.createAccount')}>
        <p className="text-slate-600">{t('auth.accountCreatedNoVerification')}</p>
        <button type="button" onClick={() => changeMode(modes.signIn)} className="mt-6 font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.returnSignIn')}</button>
      </AuthCard>
    )
  }

  if (mode === modes.forgotPassword || mode === modes.resetPassword) {
    return <AuthCard title={t('auth.signInUnavailable')}><p className="text-slate-600">{t('auth.recoveryUnavailable')}</p><button type="button" onClick={() => changeMode(modes.signIn)} className="mt-6 font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.returnSignIn')}</button></AuthCard>
  }

  const isSignUp = mode === modes.signUp
  const title = isSignUp ? t('auth.createAccount') : t('auth.welcome')

  return (
    <AuthCard title={title} onBack={() => onNavigate('')}>
      {message && <Feedback role="status" className="mb-5 border-0 bg-emerald-50 text-emerald-800">{message}</Feedback>}
      {error && <Feedback role="alert" variant="error" className="mb-5 border-0">{error}</Feedback>}
      <form onSubmit={submit} className="space-y-4">
        {Object.entries(fieldErrors).filter(([field]) => !['email', 'password', 'display_name', 'displayName'].includes(field)).map(([field, fieldMessage]) => <p key={field} role="alert" className="text-sm text-rose-800">{fieldMessage}</p>)}
        {isSignUp && <Field label={t('auth.displayName')} value={displayName} onChange={setDisplayName} autoComplete="name" error={fieldErrors.displayName} onValueChange={() => clearAuthFieldError('displayName')} />}
        <Field label={t('auth.email')} type="email" value={email} onChange={setEmail} autoComplete="email" required error={fieldErrors.email} onValueChange={() => clearAuthFieldError('email')} />
        <PasswordField label={t('auth.password')} value={password} onChange={setPassword} visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete={isSignUp ? 'new-password' : 'current-password'} required error={fieldErrors.password} onValueChange={() => clearAuthFieldError('password')} />
        {isSignUp && <PasswordField label={t('auth.confirmPassword')} value={confirmation} onChange={setConfirmation} visible={confirmationVisible} onToggle={() => setConfirmationVisible((visible) => !visible)} showLabel={t('auth.showPassword')} hideLabel={t('auth.hidePassword')} autoComplete="new-password" required error={fieldErrors.confirmation} onValueChange={() => clearAuthFieldError('confirmation')} />}
        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? t('auth.pleaseWaitButton') : isSignUp ? t('auth.createAccount') : t('nav.signIn')}
        </Button>
      </form>

      <div className="mt-6 space-y-2 text-center text-sm text-slate-600">
        {mode === modes.signIn && <><button type="button" onClick={() => changeMode(modes.forgotPassword)} className="block w-full font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.forgotPassword')}</button><p>{t('auth.newTo')} <button type="button" onClick={() => changeMode(modes.signUp)} className="font-semibold text-indigo-700 hover:text-indigo-900">{t('auth.createAnAccount')}</button></p></>}
        {isSignUp && <><p>{t('auth.alreadyAccount')} <button type="button" onClick={() => changeMode(modes.signIn)} className="font-semibold text-indigo-700 hover:text-indigo-900">{t('nav.signIn')}</button></p><button type="button" onClick={() => onNavigate('consultant-application')} className="font-semibold text-[var(--color-forest)] underline underline-offset-4">{t('consultant.become')}</button></>}
      </div>
    </AuthCard>
  )
}

function Field({ label, type = 'text', value, onChange, error, onValueChange, ...props }) {
  const inputId = useId()
  return (
    <div className="block text-sm font-semibold text-slate-700">
      <label htmlFor={inputId}>{label}</label>
      <input id={inputId} type={type} value={value} onChange={(event) => { onChange(event.target.value); onValueChange?.() }} {...getFieldErrorProps(inputId, error)} className={`mt-2 w-full rounded-xl border bg-white px-4 py-3 font-normal transition focus:border-[var(--color-forest)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props} />
      <FieldError id={inputId} error={error} />
    </div>
  )
}

function PasswordField({ label, value, onChange, visible, onToggle, showLabel, hideLabel, error, onValueChange, ...props }) {
  const inputId = useId()
  return (
    <div className="text-sm font-semibold text-slate-700">
      <label htmlFor={inputId}>{label}</label>
      <span className="relative mt-2 block">
        <input id={inputId} type={visible ? 'text' : 'password'} value={value} onChange={(event) => { onChange(event.target.value); onValueChange?.() }} {...getFieldErrorProps(inputId, error)} className={`w-full rounded-xl border bg-white py-3 ps-4 pe-14 font-normal transition focus:border-[var(--color-forest)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`} {...props} />
        <PasswordVisibilityButton visible={visible} showLabel={showLabel} hideLabel={hideLabel} onClick={onToggle} />
      </span>
      <FieldError id={inputId} error={error} />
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
