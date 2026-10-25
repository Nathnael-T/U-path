const buttonVariants = {
  primary: 'border border-transparent bg-[var(--color-forest)] text-white hover:bg-[var(--color-forest-dark)]',
  secondary: 'border border-[var(--color-border-strong)] bg-white text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]',
  quiet: 'border border-transparent bg-transparent text-[var(--color-forest)] hover:bg-[var(--color-forest-soft)]',
}

const feedbackVariants = {
  info: 'border-sky-200 bg-sky-50 text-sky-950',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-950',
  warning: 'border-amber-200 bg-amber-50 text-amber-950',
  error: 'border-rose-200 bg-rose-50 text-rose-950',
}

function Button({ variant = 'primary', align = 'center', className = '', ...props }) {
  return <button
    className={`inline-flex min-h-11 items-center ${align === 'start' ? 'justify-start' : 'justify-center'} gap-2 rounded-full px-5 py-2.5 text-center text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] disabled:cursor-not-allowed disabled:opacity-55 ${buttonVariants[variant] || buttonVariants.primary} ${className}`}
    {...props}
  />
}

function Card({ as: Element = 'section', className = '', ...props }) {
  return <Element className={`rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-6 ${className}`} {...props} />
}

function Feedback({ variant = 'info', className = '', ...props }) {
  return <div className={`rounded-xl border p-3 text-sm leading-6 ${feedbackVariants[variant] || feedbackVariants.info} ${className}`} {...props} />
}

function LoadingState({ children, className = '' }) {
  return <p role="status" aria-live="polite" className={`flex items-center gap-2 text-sm text-[var(--color-muted)] ${className}`}>
    <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-[var(--color-terracotta)]" />
    {children}
  </p>
}

function EmptyState({ title, children, className = '' }) {
  return <div className={`rounded-2xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-canvas)] p-4 text-sm ${className}`}>
    <p className="font-semibold text-[var(--color-ink)]">{title}</p>
    {children && <p className="mt-1 leading-6 text-[var(--color-muted)]">{children}</p>}
  </div>
}

export { Button, Card, EmptyState, Feedback, LoadingState }
