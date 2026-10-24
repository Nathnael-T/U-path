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

      <div className="mt-10">
        <article className="mx-auto min-w-0 w-full max-w-4xl space-y-12">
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

          <MockCommonAppExample />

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

function MockCommonAppExample() {
  return (
    <section id="mock-common-app-example" aria-labelledby="mock-common-app-title" className="scroll-mt-6 rounded-3xl border border-indigo-200 bg-indigo-50 p-6 sm:p-8">
      <p className="text-sm font-bold uppercase tracking-[0.15em] text-indigo-800">Fictional example · For educational purposes only · Sample provided in English</p>
      <h2 id="mock-common-app-title" className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Example: A Completed Mock Common App Application</h2>
      <p className="mt-4 leading-7 text-slate-700">This is an invented student and an illustrative collection of answers, not a reproduction of the Common App interface. Fields and requirements can vary by application year, college, and applicant. The current official application and each college’s instructions are authoritative. Use your own accurate information; never copy this profile or claim experiences that are not yours.</p>
      <div className="mt-7 space-y-7">
        <ExampleBlock title="1. Student profile and contact information">
          <ExampleRow label="Name" value="Selam Bekele (fictional)" note="Use the name shown on your official documents." />
          <ExampleRow label="Location" value="Addis Ababa, Ethiopia" note="Enter your actual home and mailing information in the official form." />
          <ExampleRow label="Preferred contact" value="A personal email address checked regularly" note="The student would enter their real address privately in the application." />
        </ExampleBlock>
        <ExampleBlock title="2. Education and academic history">
          <ExampleRow label="School" value="A fictional secondary school in Addis Ababa" note="Applicants should use the school’s official name and report dates accurately." />
          <ExampleRow label="Academic context" value="Completed grades 9–11; currently in the final year of secondary school." note="Explain the school system using the terms and records your school actually uses." />
          <ExampleRow label="Coursework" value="Mathematics, English, biology, chemistry, physics, and history." note="List courses and marks only as supported by school records." />
        </ExampleBlock>
        <ExampleBlock title="3. Activities and extracurricular involvement">
          <ExampleRow label="Peer study group · 3 years" value="Organized a weekly mathematics review for 8 classmates; prepared practice problems and rotated who explained solutions." note="A concrete description shows the student’s actions without overstating the group’s reach." />
          <ExampleRow label="Family shop support · school breaks" value="Recorded stock deliveries and helped update a paper inventory after school and during holidays." note="Family responsibilities are meaningful activities and can be described plainly." />
          <ExampleRow label="School science club · 2 years" value="Worked with four classmates on a low-cost rain gauge and presented weekly measurements at a school meeting." note="Name the student’s own contribution and the project’s real scale." />
        </ExampleBlock>
        <ExampleBlock title="4. Honors and awards">
          <ExampleRow label="School mathematics recognition · Grade 10" value="Received a school certificate for strong performance in the annual mathematics course." note="Include only an award actually received; omit this section if there are no honors to report." />
        </ExampleBlock>
        <ExampleBlock title="5. Family information">
          <ExampleRow label="Household" value="Lives with two parents and a younger sibling." note="All people and details here are fictional. Applicants should follow the form’s definitions and answer accurately." />
          <ExampleRow label="Parent occupations" value="One parent teaches at a local school; the other helps operate a small family shop." note="Use the requested level of detail and do not guess at financial or education figures." />
        </ExampleBlock>
        <ExampleBlock title="6. Testing information">
          <ExampleRow label="SAT" value="Plans to take the SAT in October; no score reported yet." note="An applicant should report a score only when available and check each college’s current testing policy." />
          <ExampleRow label="English proficiency" value="Not entered in this mock profile." note="Tests, waivers, and reporting rules depend on each college and the applicant’s circumstances." />
        </ExampleBlock>
        <ExampleBlock title="7. Personal essay">
          <p className="leading-7 text-slate-700">“On delivery mornings, I used to count boxes twice and still forget which shelf needed restocking. I drew a simple inventory table on scrap paper, then asked my mother and brother to mark what they had counted. The table was not perfect, but our next order was easier to check. I learned that a useful system is one other people can understand and improve.”</p>
          <p className="mt-3 text-sm leading-6 text-slate-600"><strong>Why this illustrates a useful approach:</strong> It uses a small, specific moment, explains the student’s own action, and reflects on what changed. It is original sample writing, not a prompt answer to copy; an applicant’s essay should be their own truthful work.</p>
        </ExampleBlock>
        <ExampleBlock title="8. Additional information">
          <ExampleRow label="Possible context" value="If a school closure or limited course availability affected the student’s studies, they could briefly state the dates and practical effect." note="This fictional student has no such circumstance to report. Do not add an explanation unless it is accurate and useful." />
        </ExampleBlock>
        <ExampleBlock title="9. College-specific questions and supplements">
          <ExampleRow label="Separate from the shared application" value="A college might ask why the student is interested in its program or request another short response." note="Prompts, supplements, deadlines, and testing rules differ. Read each college’s current instructions and answer its actual questions." />
        </ExampleBlock>
      </div>
    </section>
  )
}

function ExampleBlock({ title, children }) {
  return <section className="rounded-2xl border border-indigo-100 bg-white p-5 sm:p-6"><h3 className="text-lg font-bold text-slate-900">{title}</h3><div className="mt-4 space-y-4">{children}</div></section>
}

function ExampleRow({ label, value, note }) {
  return <div><p className="font-semibold text-slate-800">{label}</p><p className="mt-1 leading-7 text-slate-700">{value}</p>{note && <p className="mt-1 text-sm leading-6 text-slate-500">{note}</p>}</div>
}

function ResourceLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 underline decoration-indigo-200 underline-offset-4 hover:text-indigo-900">{children}</a>
}

export { CommonAppGuidePage }
