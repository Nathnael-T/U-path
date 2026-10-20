import { useLanguage } from '../context/LanguageContext'

const officialResources = [
  'https://www.commonapp.org/apply/',
  'https://www.commonapp.org/apply/first-year-students/',
  'https://www.commonapp.org/apply/student-guides-and-resources/',
  'https://www.commonapp.org/apply/essay-prompts/',
  'https://admissions.yale.edu/international',
  'https://appsupport.commonapp.org/applicantsupport/s/article/What-do-I-need-to-know-about-the-Common-App-fee-waiver?os=wtmb',
]

function CommonAppGuidePage() {
  const { t } = useLanguage()
  const guide = t('commonApp.guide')
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <header className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">{guide.eyebrow}</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">{guide.title}</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">{guide.intro}</p>
      </header>

      <div className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
        <p className="font-semibold">{guide.warningTitle}</p>
        <p className="mt-1 text-sm leading-6">{guide.warning}</p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label={guide.contents} className="self-start lg:sticky lg:top-6">
          <h2 className="text-sm font-semibold uppercase tracking-[0.15em] text-slate-500">{guide.contents}</h2>
          <ol className="mt-3 grid gap-2 border-s border-slate-200 ps-4 text-sm">
            {guide.sections.map(({ id, title }) => <li key={id}><a href={`#${id}`} className="text-slate-600 hover:text-indigo-700">{title}</a></li>)}
          </ol>
        </nav>
        <article className="min-w-0 space-y-12">
          {guide.sections.map(({ id, title, body, items }) => (
            <section key={id} id={id} className="scroll-mt-6">
              <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
              {body.map((paragraph, index) => <p key={`${id}-body-${index}`} className="mt-4 leading-7 text-slate-600">{paragraph}</p>)}
              {items?.length > 0 && <ul className="mt-5 space-y-3">{items.map((item) => <li key={item} className="flex gap-3 leading-7 text-slate-600"><span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" /><span>{item}</span></li>)}</ul>}
            </section>
          ))}

          <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 className="text-xl font-semibold">{guide.resources}</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {officialResources.map((href, index) => <ResourceLink key={href} href={href}>{guide.resourceLabels[index]}</ResourceLink>)}
            </div>
          </section>

          <section aria-labelledby="common-app-consultation-title" className="rounded-3xl bg-[var(--color-forest)] p-6 text-white sm:p-8">
            <h2 id="common-app-consultation-title" className="text-2xl font-bold">{t('commonApp.consultation.heading')}</h2>
            <p className="mt-3 max-w-2xl leading-7 text-white/80">{t('commonApp.consultation.description')}</p>
            <a href="#consultation" className="mt-6 inline-flex min-h-12 items-center justify-center rounded-full bg-[var(--color-mustard)] px-6 py-3 text-center font-semibold text-[var(--color-ink)] transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">{t('commonApp.consultation.button')}</a>
          </section>
        </article>
      </div>
    </main>
  )
}

function ResourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline decoration-indigo-200 underline-offset-4 hover:text-indigo-900">{children}</a>
}

export { CommonAppGuidePage }
