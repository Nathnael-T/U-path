const notificationTypes = new Set(['success', 'error', 'warning', 'info'])

export function addNotification(current, notification) {
  const message = typeof notification?.message === 'string' ? notification.message.trim() : ''
  const type = notificationTypes.has(notification?.type) ? notification.type : 'info'
  if (!message) return current
  if (current.some((item) => item.type === type && item.message === message)) return current
  return [...current, { ...notification, type, message }].slice(-4)
}

export function removeNotification(current, id) {
  return current.filter((item) => item.id !== id)
}
