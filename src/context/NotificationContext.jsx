import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { addNotification, removeNotification } from '../lib/notifications'
import { Feedback } from '../components/UiPrimitives'

const NotificationContext = createContext(null)

const notificationStyles = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-950',
  error: 'border-rose-200 bg-rose-50 text-rose-950',
  warning: 'border-amber-200 bg-amber-50 text-amber-950',
  info: 'border-sky-200 bg-sky-50 text-sky-950',
}

function NotificationProvider({ children }) {
  const [notifications, setNotifications] = useState([])
  const nextId = useRef(0)

  const notify = useCallback((message, type = 'info', duration = 7000) => {
    const id = `notification-${++nextId.current}`
    setNotifications((current) => addNotification(current, {
      id,
      type,
      message,
      expiresAt: Date.now() + Math.max(1000, duration),
    }))
    return id
  }, [])

  const dismiss = useCallback((id) => {
    setNotifications((current) => removeNotification(current, id))
  }, [])

  useEffect(() => {
    if (!notifications.length) return undefined
    const timers = notifications.map((item) => window.setTimeout(
      () => dismiss(item.id),
      Math.max(0, item.expiresAt - Date.now()),
    ))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [dismiss, notifications])

  const value = useMemo(() => ({ notify, dismiss }), [dismiss, notify])
  return <NotificationContext.Provider value={value}>
    {children}
    <div className="pointer-events-none fixed inset-x-4 top-4 z-50 mx-auto flex max-w-lg flex-col gap-2" aria-label="Notifications">
      {notifications.map((item) => <div key={item.id} className="pointer-events-auto" role={item.type === 'error' ? 'alert' : 'status'} aria-live={item.type === 'error' ? 'assertive' : 'polite'} aria-atomic="true">
        <Feedback className={`flex items-start justify-between gap-3 shadow-lg ${notificationStyles[item.type]}`}>
          <span>{item.message}</span>
          <button type="button" onClick={() => dismiss(item.id)} aria-label="Dismiss notification" className="shrink-0 rounded px-1 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">×</button>
        </Feedback>
      </div>)}
    </div>
  </NotificationContext.Provider>
}

function useNotifications() {
  const context = useContext(NotificationContext)
  if (!context) throw new Error('useNotifications must be used within NotificationProvider')
  return context
}

export { NotificationProvider, useNotifications }
