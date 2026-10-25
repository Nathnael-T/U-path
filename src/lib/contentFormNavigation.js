function focusContentForm(element) {
  if (!element) return false
  element.scrollIntoView({ behavior: 'smooth', block: 'start' })
  element.focus({ preventScroll: true })
  return true
}

export { focusContentForm }
