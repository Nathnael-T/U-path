import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useLanguage } from '../context/LanguageContext'
import { apiRequest } from '../lib/api'

function ConsultantInviteSetupPage({ onNavigate }) {
  const { user, loading, refreshSession } = useAuth()
  const { language, t } = useLanguage()
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const token = new URLSearchParams(window.location.search).get('invite') || ''

  const activate = async () => {
    if (submitting) return
    setError('')
    if (!token) {
      setError(t('consultant.setup.tokenMissing'))
      return
    }

    setSubmitting(true)
    try {
      await apiRequest('/api/consultant-recruitment/invitations/accept', {
        method: 'POST',
        body: { token },
      })
      await refreshSession()
      setSuccess(true)
    } catch (activationError) {
      setError(activationError.message || t('consultant.setupError'))
    } finally {
      setSubmitting(false)
    }
  }

  const inviteSessionReady = !loading && Boolean(user)
  return <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="min-h-screen bg-[var(--color-canvas)] px-6 py-12 text-[var(--color-ink)] sm:py-16">
    <div className="mx-auto max-w-xl">
      <button type="button" onClick={() => onNavigate('')} className="font-serif text-xl font-semibold text-[var(--color-forest)]">The '<span className="text-[var(--color-terracotta)]">U</span>' Path</button>
      <section className="mt-8 rounded-3xl border border-[var(--color-border)] bg-white p-6 shadow-sm sm:p-9">
        <h1 className="font-serif text-3xl font-semibold">{success ? t('consultant.setupSuccessTitle') : t('consultant.setupTitle')}</h1>
        {success ? <div role="status" aria-live="polite"><p className="mt-4 leading-7 text-slate-600">{t('consultant.setupSuccess')}</p><button type="button" onClick={() => onNavigate('consultant')} className="mt-6 rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white">{t('consultant.portal.dashboardNav')}</button></div>
          : loading ? <p role="status" className="mt-4 text-slate-600">{t('common.loading')}</p>
            : !inviteSessionReady ? <div><p className="mt-4 leading-7 text-slate-600">{token ? t('consultant.setup.signInRequired') : t('consultant.setup.tokenMissing')}</p><div className="mt-6 flex flex-wrap gap-4"><button type="button" onClick={() => onNavigate('auth/signin')} className="font-semibold text-[var(--color-forest)] underline underline-offset-4">{t('nav.signIn')}</button><button type="button" onClick={() => onNavigate('auth/signup')} className="font-semibold text-[var(--color-forest)] underline underline-offset-4">{t('auth.createAnAccount')}</button></div></div>
              : <><p className="mt-4 leading-7 text-slate-600">{t('consultant.setup.apiIntro')}</p><p className="mt-3 text-sm text-slate-500">{user.email}</p>{!token && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{t('consultant.setup.tokenMissing')}</p>}{error && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}<button type="button" onClick={activate} disabled={submitting || !token} className="mt-6 w-full rounded-full bg-[var(--color-forest)] px-5 py-3.5 font-semibold text-white transition hover:bg-[var(--color-forest-dark)] disabled:cursor-not-allowed disabled:opacity-60">{submitting ? t('consultant.setup.accepting') : t('consultant.setup.accept')}</button></>}
      </section>
    </div>
  </main>
}

export { ConsultantInviteSetupPage }
