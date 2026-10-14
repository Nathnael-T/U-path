import { essayExamples } from '../data/essayExamples'

const sections = [
  ['purpose', 'Purpose of the essay'],
  ['brainstorm', 'Brainstorming'],
  ['focus', 'Choosing a focused topic'],
  ['reflection', 'Reflection and growth'],
  ['craft', 'Details, structure, and voice'],
  ['process', 'Drafting and revision'],
  ['integrity', 'Writing with integrity'],
  ['requirements', 'Prompts and rules'],
  ['mock-essays', 'Five mock essays'],
  ['self-review', 'Self-review checklist'],
]

function EssayGuidePage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <header className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Writing guide</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">Write an essay that sounds like you</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">Learn how to find a focused story, develop meaningful reflection, and revise with care. The goal is honest communication—not a formula or a promise of admission.</p>
      </header>

      <div className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
        <p className="font-semibold">Teaching examples, not submissions</p>
        <p className="mt-1 text-sm leading-6">The five mock essays below are fictional, original examples for learning. Do not submit them or copy their wording. Use the techniques only to develop your own truthful ideas and voice.</p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <Contents />
        <article className="min-w-0 space-y-12">
          <GuideSection id="purpose" title="1. Understand the purpose of a personal essay">
            <p>A personal essay gives an admissions reader context about you beyond a list of courses, grades, and activities. It can reveal how you notice the world, respond to difficulty, make meaning, or grow through an experience.</p>
            <p>An effective essay does not need an extraordinary event. A precise story about an ordinary responsibility can be more revealing than a dramatic summary. Focus on what the experience means to you now.</p>
          </GuideSection>

          <GuideSection id="brainstorm" title="2. Brainstorm meaningful material">
            <p>Make a list before choosing a topic. Look for moments connected to:</p>
            <Checklist items={['An interest you follow when no one is grading you.', 'A responsibility at home, school, work, or in your community.', 'A challenge, mistake, or disappointment that changed your approach.', 'A question that made you investigate, practice, or listen differently.', 'A small moment of growth that would be invisible on a résumé.']} />
            <p className="mt-5">For each idea, ask: What happened? What did I do? What did I notice? What changed in my thinking or behavior? If you can answer only what happened, keep brainstorming.</p>
          </GuideSection>

          <GuideSection id="focus" title="3. Choose a focused topic">
            <p>Choose a topic that gives you room to tell one story and reflect on it. A useful topic usually has a clear before, during, and after—even if the change is subtle.</p>
            <Checklist items={['Avoid trying to summarize your entire life or list every achievement.', 'Avoid choosing a topic only because you think it sounds impressive.', 'Avoid turning hardship into a competition or sharing private details you do not want to explain.', 'Avoid a conclusion that simply says you learned to work hard, unless the essay shows exactly how.']} />
          </GuideSection>

          <GuideSection id="reflection" title="4. Show reflection and personal growth">
            <p>Reflection is the part that answers “so what?” It can explain a changed assumption, a new habit, a tension you still think about, or a more honest understanding of your role.</p>
            <p>Do not attach a lesson to every sentence. Let concrete scenes carry the story, then use a few thoughtful lines to show what you understand now. Growth can be incomplete; you do not need to claim that one event solved everything.</p>
          </GuideSection>

          <GuideSection id="craft" title="5. Use details, structure, and an authentic voice">
            <Checklist items={['Concrete details: include a sound, object, action, place, or exact choice that helps the reader enter the moment.', 'Clear structure: guide the reader from a starting situation through development to reflection.', 'Authentic voice: use words you would naturally say after careful editing.', 'Selective context: explain only the background needed to understand the story.']} />
            <p className="mt-5">A polished essay is not the same as an essay filled with complicated vocabulary. Clarity and specificity usually make your voice stronger.</p>
          </GuideSection>

          <GuideSection id="process" title="6. Draft, revise, proofread, and seek useful feedback">
            <ol className="list-decimal space-y-2 pl-5">
              <li><strong>Draft quickly:</strong> get the story and reflection onto the page before perfecting sentences.</li>
              <li><strong>Revise for meaning:</strong> remove summary, sharpen the central thread, and add details where the reader needs them.</li>
              <li><strong>Revise for shape:</strong> check the opening, transitions, pacing, and ending.</li>
              <li><strong>Proofread:</strong> read aloud, check names and facts, and correct grammar without flattening your voice.</li>
              <li><strong>Ask for feedback:</strong> ask a trusted reader what they understood, where they wanted more detail, and what felt most like you.</li>
            </ol>
            <p className="mt-5">A useful reader should help you make decisions, not rewrite the essay for you.</p>
          </GuideSection>

          <GuideSection id="integrity" title="7. Write with integrity">
            <p>Your essay should represent your own experiences, ideas, and writing. Do not plagiarize, fabricate events, inflate responsibilities, or let an editor or tool replace your voice. Feedback and proofreading can help; the story and final decisions must remain yours.</p>
            <p>When a detail is private or difficult, you may choose another truthful topic. You never need to disclose trauma to prove resilience.</p>
          </GuideSection>

          <GuideSection id="requirements" title="8. Review current prompts and rules">
            <p>Before drafting, read each college’s current personal-essay prompt, word limit, optional-or-required status, supplements, and submission instructions. Requirements can change by college and application cycle.</p>
            <p>Use the <ResourceLink href="https://www.commonapp.org/apply/essay-prompts/">official Common App essay prompts</ResourceLink> and the <ResourceLink href="https://www.commonapp.org/apply/first-year-students/">official first-year application guide</ResourceLink>, then verify college-specific requirements in the application and on the college’s official website.</p>
          </GuideSection>

          <section id="mock-essays" className="scroll-mt-6">
            <div className="max-w-3xl"><h2 className="text-3xl font-bold tracking-tight">Five fictional mock essays</h2><p className="mt-4 leading-7 text-slate-600">Each example uses a different kind of story. Read the essay first, then expand the analysis to study the choices behind it.</p></div>
            <div className="mt-8 space-y-8">{essayExamples.map((example, index) => <MockEssay key={example.id} example={example} number={index + 1} />)}</div>
          </section>

          <section id="self-review" className="scroll-mt-6 rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 className="text-2xl font-bold tracking-tight">Self-review checklist</h2>
            <ul className="mt-5 space-y-3 text-slate-600">{['Is the essay centered on one clear experience, question, or idea?', 'Can a reader see what I did and noticed—not only what happened?', 'Does the reflection explain why the story matters to me now?', 'Are the details accurate, specific, and genuinely mine?', 'Does the wording sound like me after editing?', 'Did I check the current prompt, word limit, and submission rules?', 'Have I proofread without asking someone else to write it?'].map((item) => <li key={item} className="flex gap-3"><span className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-indigo-300 text-indigo-700" aria-hidden="true">✓</span><span>{item}</span></li>)}</ul>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 className="text-xl font-semibold">Official writing resources</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2"><ResourceLink href="https://www.commonapp.org/apply/essay-prompts/">Common App essay prompts</ResourceLink><ResourceLink href="https://www.commonapp.org/apply/first-year-students/">Common App first-year guide</ResourceLink></div>
          </section>
        </article>
      </div>
    </main>
  )
}

