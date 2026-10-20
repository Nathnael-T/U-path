import { useEffect, useState } from 'react'
import { useLanguage } from '../context/LanguageContext'
import { supabase } from '../lib/supabase'

const reviewStorageKey = 'collegeprep-essay-self-review-v1'
const reviewItems = Array.from({ length: 7 }, (_, index) => `essay.review.item${index + 1}`)
const officialResources = ['https://www.commonapp.org/apply/essay-prompts/', 'https://www.commonapp.org/apply/first-year-students/']

function readReviewState() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(reviewStorageKey) || 'null')
    return reviewItems.map((_, index) => saved?.[index] === true)
  } catch {
    return reviewItems.map(() => false)
  }
}

function EssayGuidePage() {
  const { t, language } = useLanguage()
  const guide = t('essay.guide')
  const [examples, setExamples] = useState([])
  const [examplesLoading, setExamplesLoading] = useState(true)
  const [examplesError, setExamplesError] = useState(false)
  const [checkedItems, setCheckedItems] = useState(readReviewState)
  const completedCount = checkedItems.filter(Boolean).length

  useEffect(() => {
    try {
      window.localStorage.setItem(reviewStorageKey, JSON.stringify(checkedItems))
    } catch {
      // The checklist remains interactive for this session when storage is unavailable.
    }
  }, [checkedItems])

  useEffect(() => {
    let active = true
    setExamplesLoading(true)
    if (!supabase) {
      setExamples([])
      setExamplesError(true)
      setExamplesLoading(false)
      return () => { active = false }
    }
    supabase.from('essay_examples').select('id, sort_order, content_by_locale').eq('status', 'published').order('sort_order').then(({ data, error }) => {
      if (!active) return
      setExamples((data ?? []).map((row) => ({ ...row.content_by_locale?.[language] ?? row.content_by_locale?.en, id: row.id })).filter((example) => example?.title))
      setExamplesError(Boolean(error))
      setExamplesLoading(false)
    }).catch(() => {
      if (!active) return
      setExamplesError(true)
      setExamplesLoading(false)
    })
    return () => { active = false }
  }, [language])

  const retryExamples = () => {
    setExamplesLoading(true)
    setExamplesError(false)
    if (!supabase) { setExamplesError(true); setExamplesLoading(false); return }
    supabase.from('essay_examples').select('id, sort_order, content_by_locale').eq('status', 'published').order('sort_order').then(({ data, error }) => {
      setExamples((data ?? []).map((row) => ({ ...row.content_by_locale?.[language] ?? row.content_by_locale?.en, id: row.id })).filter((example) => example?.title))
      setExamplesError(Boolean(error))
      setExamplesLoading(false)
    }).catch(() => { setExamplesError(true); setExamplesLoading(false) })
  }

  const navigation = [
    ...guide.sections.map(({ id, title }) => [id, title]),
    ['mock-essays', guide.examplesTitle],
    ['self-review', t('essay.review.title')],
  ]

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
            {navigation.map(([id, label]) => <li key={id}><a href={`#${id}`} className="text-slate-600 hover:text-indigo-700">{label}</a></li>)}
          </ol>
        </nav>
        <article className="min-w-0 space-y-12">
          {guide.sections.map((section) => <GuideSection key={section.id} section={section} />)}

          <section id="mock-essays" className="scroll-mt-6">
            <div className="max-w-3xl"><h2 className="text-3xl font-bold tracking-tight">{guide.examplesTitle}</h2><p className="mt-4 leading-7 text-slate-600">{guide.examplesIntro}</p></div>
            {examplesLoading ? <p className="mt-6 text-slate-600">{t('cms.loading')}</p> : examplesError ? <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950"><p>{t('cms.loadError')}</p><button type="button" onClick={retryExamples} className="mt-3 rounded-full border border-amber-700 px-4 py-2 font-semibold">{t('cms.retry')}</button></div> : examples.length === 0 ? <p className="mt-6 text-slate-600">{t('cms.emptyEssay')}</p> : <div className="mt-8 space-y-8">{examples.map((example, index) => <MockEssay key={example.id} example={example} number={index + 1} guide={guide} />)}</div>}
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 className="text-xl font-semibold">{guide.resources}</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">{officialResources.map((href, index) => <ResourceLink key={href} href={href}>{guide.resourceLabels[index]}</ResourceLink>)}</div>
          </section>

          <section id="self-review" aria-labelledby="self-review-title" className="scroll-mt-6 rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 id="self-review-title" className="text-2xl font-bold tracking-tight">{t('essay.review.title')}</h2>
            <p id="essay-review-progress" role="status" aria-live="polite" className="mt-2 text-sm font-semibold text-slate-600">{t('essay.review.progress', { complete: completedCount, total: reviewItems.length })}</p>
            <ul className="mt-5 space-y-3">{reviewItems.map((key, index) => <li key={key}>
              <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${checkedItems[index] ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200 bg-white hover:border-indigo-200'}`}>
                <input type="checkbox" checked={checkedItems[index]} aria-label={`${t('essay.review.itemLabel', { number: index + 1 })}: ${t(key)}`} aria-describedby="essay-review-progress" onChange={(event) => setCheckedItems((current) => current.map((checked, itemIndex) => itemIndex === index ? event.target.checked : checked))} className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500" />
                <span className={checkedItems[index] ? 'font-medium text-slate-800' : 'text-slate-600'}>{t(key)}</span>
              </label>
            </li>)}</ul>
          </section>

          <section aria-labelledby="essay-consultation-title" className="rounded-3xl bg-[var(--color-forest)] p-6 text-white sm:p-8">
            <h2 id="essay-consultation-title" className="text-2xl font-bold">{t('essay.consultation.heading')}</h2>
            <p className="mt-3 max-w-2xl leading-7 text-white/80">{t('essay.consultation.description')}</p>
            <a href="#consultation" className="mt-6 inline-flex min-h-12 items-center justify-center rounded-full bg-[var(--color-mustard)] px-6 py-3 text-center font-semibold text-[var(--color-ink)] transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">{t('essay.consultation.button')}</a>
          </section>
        </article>
      </div>
    </main>
  )
}

function GuideSection({ section }) {
  const { id, title, paragraphs, checklist, steps } = section
  return <section id={id} className="scroll-mt-6"><h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
    {paragraphs.map((paragraph, index) => <p key={`${id}-paragraph-${index}`} className="mt-4 leading-7 text-slate-600">{paragraph}</p>)}
    {checklist && <ul className="mt-5 space-y-3">{checklist.map((item) => <li key={item} className="flex gap-3 leading-7 text-slate-600"><span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" /><span>{item}</span></li>)}</ul>}
    {steps && <ol className="mt-4 list-decimal space-y-2 ps-5">{steps.map(({ label, text }) => <li key={label}><strong>{label}</strong> {text}</li>)}</ol>}
  </section>
}

function MockEssay({ example, number, guide }) {
  return <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
    <p className="text-sm font-semibold uppercase tracking-[0.15em] text-amber-600">{guide.mockLabel.replace('{number}', number)}</p>
    <h3 className="mt-3 text-2xl font-bold tracking-tight">{example.title}</h3>
    <p className="mt-2 text-sm font-semibold text-slate-500">{guide.approach} {example.topic}</p>
    <div className="mt-6 space-y-4 border-s-2 border-indigo-100 ps-5 text-base leading-7 text-slate-700">{example.essay.map((paragraph, index) => <p key={`${example.id}-essay-${index}`}>{paragraph}</p>)}</div>
    <details className="mt-6 rounded-2xl bg-slate-50 p-4"><summary className="cursor-pointer font-semibold text-indigo-800">{guide.readAnalysis}</summary>
      <div className="mt-4 space-y-4 text-sm leading-6 text-slate-600"><AnalysisList analysis={example.analysis} guide={guide} />
        <div><h4 className="font-semibold text-slate-900">{guide.practicalLessons}</h4><ul className="mt-2 list-disc space-y-1 ps-5">{example.lessons.map((lesson) => <li key={lesson}>{lesson}</li>)}</ul></div>
        <p><strong className="text-slate-900">{guide.limitation}</strong> {example.limitation}</p>
      </div>
    </details>
  </article>
}

function AnalysisList({ analysis, guide }) {
  return <dl className="grid gap-3"><div><dt className="font-semibold text-slate-900">{guide.centralIdea}</dt><dd>{analysis.centralIdea}</dd></div><div><dt className="font-semibold text-slate-900">{guide.structure}</dt><dd>{analysis.structure}</dd></div><div><dt className="font-semibold text-slate-900">{guide.details}</dt><dd>{analysis.details}</dd></div><div><dt className="font-semibold text-slate-900">{guide.reflection}</dt><dd>{analysis.reflection}</dd></div></dl>
}

function ResourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline decoration-indigo-200 underline-offset-4 hover:text-indigo-900">{children}</a>
}

export { EssayGuidePage }
