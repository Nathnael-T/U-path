import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { satQuestions, subjectLabels } from '../data/satQuestions'

function SatPracticePage() {
  const { user } = useAuth()
  const [subject, setSubject] = useState('reading-writing')
  const [currentIndex, setCurrentIndex] = useState(0)
  const [answers, setAnswers] = useState({})
  const [submitted, setSubmitted] = useState({})
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempts, setAttempts] = useState([])
  const [attemptsError, setAttemptsError] = useState('')
  const questions = useMemo(() => satQuestions.filter((question) => question.subject === subject), [subject])
  const question = questions[currentIndex]
  const isSubmitted = Boolean(submitted[question.id])
  const answeredCount = Object.keys(submitted).length
  const correctCount = Object.values(submitted).filter((isCorrect) => isCorrect).length
  const completed = answeredCount === questions.length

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
        if (loadError) setAttemptsError('Past attempts are unavailable until the practice migration is applied.')
        else setAttempts(data ?? [])
      })

    return () => { active = false }
  }, [user])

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

  const saveAttempt = async (finalAnswers) => {
    if (!user) {
      setMessage('Practice complete. Sign in before starting a new attempt if you want completed attempts saved.')
      return
    }
    if (!supabase) {
      setMessage('Practice complete, but Supabase is not configured, so this attempt was not saved.')
      return
    }

    setSaving(true)
    const answerPayload = questions.map((item) => ({ question_id: item.id, choice: finalAnswers[item.id] }))
    const { error: saveError } = await supabase.rpc('save_practice_attempt', {
      p_subject: subject,
      p_answers: answerPayload,
    })
    setSaving(false)

    if (saveError) {
      setMessage('Practice complete, but this attempt could not be saved. You can keep practicing.')
      return
    }

    setMessage('Practice attempt saved successfully.')
    const { data } = await supabase
      .from('practice_attempts')
      .select('id, subject, answered_count, correct_count, completed_at')
      .order('completed_at', { ascending: false })
    if (data) setAttempts(data)
  }

  const submitAnswer = () => {
    setError('')
    setMessage('')
    const selectedAnswer = answers[question.id]
    if (!selectedAnswer) {
      setError('Choose an answer before submitting.')
      return
    }
    if (isSubmitted) return

    const isCorrect = selectedAnswer === question.correctAnswer
    const nextSubmitted = { ...submitted, [question.id]: isCorrect }
    setSubmitted(nextSubmitted)
    if (Object.keys(nextSubmitted).length === questions.length) saveAttempt(answers)
  }

  const goNext = () => {
    setError('')
    if (!isSubmitted) {
      setError('Submit your answer before moving to the next question.')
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
        <p className="font-semibold uppercase tracking-[0.2em] text-amber-600">Independent practice</p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">SAT Practice</h1>
        <p className="mt-5 text-lg leading-8 text-slate-600">Try original SAT-style questions created for CollegePrep. These are not official College Board questions and results are not an official SAT score or prediction.</p>
      </div>

      <div className="mt-8 flex flex-wrap gap-3" role="group" aria-label="Practice subject">
        {Object.entries(subjectLabels).map(([value, label]) => <button key={value} type="button" onClick={() => selectSubject(value)} className={`rounded-full px-5 py-3 font-semibold transition ${subject === value ? 'bg-indigo-700 text-white' : 'border border-slate-300 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-700'}`}>{label}</button>)}
      </div>

      <section className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="rounded-3xl bg-white p-6 shadow-lg shadow-slate-200 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500"><span>{subjectLabels[subject]} · {question.category}</span><span>Question {currentIndex + 1} of {questions.length}</span></div>
          <div className="mt-4 h-2 rounded-full bg-slate-100" aria-label={`${answeredCount} of ${questions.length} answered`}><div className="h-2 rounded-full bg-amber-400 transition-all" style={{ width: `${(answeredCount / questions.length) * 100}%` }} /></div>
          <h2 className="mt-8 text-xl font-semibold leading-8">{question.question}</h2>
          <fieldset className="mt-6 space-y-3" disabled={isSubmitted}>
            <legend className="sr-only">Choose an answer</legend>
            {Object.entries(question.choices).map(([letter, choice]) => <label key={letter} className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition ${answers[question.id] === letter ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-indigo-300'} ${isSubmitted ? 'cursor-default' : ''}`}><input type="radio" name={question.id} value={letter} checked={answers[question.id] === letter} onChange={() => setAnswers((current) => ({ ...current, [question.id]: letter }))} className="mt-1 h-4 w-4 accent-indigo-700" /><span><strong className="mr-2">{letter}.</strong>{choice}</span></label>)}
          </fieldset>

          {isSubmitted && <div role="status" aria-live="polite" className={`mt-6 rounded-2xl p-4 ${answers[question.id] === question.correctAnswer ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'}`}><p className="font-semibold">{answers[question.id] === question.correctAnswer ? 'Correct' : `Not quite. The correct answer is ${question.correctAnswer}.`}</p><p className="mt-2 text-sm leading-6">{question.explanation}</p></div>}
          {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
          {message && <p role="status" aria-live="polite" className="mt-4 text-sm text-indigo-800">{message}</p>}

          <div className="mt-8 flex flex-wrap justify-between gap-3"><button type="button" onClick={goPrevious} disabled={currentIndex === 0} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Previous</button><div className="flex gap-3"><button type="button" onClick={resetPractice} className="rounded-full border border-slate-300 px-5 py-3 font-semibold text-slate-700">Retry set</button>{!isSubmitted ? <button type="button" onClick={submitAnswer} disabled={saving} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-60">Submit answer</button> : <button type="button" onClick={goNext} disabled={currentIndex === questions.length - 1} className="rounded-full bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-40">Next question</button>}</div></div>
          {completed && <p className="mt-6 border-t border-slate-200 pt-6 text-sm text-slate-600">Set complete: {correctCount} correct out of {questions.length}. This is practice feedback, not an official SAT score.</p>}
        </div>

        <aside className="space-y-6">
          <section className="rounded-3xl bg-indigo-50 p-6 text-indigo-950"><h2 className="font-semibold">Progress</h2><p className="mt-2 text-sm">{answeredCount} of {questions.length} answered · {correctCount} correct</p>{!user && <p className="mt-4 text-sm leading-6">You can practice signed out. Attempts are not saved across sessions.</p>}{user && <p className="mt-4 text-sm leading-6">Completed sets are saved to your account after the final answer.</p>}</section>
          {user && <section className="rounded-3xl bg-white p-6 shadow-lg shadow-slate-200"><h2 className="font-semibold">Past attempts</h2>{attemptsError && <p className="mt-3 text-sm text-amber-800">{attemptsError}</p>}{!attemptsError && attempts.length === 0 && <p className="mt-3 text-sm text-slate-500">No saved attempts yet.</p>}{!attemptsError && attempts.slice(0, 5).map((attempt) => <p key={attempt.id} className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-600"><span className="font-semibold text-slate-800">{subjectLabels[attempt.subject]}</span><br />{attempt.correct_count}/{attempt.answered_count} correct · {new Date(attempt.completed_at).toLocaleDateString()}</p>)}</section>}
          <section className="rounded-3xl border border-slate-200 bg-white p-6"><h2 className="font-semibold">Official preparation</h2><div className="mt-3 space-y-2 text-sm"><a className="block font-semibold text-indigo-700 hover:text-indigo-900" href="https://www.khanacademy.org/test-prep/digital-sat" target="_blank" rel="noreferrer">Khan Academy Digital SAT</a><a className="block font-semibold text-indigo-700 hover:text-indigo-900" href="https://bluebook.collegeboard.org/students" target="_blank" rel="noreferrer">College Board Bluebook</a></div></section>
        </aside>
      </section>
    </main>
  )
}

export { SatPracticePage }
