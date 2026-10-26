import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { getAuthenticatedUserRole } from '../lib/roles'
import { useLanguage } from '../context/LanguageContext'
import { Button, EmptyState, Feedback, LoadingState } from './UiPrimitives'

function NotificationCenter() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const [items, setItems] = useState([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshMessage, setRefreshMessage] = useState('')
  const [updatingId, setUpdatingId] = useState('')
  const unread = items.filter((item) => !item.read_at).length

  const load = useCallback(async (announceSuccess = false) => {
    if (!supabase || !user?.id) {
      setItems([])
      setError('')
      setLoading(false)
      setHasLoaded(true)
      return
    }
    setLoading(true)
    setError('')
    setRefreshMessage('')
    try {
      const { data, error: loadError } = await supabase.from('in_app_notifications')
        .select('id,event_type,payload,created_at,read_at,request_id,session_id')
        .order('created_at', { ascending: false }).limit(30)
      if (loadError) throw loadError
      setItems(data || [])
      if (announceSuccess) setRefreshMessage('refreshed')
    } catch {
      setError('loadError')
    } finally {
      setLoading(false)
      setHasLoaded(true)
    }
  }, [user?.id])

  useEffect(() => { load() }, [load])

  const markRead = async (item) => {
    if (updatingId) return
    setUpdatingId(item.id)
    setError('')
    try {
      if (!item.read_at) {
        const readAt = new Date().toISOString()
        const { error: updateError } = await supabase.from('in_app_notifications')
          .update({ read_at: readAt }).eq('id', item.id).is('read_at', null)
        if (updateError) {
          setError('markReadError')
          return
        }
        setItems((current) => current.map((row) => row.id === item.id ? { ...row, read_at: readAt } : row))
      }
      const { role } = await getAuthenticatedUserRole(user.id)
      const route = item.event_type.startsWith('schedule_change') ? (role === 'admin' ? 'admin' : 'consultant')
        : item.session_id && role === 'consultant' ? 'consultant/sessions'
          : item.session_id || item.request_id ? 'consultation' : role === 'admin' ? 'admin' : 'dashboard'
      window.location.hash = route
      setOpen(false)
    } catch {
      setError('markReadError')
    } finally {
      setUpdatingId('')
    }
  }

  if (!user) return null
  const errorMessage = error === 'loadError' ? t('notifications.loadingError')
    : error === 'markReadError' ? t('notifications.markReadError') : ''

  return <div className="relative">
    <Button type="button" variant="quiet" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-controls="notification-menu" aria-label={`${t('notifications.button')}${unread ? `, ${t('notifications.unreadCount', { count: unread })}` : ''}`} className="relative min-h-10 w-10 p-2">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="var(--color-forest)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 shrink-0"><path d="M18 8a6 6 0 00-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></svg>
      {unread > 0 && <span aria-hidden="true" className="absolute -end-1 -top-1 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--color-terracotta)] px-1.5 py-0.5 text-xs text-white">{unread > 99 ? '99+' : unread}</span>}
    </Button>
    {open && <section id="notification-menu" className="absolute end-0 top-full z-30 mt-3 w-[min(24rem,calc(100vw-2rem))] rounded-2xl border border-[var(--color-border)] bg-white p-3 shadow-xl" aria-label={t('notifications.title')}>
      <header className="flex items-center justify-between gap-3 px-2 py-1">
        <h2 className="font-semibold text-[var(--color-ink)]">{t('notifications.title')}</h2>
        <Button type="button" variant="quiet" onClick={() => load(true)} disabled={loading} className="min-h-10 shrink-0 px-3 py-1 text-xs underline">{t('notifications.refresh')}</Button>
      </header>
      {errorMessage && <Feedback role="alert" variant="error" className="m-2">{errorMessage}</Feedback>}
      {refreshMessage && <Feedback role="status" variant="success" aria-live="polite" className="m-2">{t('notifications.refreshed')}</Feedback>}
      {loading ? <LoadingState className="p-3">{hasLoaded ? t('notifications.refreshing') : t('common.loading')}</LoadingState>
        : errorMessage ? null
          : items.length === 0 ? <EmptyState title={t('notifications.empty')} className="m-2" />
            : <ul className="mt-2 max-h-[65vh] space-y-1 overflow-auto">{items.map((item) => <li key={item.id}>
              <Button type="button" align="start" variant="quiet" onClick={() => markRead(item)} disabled={Boolean(updatingId)} aria-label={`${t(`notifications.event.${item.event_type}`) || t('notifications.fallback')}${item.read_at ? '' : `, ${t('notifications.unreadCount', { count: 1 })}`}`} className={`w-full rounded-xl p-3 text-start ${item.read_at ? 'text-slate-600' : 'bg-[var(--color-forest-soft)] text-[var(--color-ink)]'}`}>
                <span className="block w-full"><span className="flex items-start justify-between gap-3"><strong className="text-sm">{t(`notifications.event.${item.event_type}`) || t('notifications.fallback')}</strong>{!item.read_at && <span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[var(--color-terracotta)]" />}</span>
                  <span className="mt-1 block text-xs text-slate-600">{new Date(item.created_at).toLocaleString(language)}</span>
                  {updatingId === item.id && <span className="mt-1 block text-xs">{t('common.loading')}</span>}
                </span>
              </Button>
            </li>)}</ul>}
    </section>}
  </div>
}

export { NotificationCenter }
