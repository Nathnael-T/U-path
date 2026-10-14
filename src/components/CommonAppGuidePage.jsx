const sections = [
  ['getting-started', 'Getting started'],
  ['college-list', 'Build a college list'],
  ['application-sections', 'Application sections'],
  ['activities-honors', 'Activities and honors'],
  ['personal-essay', 'Personal essay'],
  ['recommendations', 'Recommendations'],
  ['documents-testing', 'Documents and testing'],
  ['deadlines-planning', 'Deadlines and planning'],
  ['international-applicants', 'International applicants'],
  ['after-submission', 'After submission'],
]

function CommonAppGuidePage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <header className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Application guide</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">A clearer path through the Common App</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">Use this guide to understand the process, organize your materials, and ask better questions of each college. It is general guidance, not a substitute for a college’s official instructions.</p>
      </header>

      <div className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
        <p className="font-semibold">Important: requirements change.</p>
        <p className="mt-1 text-sm leading-6">Requirements, deadlines, testing policies, fees, and financial-aid rules differ by college and application cycle. Always verify the current details on each college’s admissions and financial-aid website.</p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <Contents />
        <article className="min-w-0 space-y-12">
          <GuideSection id="getting-started" title="1. Getting started">
            <p>The Common Application is an online application platform used by participating colleges. It lets a student enter shared information once, then complete college-specific requirements for the schools they choose. It does not replace every college’s own process.</p>
            <ol className="mt-5 list-decimal space-y-2 pl-5">
              <li>Read the official <ResourceLink href="https://www.commonapp.org/apply/first-year-students/">first-year applicant guide</ResourceLink> if you are applying directly from secondary school.</li>
              <li>Create an account and learn the difference between the shared application and each college’s “My Colleges” requirements.</li>
              <li>Make a planning folder for school records, test information, recommendations, essays, and college-specific forms.</li>
            </ol>
          </GuideSection>

          <GuideSection id="college-list" title="2. Building a college list">
            <p>A useful list balances what you hope to study with what you can realistically afford and complete. Compare each school using its official pages, not only rankings or social media.</p>
            <Checklist items={['Academic fit: programs, courses, teaching style, and support for your goals.', 'Cost: tuition, housing, food, insurance, travel, and other charges—not only the advertised tuition.', 'Financial aid: whether international students can apply, which forms are required, and whether aid is need-based or merit-based.', 'Location and community: climate, distance from home, campus setting, and support for international students.', 'Deadlines: application, scholarship, financial-aid, testing, and portfolio deadlines.', 'International requirements: English testing, credential evaluation, school reports, translations, and visa-related planning.']} />
            <p className="mt-5">Use the college’s admissions and financial-aid pages to confirm every requirement. Common App’s <ResourceLink href="https://www.commonapp.org/apply/">application overview</ResourceLink> is a helpful starting point, but the college’s own instructions control.</p>
          </GuideSection>

          <GuideSection id="application-sections" title="3. Application sections">
            <p>Common App sections commonly include the following, but the exact fields and required materials can vary:</p>
            <Checklist items={['Profile: identity, contact details, citizenship, languages, and other background information.', 'Family: household and parent or guardian information, where requested.', 'Education: school history, coursework, grades, counselor or school reports, and academic context.', 'Activities: meaningful commitments, responsibilities, time spent, and impact.', 'Testing: scores you choose to report and any college-specific testing policy.', 'Writing: the personal essay, college-specific questions, and possible writing supplements.']} />
            <p className="mt-5">Use your legal name and details consistently with official records. If a question does not fit your situation, read the application help text and contact the college or Common App support rather than guessing.</p>
          </GuideSection>

          <GuideSection id="activities-honors" title="4. Activities and honors">
            <p>Activities do not need to be formal or expensive to matter. A family responsibility, community project, job, club, sport, creative practice, or independent project can show commitment and growth.</p>
            <Checklist items={['Choose experiences that are genuinely yours and describe what you actually did.', 'Use specific responsibilities and outcomes instead of inflated titles or vague superlatives.', 'Show time and commitment honestly; do not invent hours, awards, leadership, or impact.', 'Prioritize the activities that best help a reader understand your interests and responsibilities.']} />
          </GuideSection>

          <GuideSection id="personal-essay" title="5. Personal essay">
            <p>The personal statement gives colleges context about you beyond courses, grades, and test scores. The goal is a truthful, focused piece of writing that sounds like you—not a perfect performance.</p>
            <ol className="mt-5 list-decimal space-y-2 pl-5">
              <li><strong>Brainstorm:</strong> list experiences, questions, values, or moments that changed how you see yourself or others.</li>
              <li><strong>Draft:</strong> choose one clear thread and use concrete details rather than trying to summarize your entire life.</li>
              <li><strong>Revise:</strong> check focus, reflection, structure, and whether the reader can hear your natural voice.</li>
              <li><strong>Proofread:</strong> ask a trusted reader to identify confusing sentences, while keeping the ideas and voice your own.</li>
            </ol>
            <p className="mt-5">Do not fabricate experiences or have someone else write your submission. Check the current <ResourceLink href="https://www.commonapp.org/apply/essay-prompts/">official Common App essay prompts</ResourceLink> and each college’s writing requirements.</p>
          </GuideSection>

          <GuideSection id="recommendations" title="6. Recommendations">
            <p>Choose recommenders who know your work, growth, character, or contribution well enough to give specific examples. Depending on the college, this may include a teacher, counselor, or another approved school official.</p>
            <Checklist items={['Check each college’s required recommender types before asking.', 'Ask early and share your deadlines, résumé or activity notes, and a short explanation of your goals.', 'Give the recommender clear instructions for submitting the letter through the approved system.', 'Thank them and follow up politely before the deadline.']} />
          </GuideSection>

          <GuideSection id="documents-testing" title="7. Documents and testing">
            <p>Make a separate checklist for every college. Common materials may include:</p>
            <Checklist items={['Official transcript or school record, sent according to the college’s instructions.', 'School report or counselor form, when required and when your school can provide one.', 'English-language proficiency test results, if the college requires them or does not waive them for your background.', 'SAT, ACT, or other standardized testing information according to the college’s current policy.', 'Certified translations or credential evaluations if requested; confirm who may translate or send documents.', 'College-specific forms, portfolios, financial-aid documents, or writing supplements.']} />
            <p className="mt-5">Do not assume that one college’s testing or document policy applies to another. Confirm delivery methods, accepted tests, score deadlines, and whether self-reported information must later be verified.</p>
          </GuideSection>

          <GuideSection id="deadlines-planning" title="8. Deadlines and planning">
            <p>Build your own calendar from the current cycle’s official college pages. Work backward from the earliest deadline that matters to you, and set internal deadlines before the college’s deadline.</p>
            <Checklist items={['Create a college-by-college requirements table.', 'Mark application, scholarship, financial-aid, testing, portfolio, and recommendation deadlines.', 'Finish a first essay draft early enough to revise it more than once.', 'Request school records and recommendations before the busy part of the cycle.', 'Submit before the deadline when possible, then save confirmation details.', 'Review your calendar weekly and record what is complete, pending, or blocked.']} />
          </GuideSection>

          <GuideSection id="international-applicants" title="9. International applicants">
            <p>Applicants from Ethiopia should expect to explain their education in the context of their school system and to follow each college’s international-applicant instructions. Requirements are not identical across colleges.</p>
            <Checklist items={['Ask your school which official records it can issue and how it sends them securely.', 'Check whether documents need English translations, certification, or a credential evaluation.', 'Read the college’s English-language testing policy and accepted test list.', 'Review application fee-waiver instructions carefully; availability and eligibility can vary for international applicants.', 'Read each college’s international financial-aid policy. Some colleges offer substantial aid, while others may offer limited or no aid to international students.', 'Keep copies of submitted documents and note who is responsible for each form.']} />
            <p className="mt-5">For an example of college-specific international instructions, see <ResourceLink href="https://admissions.yale.edu/international">Yale’s international student admissions page</ResourceLink>. Yale’s policies are an example, not a promise about another college’s requirements, aid, or admission decision. Also review the <ResourceLink href="https://appsupport.commonapp.org/applicantsupport/s/article/What-do-I-need-to-know-about-the-Common-App-fee-waiver?os=wtmb">Common App fee-waiver guidance</ResourceLink> and the college’s own fee policy.</p>
          </GuideSection>

          <GuideSection id="after-submission" title="10. After submission">
            <Checklist items={['Save the submission confirmation and the exact application version you sent.', 'Watch for a college-specific applicant portal invitation and activate it promptly.', 'Check the portal for missing documents, payment issues, or requests for clarification.', 'Complete interviews or optional follow-up items only according to the college’s instructions.', 'Track decision and financial-aid communications, and keep your contact information current.', 'Ask the college directly if a document appears missing or a deadline situation is unclear.']} />
            <p className="mt-5">Submitting an application is not always the final administrative step. A portal may show a different checklist from Common App, and only the college can confirm whether its file is complete.</p>
          </GuideSection>

          <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 className="text-xl font-semibold">Official resources</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <ResourceLink href="https://www.commonapp.org/apply/">Common App: how to apply</ResourceLink>
              <ResourceLink href="https://www.commonapp.org/apply/first-year-students/">Common App first-year guide</ResourceLink>
              <ResourceLink href="https://www.commonapp.org/apply/student-guides-and-resources/">Student guides and resources</ResourceLink>
              <ResourceLink href="https://www.commonapp.org/apply/essay-prompts/">Current essay prompts</ResourceLink>
            </div>
          </section>
        </article>
      </div>
    </main>
  )
}

function Contents() {
  return (
    <nav aria-label="Common App guide contents" className="self-start lg:sticky lg:top-6">
      <h2 className="text-sm font-semibold uppercase tracking-[0.15em] text-slate-500">Contents</h2>
      <ol className="mt-3 grid gap-2 border-l border-slate-200 pl-4 text-sm">
        {sections.map(([id, label]) => <li key={id}><a href={`#${id}`} className="text-slate-600 hover:text-indigo-700">{label}</a></li>)}
      </ol>
    </nav>
  )
}

function GuideSection({ id, title, children }) {
  return <section id={id} className="scroll-mt-6"><h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2><div className="mt-4 space-y-3 leading-7 text-slate-600">{children}</div></section>
}

function Checklist({ items }) {
  return <ul className="space-y-3">{items.map((item) => <li key={item} className="flex gap-3"><span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" /><span>{item}</span></li>)}</ul>
}

function ResourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline decoration-indigo-200 underline-offset-4 hover:text-indigo-900">{children}</a>
}

export { CommonAppGuidePage }
