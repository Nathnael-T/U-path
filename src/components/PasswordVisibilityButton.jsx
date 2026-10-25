function PasswordVisibilityButton({ visible, showLabel, hideLabel, onClick }) {
  return <button
    type="button"
    aria-label={visible ? hideLabel : showLabel}
    onClick={onClick}
    className="absolute inset-y-1 end-1 inline-flex w-10 items-center justify-center rounded-lg text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700"
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
      {visible
        ? <><path d="M3 3l18 18" /><path d="M10.6 10.6a2 2 0 002.8 2.8" /><path d="M9.9 5.2A10.8 10.8 0 0112 5c5 0 8.5 4.5 9.5 7-.4 1-1.2 2.1-2.3 3.2M6.2 6.2C3.9 7.7 2.7 10 2.5 12c.5 1.2 1.5 2.8 3.4 4.2A10 10 0 0012 19c.8 0 1.6-.1 2.3-.3" /></>
        : <><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" /><circle cx="12" cy="12" r="3" /></>}
    </svg>
  </button>
}

export { PasswordVisibilityButton }
