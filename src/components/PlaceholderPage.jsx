function PlaceholderPage({ title, description }) {
  return (
    <main className="mx-auto max-w-5xl px-6 py-16 lg:px-8 lg:py-24">
      <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Coming soon</p>
      <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">{title}</h1>
      <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">{description}</p>
      <div className="mt-10 rounded-3xl border border-dashed border-indigo-300 bg-indigo-50 p-8 text-indigo-900">
        <h2 className="text-xl font-semibold">This area is being prepared.</h2>
        <p className="mt-2 text-indigo-800">The structure is ready, but the learning content and tools will be added in a future phase.</p>
      </div>
    </main>
  )
}

export { PlaceholderPage }
