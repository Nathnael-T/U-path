import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { subjectLabels } from '../data/satQuestions'
import { buildStudyPlan, formatDateOnly } from '../lib/studyPlan'
import { useLanguage } from '../context/LanguageContext'

function SatPracticePage() {
  const { user } = useAuth()
  const { t, language } = useLanguage()
  const guide = t('sat.guideContent')
  const [activeTab, setActiveTab] = useState('study-plan')
  const [testDate, setTestDate] = useState('')
  const [subject, setSubject] = useState('reading-writing')
  const [currentIndex, setCurrentIndex] = useState(0)
  const [answers, setAnswers] = useState({})
  const [submitted, setSubmitted] = useState({})
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempts, setAttempts] = useState([])
  const [attemptsError, setAttemptsError] = useState('')
  const [allQuestions, setAllQuestions] = useState([])
  const [questionsLoading, setQuestionsLoading] = useState(true)
  const [questionsError, setQuestionsError] = useState(false)
  const [checkingAnswer, setCheckingAnswer] = useState(false)
  const loadQuestions = async () => {
    setQuestionsLoading(true)
    setQuestionsError(false)
    if (!supabase) { setQuestionsError(true); setQuestionsLoading(false); return }
    const { data, error: loadError } = await supabase.from('practice_question_content').select('question_id, subject, category_by_locale, question_by_locale, choices_by_locale').eq('status', 'published').order('question_id')
    if (loadError) setQuestionsError(true)
    else setAllQuestions(data ?? [])
    setQuestionsLoading(false)
  }
  useEffect(() => { loadQuestions() }, [])
  const questions = useMemo(() => allQuestions.filter((question) => question.subject === subject), [allQuestions, subject])
  const question = questions[currentIndex]
  const questionContent = question ? {
    category: question.category_by_locale?.[language] ?? question.category_by_locale?.en ?? '',
    question: question.question_by_locale?.[language] ?? question.question_by_locale?.en ?? '',
    choices: question.choices_by_locale?.[language] ?? question.choices_by_locale?.en ?? {},
    explanation: submitted[question.question_id]?.explanation ?? '',
    correctAnswer: submitted[question.question_id]?.correctAnswer,
    isCorrect: submitted[question.question_id]?.isCorrect,
  } : null
  const isSubmitted = Boolean(question && Object.prototype.hasOwnProperty.call(submitted, question.question_id))
  const answeredCount = Object.keys(submitted).length
  const correctCount = Object.values(submitted).filter((result) => result.isCorrect).length
  const completed = questions.length > 0 && answeredCount === questions.length
  const studyPlan = useMemo(() => buildStudyPlan(testDate), [testDate])

  useEffect(() => {
    if (!user || !supabase) {
      setAttempts([])
      return undefined
    }

    let active = true
    supabase
      .from('practice_attempts')
      .select('id, subject, answered_count, correct_count, completed_at')
      .order('completed_at', { ascending: false })
      .then(({ data, error: loadError }) => {
        if (!active) return
        if (loadError) setAttemptsError(t('sat.error.attempts'))
        else setAttempts(data ?? [])
      })

    return () => { active = false }
  }, [user, t])

  const resetPractice = (nextSubject = subject) => {
    setSubject(nextSubject)
    setCurrentIndex(0)
    setAnswers({})
    setSubmitted({})
    setMessage('')
    setError('')
    setSaving(false)
  }

  const selectSubject = (nextSubject) => resetPractice(nextSubject)

  const moveTabWithArrow = (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const tabs = ['study-plan', 'countdown', 'practice']
    const currentTab = tabs.indexOf(activeTab)
    const direction = event.key === 'ArrowRight' ? 1 : -1
    const nextTab = tabs[(currentTab + direction + tabs.length) % tabs.length]
    setActiveTab(nextTab)
    document.getElementById(`${nextTab}-tab`)?.focus()
  }

  const saveAttempt = async (finalAnswers) => {
    if (!user) {
      setMessage(t('sat.save.completedSignedOut'))
      return
    }
    if (!supabase) {
      setMessage(t('sat.save.notConfigured'))
      return
    }

    setSaving(true)
    const answerPayload = questions.map((item) => ({ question_id: item.question_id, choice: finalAnswers[item.question_id] }))
    const { error: saveError } = await supabase.rpc('save_practice_attempt', {
      p_subject: subject,
      p_answers: answerPayload,
    })
    setSaving(false)

    if (saveError) {
      setMessage(t('sat.save.failed'))
      return
    }

    setMessage(t('sat.save.success'))
    const { data } = await supabase
      .from('practice_attempts')
      .select('id, subject, answered_count, correct_count, completed_at')
      .order('completed_at', { ascending: false })
    if (data) setAttempts(data)
  }

  const submitAnswer = async () => {
    setError('')
    setMessage('')
    const selectedAnswer = question && answers[question.question_id]
    if (!selectedAnswer) {
      setError(t('sat.error.choose'))
      return
    }
    if (isSubmitted) return
    setCheckingAnswer(true)
    const { data, error: answerError } = await supabase.rpc('reveal_practice_answer', { p_question_id: question.question_id, p_choice: selectedAnswer, p_locale: language })
    setCheckingAnswer(false)
    const result = Array.isArray(data) ? data[0] : data
    if (answerError || !result) {
      setError(t('sat.error.answerUnavailable'))
      return
    }
    const nextSubmitted = { ...submitted, [question.question_id]: { isCorrect: result.is_correct, correctAnswer: result.correct_option, explanation: result.explanation } }
    setSubmitted(nextSubmitted)
    if (Object.keys(nextSubmitted).length === questions.length) saveAttempt({ ...answers, [question.question_id]: selectedAnswer })
  }

  const goNext = () => {
    setError('')
    if (!isSubmitted) {
      setError(t('sat.error.submitFirst'))
      return
    }
    if (currentIndex < questions.length - 1) setCurrentIndex((index) => index + 1)
  }

  const goPrevious = () => {
    setError('')
    if (currentIndex > 0) setCurrentIndex((index) => index - 1)
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-12 lg:px-8 lg:py-16">
      <div className="max-w-3xl">
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">{t('sat.eyebrow')}</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">{t('sat.title')}</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">{t('sat.intro')}</p>
      </div>

      <div className="mt-8 flex flex-wrap gap-2 border-b border-slate-200" role="tablist" aria-label={t('sat.sections')} onKeyDown={moveTabWithArrow}>
        {[
          ['study-plan', 'sat.tab.studyPlan'],
          ['countdown', 'sat.tab.countdown'],
          ['practice', 'sat.tab.practice'],
        ].map(([tab, key]) => <button key={tab} id={`${tab}-tab`} type="button" role="tab" aria-selected={activeTab === tab} aria-controls={`${tab}-panel`} onClick={() => setActiveTab(tab)} className={`rounded-t-xl border-b-2 px-4 py-3 text-sm font-semibold transition ${activeTab === tab ? 'border-indigo-700 text-indigo-800' : 'border-transparent text-slate-600 hover:text-indigo-700'}`}>{t(key)}</button>)}
      </div>

      <div hidden={activeTab !== 'study-plan'}><StudyPlanPanel testDate={testDate} onDateChange={setTestDate} plan={studyPlan} t={t} language={language} guide={guide} /></div>
      <div hidden={activeTab !== 'countdown'}><CountdownPanel testDate={testDate} plan={studyPlan} onSetDate={() => setActiveTab('study-plan')} t={t} language={language} /></div>

      <div id="practice-panel" role="tabpanel" aria-labelledby="practice-tab" hidden={activeTab !== 'practice'} className="pt-8">
        <p className="max-w-3xl text-sm leading-6 text-slate-600">{t('sat.practice.disclaimer')}</p>
        {guide?.tips?.length > 0 && <section className="mt-6"><h2 className="text-xl font-semibold">{guide.tipsTitle}</h2><div className="mt-3 grid gap-3 sm:grid-cols-2">{guide.tips.map((tip) => <details key={tip.title} className="rounded-2xl border border-slate-200 bg-white p-4"><summary className="cursor-pointer font-semibold">{tip.title}</summary><ul className="mt-3 list-disc space-y-2 ps-5 text-sm leading-6 text-slate-600">{tip.items.map((item) => <li key={item}>{item}</li>)}</ul></details>)}</div></section>}
        <div className="mt-6 flex flex-wrap gap-3" role="group" aria-label={t('sat.practice.subject')}>
          {Object.entries(subjectLabels).map(([value, label]) => <button key={value} type="button" onClick={() => selectSubject(value)} className={`rounded-full px-5 py-3 font-semibold transition ${subject === value ? 'bg-indigo-700 text-white' : 'border border-slate-300 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-700'}`}>{t(`sat.subject.${value}`) || label}</button>)}
        </div>

      <section className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
          {questionsLoading ? <p className="text-slate-600">{t('cms.loading')}</p> : questionsError ? <div role="alert" className="rounded-2xl bg-amber-50 p-5 text-amber-950"><p>{t('cms.loadError')}</p><button type="button" onClick={loadQuestions} className="mt-3 rounded-full border border-amber-800 px-4 py-2 font-semibold">{t('cms.retry')}</button></div> : questions.length === 0 ? <p className="text-slate-600">{t('cms.emptyQuestions')}</p> : <>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500"><span>{t(`sat.subject.${subject}`) || subjectLabels[subject]} · {questionContent.category}</span><span>{t('sat.questionCount', { current: currentIndex + 1, total: questions.length })}</span></div>
          <div className="mt-4 h-2 rounded-full bg-slate-100" role="progressbar" aria-valuemin="0" aria-valuemax={questions.length} aria-valuenow={answeredCount} aria-label={t('sat.answeredCount', { answered: answeredCount, total: questions.length })}><div className="h-2 rounded-full bg-amber-400 transition-all" style={{ width: `${(answeredCount / questions.length) * 100}%` }} /></div>
          <h2 className="mt-8 text-xl font-semibold leading-8">{questionContent.question}</h2>
          <fieldset className="mt-6 space-y-3" disabled={isSubmitted}>
            <legend className="sr-only">{t('sat.answerLegend')}</legend>
            {Object.entries(questionContent.choices).map(([letter, choice]) => <label key={letter} className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition ${answers[question.question_id] === letter ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-indigo-300'} ${isSubmitted ? 'cursor-default' : ''}`}><input type="radio" name={question.question_id} value={letter} checked={answers[question.question_id] === letter} onChange={() => setAnswers((current) => ({ ...current, [question.question_id]: letter }))} className="mt-1 h-4 w-4 accent-indigo-700" /><span><strong className="mr-2">{letter}.</strong>{choice}</span></label>)}
          </fieldset>

          {isSubmitted && <div role="status" aria-live="polite" className={`mt-6 rounded-2xl p-4 ${questionContent.isCorrect ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'}`}><p className="font-semibold">{questionContent.isCorrect ? t('sat.correct') : t('sat.incorrect', { answer: questionContent.correctAnswer, choice: questionContent.choices[questionContent.correctAnswer] })}</p><p className="mt-1 text-sm">{t('sat.yourAnswer', { answer: answers[question.question_id], choice: questionContent.choices[answers[question.question_id]] })}</p><p className="mt-2 text-sm leading-6">{questionContent.explanation}</p></div>}
          {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
          {message && <p role="status" aria-live="polite" className="mt-4 text-sm text-indigo-800">{message}</p>}

          <div className="mt-8 flex flex-wrap justify-between gap-3"><button type="button" onClick={goPrevious} disabled={currentIndex === 0} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">{t('sat.previous')}</button><div className="flex gap-3"><button type="button" onClick={resetPractice} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700">{t('sat.retry')}</button>{!isSubmitted ? <button type="button" onClick={submitAnswer} disabled={saving || checkingAnswer} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-60">{checkingAnswer ? t('common.loading') : t('sat.submit')}</button> : <button type="button" onClick={goNext} disabled={currentIndex === questions.length - 1} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-40">{t('sat.next')}</button>}</div></div>
          {completed && <p className="mt-6 border-t border-slate-200 pt-6 text-sm text-slate-600">{t('sat.complete', { correct: correctCount, total: questions.length })}</p>}
          </>}
        </div>

        <aside className="space-y-6">
          <section className="rounded-3xl bg-indigo-50 p-6 text-indigo-950"><h2 className="font-semibold">{t('sat.progress')}</h2><p className="mt-2 text-sm">{t('sat.progressDetails', { answered: answeredCount, total: questions.length, correct: correctCount })}</p>{!user && <p className="mt-4 text-sm leading-6">{t('sat.practiceSignedOut')}</p>}{user && <p className="mt-4 text-sm leading-6">{t('sat.practiceSaved')}</p>}</section>
          {user && <section className="rounded-3xl bg-white p-6 shadow-lg shadow-slate-200"><h2 className="font-semibold">{guide.pastAttempts}</h2>{attemptsError && <p className="mt-3 text-sm text-amber-800">{attemptsError}</p>}{!attemptsError && attempts.length === 0 && <p className="mt-3 text-sm text-slate-500">{guide.noAttempts}</p>}{!attemptsError && attempts.slice(0, 5).map((attempt) => <p key={attempt.id} className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-600"><span className="font-semibold text-slate-800">{t(`sat.subject.${attempt.subject}`)}</span><br />{guide.result.replace('{correct}', attempt.correct_count).replace('{answered}', attempt.answered_count)} · {new Date(attempt.completed_at).toLocaleDateString(language)}</p>)}</section>}
          <section className="rounded-3xl border border-slate-200 bg-white p-6"><h2 className="font-semibold">{t('sat.officialPreparation')}</h2><div className="mt-3 space-y-3 text-sm">{guide.resources.slice(0, 2).map((resource, index) => <a key={resource.name} className="block font-semibold text-indigo-700 hover:text-indigo-900" href={index === 0 ? 'https://www.khanacademy.org/test-prep/digital-sat' : 'https://bluebook.collegeboard.org/students'} target="_blank" rel="noreferrer">{resource.name}<span className="mt-1 block font-normal text-slate-600">{resource.description}</span></a>)}</div></section>
        </aside>
      </section>
      </div>
    </main>
  )
}

function StudyPlanPanel({ testDate, onDateChange, plan, t, language, guide }) {
  const planText = guide?.plans?.[plan?.type]
  const dateNeedsAction = plan?.type === 'past' || plan?.type === 'invalid'
  const steps = (Array.isArray(planText?.steps) ? planText.steps : Array.isArray(plan?.steps) ? plan.steps : [])
    .filter((step) => Array.isArray(step) && step.length >= 2)
    .map(([period, task], index) => {
    if (typeof task !== 'string' || !planText.tasks) return [period, task]
    const number = new Intl.NumberFormat(language).format(index + 1)
    const total = new Intl.NumberFormat(language).format(plan.weeks ?? 1)
    const localizedPeriod = plan.type === 'focused' || plan.type === 'compressed'
      ? (plan.weeks === 1 ? guide.weekLabelSingle : guide.weekLabel).replace('{week}', number).replace('{total}', total)
      : period
    return [localizedPeriod, planText.tasks[task] ?? task]
  })
  if (!planText) {
    return <section id="study-plan-panel" role="tabpanel" aria-labelledby="study-plan-tab" className="mt-8"><div className="max-w-4xl"><h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t('sat.study.title')}</h2><div role="status" className="mt-7 rounded-2xl border border-amber-200 bg-amber-50 p-5"><p className="leading-7 text-amber-950">{t('sat.study.dateUnavailable')}</p><button type="button" onClick={() => onDateChange('')} className="mt-4 rounded-full bg-indigo-700 px-5 py-3 text-sm font-semibold text-white">{t('sat.study.continueFlexible')}</button></div></div></section>
  }

  return (
    <section id="study-plan-panel" role="tabpanel" aria-labelledby="study-plan-tab" className="mt-8">
      <div className="max-w-4xl">
        <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t('sat.study.title')}</h2>
        <p className="mt-3 max-w-3xl leading-7 text-slate-600">{t('sat.study.instructions')}</p>

        <div className="mt-7 rounded-3xl border border-slate-200 bg-white p-5 sm:p-7">
          <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <label className="block text-sm font-semibold text-slate-700">{t('sat.study.date')}<span className="ml-2 font-normal text-slate-500">{t('sat.optional')}</span>
              <input type="date" value={testDate} onChange={(event) => onDateChange(event.target.value)} className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-normal" aria-describedby="sat-date-help" />
              <span id="sat-date-help" className="mt-2 block font-normal text-slate-500">{t('sat.study.dateHelp')}</span>
            </label>
            <button type="button" aria-pressed={!testDate} onClick={() => onDateChange('')} className={`rounded-full border px-5 py-3 text-sm font-semibold transition ${!testDate ? 'border-indigo-700 bg-indigo-50 text-indigo-900' : 'border-slate-300 text-slate-700 hover:border-indigo-300'}`}>{t('sat.study.unknownDate')}</button>
          </div>
        </div>

        {dateNeedsAction ? <div className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-5" role="status"><h3 className="text-xl font-semibold">{planText.title}</h3><p className="mt-2 text-sm leading-6 text-amber-950">{planText.description}</p><button type="button" onClick={() => onDateChange('')} className="mt-4 rounded-full bg-indigo-700 px-5 py-3 text-sm font-semibold text-white">{t('sat.study.continueFlexible')}</button></div> : (
          <div className="mt-8">
            {plan.type !== 'general' && <p className="mb-4 inline-flex rounded-full bg-indigo-50 px-4 py-2 text-sm font-semibold text-indigo-900">{plan.daysRemaining === 0 ? t('sat.study.today') : t(plan.daysRemaining === 1 ? 'sat.study.remaining.one' : 'sat.study.remaining', { days: plan.daysRemaining })}<span className="ml-2 font-normal">· {formatDateOnly(testDate, language)}</span></p>}
            {plan.type === 'general' && <p className="mb-4 inline-flex rounded-full bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-950">{t('sat.study.flexible')}</p>}
            <h3 className="text-2xl font-semibold">{planText.title}</h3>
            <p className="mt-2 max-w-3xl leading-7 text-slate-600">{planText.description}</p>
            <ol className="mt-6 grid gap-3">
              {steps.map(([period, task], index) => <li key={period} className="flex gap-4 rounded-2xl border border-slate-200 bg-white p-5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-400 text-sm font-bold text-slate-900">{plan.type === 'general' ? index + 1 : '✓'}</span><div><h4 className="text-lg font-semibold">{period}</h4><p className="mt-1 leading-7 text-slate-600">{task}</p></div></li>)}
            </ol>
            <div className="mt-6 rounded-2xl bg-slate-100 p-5">
              <h4 className="font-semibold">{t('sat.study.resources')}</h4>
              <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                {guide.resources.map((resource, index) => <a key={resource.name} className="font-semibold text-indigo-700 underline underline-offset-4" href={['https://www.khanacademy.org/test-prep/digital-sat', 'https://bluebook.collegeboard.org/students', 'https://satsuite.collegeboard.org/sat/what-to-bring-do'][index]} target="_blank" rel="noreferrer"><span>{resource.name}</span><span className="mt-1 block font-normal text-slate-600">{resource.description}</span></a>)}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

function CountdownPanel({ testDate, plan, onSetDate, t, language }) {
  return (
    <section id="countdown-panel" role="tabpanel" aria-labelledby="countdown-tab" className="mt-8 max-w-3xl rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-amber-600">{t('sat.countdown.eyebrow')}</p>
      {!testDate && <><h2 className="mt-3 text-3xl font-semibold">{t('sat.countdown.optionalTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('sat.countdown.optionalText')}</p></>}
      {testDate && plan.type === 'invalid' && <><h2 className="mt-3 text-3xl font-semibold">{t('sat.countdown.invalidTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('sat.countdown.invalidText')}</p></>}
      {testDate && plan.type === 'past' && <><h2 className="mt-3 text-3xl font-semibold">{t('sat.countdown.pastTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('sat.countdown.pastText')}</p></>}
      {testDate && plan.daysRemaining === 0 && <><h2 className="mt-3 text-3xl font-semibold">{t('sat.countdown.todayTitle')}</h2><p className="mt-3 leading-7 text-slate-600">{t('sat.countdown.todayText')}</p></>}
      {testDate && plan.daysRemaining > 0 && <><p className="mt-4 font-serif text-6xl text-indigo-800">{new Intl.NumberFormat(language).format(plan.daysRemaining)}</p><h2 className="mt-1 text-2xl font-semibold">{t(plan.daysRemaining === 1 ? 'sat.countdown.dayToGo' : 'sat.countdown.daysToGo', { days: new Intl.NumberFormat(language).format(plan.daysRemaining) })}</h2><p className="mt-2 text-slate-600">{t('sat.countdown.date', { date: formatDateOnly(testDate, language) })}</p></>}
      <button type="button" onClick={onSetDate} className="mt-6 rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white">{t(testDate ? 'sat.countdown.editDate' : 'sat.countdown.addDate')}</button>
    </section>
  )
}

export { SatPracticePage }
