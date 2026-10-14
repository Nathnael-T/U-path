import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'

const modes = {
  signIn: 'signin',
  signUp: 'signup',
  forgotPassword: 'forgot',
  resetPassword: 'reset',
  verifyEmail: 'verify',
  callback: 'callback',
}

function AuthPage({ initialMode, onNavigate }) {
  const { session, loading: authLoading } = useAuth()
  const [mode, setMode] = useState(initialMode)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setMode(initialMode)
    setMessage('')
    setError('')
  }, [initialMode])

  useEffect(() => {
    if (mode === modes.callback && !authLoading && session) {
      onNavigate('')
    }
  }, [authLoading, mode, onNavigate, session])

  const changeMode = (nextMode) => {
    setMode(nextMode)
    setMessage('')
    setError('')
    onNavigate(`auth/${nextMode}`)
  }

  const validatePassword = () => {
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return false
    }
    if (password !== confirmation) {
      setError('Passwords do not match.')
      return false
    }
    return true
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setMessage('')

    if (!supabase) {
      setError('Supabase is not configured. Add the values from .env.example, then restart the app.')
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
        setMessage('Account created. Check your email to verify your address before signing in.')
        setMode(modes.verifyEmail)
      }
    } else if (mode === modes.signIn) {
      result = await supabase.auth.signInWithPassword({ email, password })
      if (!result.error) {
        setPassword('')
        onNavigate('')
      }
    } else if (mode === modes.forgotPassword) {
      result = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}${window.location.pathname}#auth/reset`,
      })
      if (!result.error) {
        setMessage('If an account exists for that email, password reset instructions are on the way.')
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
        setMessage('Password updated. You are now signed in.')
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
      setError('Supabase is not configured. Add the values from .env.example, then restart the app.')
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
      return <AuthCard title="Sign-in unavailable"><p className="text-slate-600">Supabase is not configured. Add the local environment values, then try the verification link again.</p></AuthCard>
    }
    if (!authLoading && !session) {
      return <AuthCard title="Sign-in was not completed"><p className="text-slate-600">This link may be expired or already used. Return to sign in and try again.</p></AuthCard>
    }
    return <AuthCard title="Confirming your sign-in"><p className="text-slate-600">Please wait while CollegePrep finishes signing you in.</p></AuthCard>
  }

  if (mode === modes.verifyEmail) {
    return (
      <AuthCard title="Check your email">
        <p className="text-slate-600">{message || 'Use the verification link in your email to activate your account.'}</p>
        <button type="button" onClick={() => changeMode(modes.signIn)} className="mt-6 font-semibold text-indigo-700 hover:text-indigo-900">Return to sign in</button>
      </AuthCard>
    )
  }

  const isSignUp = mode === modes.signUp
  const isForgot = mode === modes.forgotPassword
  const isReset = mode === modes.resetPassword
  const title = isSignUp ? 'Create your account' : isForgot ? 'Reset your password' : isReset ? 'Choose a new password' : 'Welcome back'

  return (
    <AuthCard title={title} onBack={() => onNavigate('')}>
      {message && <p role="status" className="mb-5 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="mb-5 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      <form onSubmit={submit} className="space-y-4">
        {isSignUp && <Field label="Display name (optional)" value={displayName} onChange={setDisplayName} autoComplete="name" />}
        {!isReset && <Field label="Email address" type="email" value={email} onChange={setEmail} autoComplete="email" required />}
        {!isForgot && <Field label={isReset ? 'New password' : 'Password'} type="password" value={password} onChange={setPassword} autoComplete={isSignUp ? 'new-password' : 'current-password'} required />}
        {(isSignUp || isReset) && <Field label="Confirm password" type="password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" required />}
        <button type="submit" disabled={submitting} className="w-full rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white transition hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-60">
          {submitting ? 'Please waitâ€¦' : isSignUp ? 'Create account' : isForgot ? 'Send reset link' : isReset ? 'Update password' : 'Sign in'}
        </button>
      </form>

      {!isForgot && !isReset && (
        <>
          <div className="my-6 flex items-center gap-3 text-sm text-slate-400"><span className="h-px flex-1 bg-slate-200" />or<span className="h-px flex-1 bg-slate-200" /></div>
          <button type="button" disabled={submitting} onClick={signInWithGoogle} className="w-full rounded-full border border-slate-300 bg-white px-5 py-3 font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">Continue with Google</button>
        </>
      )}

      <div className="mt-6 space-y-2 text-center text-sm text-slate-600">
        {mode === modes.signIn && <><button type="button" onClick={() => changeMode(modes.forgotPassword)} className="block w-full font-semibold text-indigo-700 hover:text-indigo-900">Forgot password?</button><p>New to CollegePrep? <button type="button" onClick={() => changeMode(modes.signUp)} className="font-semibold text-indigo-700 hover:text-indigo-900">Create an account</button></p></>}
        {isSignUp && <p>Already have an account? <button type="button" onClick={() => changeMode(modes.signIn)} className="font-semibold text-indigo-700 hover:text-indigo-900">Sign in</button></p>}
        {isForgot && <button type="button" onClick={() => changeMode(modes.signIn)} className="font-semibold text-indigo-700 hover:text-indigo-900">Return to sign in</button>}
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

function AuthCard({ title, children, onBack }) {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-md">
        <a href="#" onClick={(event) => { event.preventDefault(); onBack?.() }} className="text-xl font-bold tracking-tight text-indigo-700">CollegePrep</a>
        <section className="mt-8 rounded-3xl bg-white p-6 shadow-xl shadow-slate-200 sm:p-8">
          <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
          <div className="mt-6">{children}</div>
        </section>
      </div>
    </main>
  )
}

export { AuthPage, modes }