function Contents() {
  return <nav aria-label="Essay guide contents" className="self-start lg:sticky lg:top-6"><h2 className="text-sm font-semibold uppercase tracking-[0.15em] text-slate-500">Contents</h2><ol className="mt-3 grid gap-2 border-l border-slate-200 pl-4 text-sm">{sections.map(([id, label]) => <li key={id}><a href={`#${id}`} className="text-slate-600 hover:text-indigo-700">{label}</a></li>)}</ol></nav>
}

function GuideSection({ id, title, children }) {
  return <section id={id} className="scroll-mt-6"><h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2><div className="mt-4 space-y-3 leading-7 text-slate-600">{children}</div></section>
}

function Checklist({ items }) {
  return <ul className="space-y-3">{items.map((item) => <li key={item} className="flex gap-3"><span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" /><span>{item}</span></li>)}</ul>
}

function MockEssay({ example, number }) {
  return <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"><p className="text-sm font-semibold uppercase tracking-[0.15em] text-amber-600">Fictional teaching example {number}</p><h3 className="mt-3 text-2xl font-bold tracking-tight">{example.title}</h3><p className="mt-2 text-sm font-semibold text-slate-500">Approach: {example.topic}</p><div className="mt-6 space-y-4 border-l-2 border-indigo-100 pl-5 text-base leading-7 text-slate-700">{example.essay.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}</div><details className="mt-6 rounded-2xl bg-slate-50 p-4"><summary className="cursor-pointer font-semibold text-indigo-800">Read the analysis and lessons</summary><div className="mt-4 space-y-4 text-sm leading-6 text-slate-600"><AnalysisList analysis={example.analysis} /><div><h4 className="font-semibold text-slate-900">Practical lessons</h4><ul className="mt-2 list-disc space-y-1 pl-5">{example.lessons.map((lesson) => <li key={lesson}>{lesson}</li>)}</ul></div><p><strong className="text-slate-900">A possible limitation:</strong> {example.limitation}</p></div></details></article>
}

function AnalysisList({ analysis }) {
  return <dl className="grid gap-3"><div><dt className="font-semibold text-slate-900">Central idea</dt><dd>{analysis.centralIdea}</dd></div><div><dt className="font-semibold text-slate-900">Structure</dt><dd>{analysis.structure}</dd></div><div><dt className="font-semibold text-slate-900">Specific details</dt><dd>{analysis.details}</dd></div><div><dt className="font-semibold text-slate-900">Reflection</dt><dd>{analysis.reflection}</dd></div></dl>
}

function ResourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline decoration-indigo-200 underline-offset-4 hover:text-indigo-900">{children}</a>
}

export { EssayGuidePage }
