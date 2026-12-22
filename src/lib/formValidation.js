function normalizeFieldPath(path) {
  if (typeof path !== 'string') return ''
  return path
    .trim()
    .replace(/^(body|query|params)\./, '')
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/^\./, '')
}

function mapPath(path, fieldMap) {
  if (fieldMap[path]) return fieldMap[path]
  for (const [pattern, field] of Object.entries(fieldMap)) {
    if (!pattern.includes('*')) continue
    const expression = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\d+')}$`)
    if (expression.test(path)) return field
  }
  return ''
}

export function mapApiFieldErrors(error, knownFields = [], fieldMap = {}) {
  const fields = new Set(knownFields)
  const fieldErrors = {}
  const formErrors = []
  for (const detail of error?.fieldErrors || []) {
    const path = normalizeFieldPath(detail?.path)
    const mapped = mapPath(path, fieldMap) || path
    if (!path || !fields.has(mapped)) {
      if (typeof detail?.message === 'string') formErrors.push(detail.message)
      continue
    }
    const existing = fieldErrors[mapped] || []
    fieldErrors[mapped] = [...existing, detail.message]
  }
  return {
    fieldErrors: Object.fromEntries(Object.entries(fieldErrors).map(([path, messages]) => [path, messages.join(' ')])),
    formErrors: [...new Set(formErrors)],
  }
}

export function clearFieldValidation(fieldErrors, fieldPath) {
  const normalized = normalizeFieldPath(fieldPath)
  return Object.fromEntries(Object.entries(fieldErrors || {}).filter(([path]) => (
    path !== normalized && !path.startsWith(`${normalized}.`)
  )))
}

export function getFieldErrorProps(inputId, error) {
  return {
    'aria-invalid': Boolean(error),
    'aria-describedby': error ? `${inputId}-error` : undefined,
  }
}

export { normalizeFieldPath }
