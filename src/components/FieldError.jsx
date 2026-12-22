function FieldError({ id, error, className = '' }) {
  if (!error) return null
  return <p id={`${id}-error`} className={`mt-1 text-sm font-normal text-rose-800 ${className}`}>{error}</p>
}

export { FieldError }
