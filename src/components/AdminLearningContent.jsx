import { useId, useMemo, useRef, useState } from 'react'
import { apiRequest } from '../lib/api'
import { useLanguage } from '../context/LanguageContext'
import { focusContentForm } from '../lib/contentFormNavigation'
import { clearFieldValidation, getFieldErrorProps, mapApiFieldErrors } from '../lib/formValidation'
import { FieldError } from './FieldError'

const locales = ['en', 'am', 'fr', 'es', 'ar']
const letters = ['A', 'B', 'C', 'D']
const blankEssayLocale = () => ({ title: '', topic: '', essay: [''], analysis: { centralIdea: '', structure: '', details: '', reflection: '' }, lessons: [''], limitation: '' })
const blankQuestionForm = () => ({ question_id: '', subject: 'reading-writing', status: 'draft', correct_option: null, category_by_locale: Object.fromEntries(locales.map((locale) => [locale, ''])), question_by_locale: Object.fromEntries(locales.map((locale) => [locale, ''])), choices_by_locale: Object.fromEntries(locales.map((locale) => [locale, Object.fromEntries(letters.map((letter) => [letter, '']))])), explanation_by_locale: Object.fromEntries(locales.map((locale) => [locale, ''])) })
const toLines = (values) => Array.isArray(values) ? values.join('\n\n') : ''
const parseParagraphs = (value) => value.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean)

function AdminLearningContent({ type, essays, questions, onReload, loading, loadError }) {
  const { t } = useLanguage()
  const [locale, setLocale] = useState('en')
  const [status, setStatus] = useState('all')
  const [section, setSection] = useState('all')
  const [search, setSearch] = useState('')
  const [essayId, setEssayId] = useState(null)
  const [essaySort, setEssaySort] = useState(0)
  const [essayForm, setEssayForm] = useState(Object.fromEntries(locales.map((item) => [item, blankEssayLocale()])))
  const [questionForm, setQuestionForm] = useState(blankQuestionForm)
  const [editingQuestion, setEditingQuestion] = useState(false)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const formRef = useRef(null)
  const isEssay = type === 'essay-content'
  const focusForm = () => focusContentForm(formRef.current)

  const items = useMemo(() => {
    const source = isEssay ? essays : questions
    const query = search.trim().toLocaleLowerCase()
    return source.filter((item) => (status === 'all' || item.status === status)
      && (isEssay || section === 'all' || item.subject === section)
      && (!query || JSON.stringify(item).toLocaleLowerCase().includes(query)))
  }, [essays, questions, isEssay, status, section, search])

  const resetEssay = () => { setEssayId(null); setEssaySort((essays.at(-1)?.sort_order ?? -1) + 1); setEssayForm(Object.fromEntries(locales.map((item) => [item, blankEssayLocale()]))); setPreview(false); setMessage(''); setError(''); setFieldErrors({}) }
  const startEssay = (row) => { setEssayId(row.id); setEssaySort(row.sort_order); setEssayForm(Object.fromEntries(locales.map((item) => [item, row.content_by_locale?.[item] ?? blankEssayLocale()]))); setPreview(false); setMessage(''); setError(''); setFieldErrors({}); focusForm() }
  const startNewContent = () => {
    if (isEssay) resetEssay()
    else {
      setQuestionForm(blankQuestionForm())
      setEditingQuestion(false)
      setMessage('')
      setError('')
      setFieldErrors({})
    }
    focusForm()
  }
  const updateEssay = (field, value) => {
    setEssayForm((current) => ({ ...current, [locale]: { ...current[locale], [field]: value } }))
    setFieldErrors((current) => clearFieldValidation(current, field))
    setError('')
  }
  const updateAnalysis = (field, value) => {
    setEssayForm((current) => ({ ...current, [locale]: { ...current[locale], analysis: { ...current[locale].analysis, [field]: value } } }))
    setFieldErrors((current) => clearFieldValidation(current, field))
    setError('')
  }
  const applyValidationError = (saveError, fieldMap) => {
    const knownFields = Object.values(fieldMap)
    const validation = mapApiFieldErrors(saveError, knownFields, fieldMap)
    setFieldErrors(validation.fieldErrors)
    setError(validation.formErrors.length
      ? validation.formErrors.join(' ')
      : (saveError.fieldErrors?.length ? '' : saveError.message || t('cms.saveError')))
  }
  const essayPayload = () => Object.fromEntries(locales.map((item) => {
    const content = essayForm[item]
    return [item, { ...content, title: content.title.trim(), topic: content.topic.trim(), essay: parseParagraphs(toLines(content.essay)), lessons: (Array.isArray(content.lessons) ? content.lessons : []).map((line) => line.trim()).filter(Boolean), limitation: content.limitation.trim(), analysis: Object.fromEntries(Object.entries(content.analysis).map(([key, value]) => [key, value.trim()])) }]
  }))

  const saveEssay = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setMessage(''); setError(''); setFieldErrors({})
    const content = essayPayload()
    const title = content.en.title
    const id = essayId || title.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100)
    if (!id || locales.some((item) => !content[item].title || !content[item].topic || !content[item].essay.length || Object.values(content[item].analysis).some((value) => !value) || !content[item].lessons.length || !content[item].limitation)) {
      setError(t('cms.essayValidation')); setBusy(false); return
    }
    try {
      const nextStatus = event.nativeEvent.submitter?.value || 'draft'
      const { essay } = essayId
        ? await apiRequest(`/api/essays/${encodeURIComponent(essayId)}`, {
            method: 'PATCH',
            body: { content_by_locale: content, status: nextStatus, sort_order: essaySort },
          })
        : await apiRequest('/api/essays', {
            method: 'POST',
            body: { id, content_by_locale: content, status: nextStatus, sort_order: essaySort },
          })
      setMessage(t('cms.saveSuccess')); setEssayId(essay.id); await onReload()
    } catch (saveError) {
      applyValidationError(saveError, Object.fromEntries([
        [`content_by_locale.${locale}.title`, 'title'],
        [`content_by_locale.${locale}.topic`, 'topic'],
        [`content_by_locale.${locale}.essay`, 'essay'],
        ...['centralIdea', 'structure', 'details', 'reflection'].map((field) => [`content_by_locale.${locale}.analysis.${field}`, field]),
        [`content_by_locale.${locale}.lessons`, 'lessons'],
        [`content_by_locale.${locale}.limitation`, 'limitation'],
        ['sort_order', 'sort_order'],
      ]))
    } finally {
      setBusy(false)
    }
  }

  const deleteEssay = async (id) => {
    if (!window.confirm(t('cms.deleteEssayConfirm'))) return
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await apiRequest(`/api/essays/${encodeURIComponent(id)}`, { method: 'DELETE' })
      resetEssay(); setMessage(t('cms.saveSuccess')); await onReload()
    } catch (deleteError) {
      setError(deleteError.message || t('cms.saveError'))
    } finally {
      setBusy(false)
    }
  }

  const startQuestion = (row) => {
    setQuestionForm({
      question_id: row.question_id,
      subject: row.subject,
      status: row.status,
      correct_option: row.correct_option ?? row.question_key?.correct_option ?? null,
      category_by_locale: row.category_by_locale,
      question_by_locale: row.question_by_locale,
      choices_by_locale: row.choices_by_locale,
      explanation_by_locale: row.explanation_by_locale ?? row.question_key?.explanation_by_locale ?? {},
    })
    setEditingQuestion(true)
    setPreview(false)
    setMessage('')
    setError('')
    setFieldErrors({})
    focusForm()
  }
  const updateQuestionLocale = (collection, field, value) => {
    setQuestionForm((current) => ({ ...current, [collection]: { ...current[collection], [locale]: collection === 'choices_by_locale' ? { ...current[collection][locale], [field]: value } : value } }))
    setError('')
    setFieldErrors((current) => {
      if (collection === 'choices_by_locale') return Object.fromEntries(Object.entries(current).filter(([key]) => !/^choice[A-D]$/u.test(key)))
      const fieldName = {
        category_by_locale: 'category',
        question_by_locale: 'prompt',
        explanation_by_locale: 'explanation',
      }[collection]
      return fieldName ? clearFieldValidation(current, fieldName) : current
    })
  }
  const saveQuestion = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setMessage(''); setError(''); setFieldErrors({})
    if (!letters.includes(questionForm.correct_option)) { setError(t('cms.correctAnswerRequired')); setBusy(false); return }
    const complete = locales.every((item) => questionForm.category_by_locale[item]?.trim() && questionForm.question_by_locale[item]?.trim() && letters.every((letter) => questionForm.choices_by_locale[item]?.[letter]?.trim()) && questionForm.explanation_by_locale[item]?.trim())
    if (!complete) { setError(t('cms.questionValidation')); setBusy(false); return }
    try {
      const nextStatus = event.nativeEvent.submitter?.value || 'draft'
      const body = {
        question_id: questionForm.question_id || null,
        subject: questionForm.subject,
        category_by_locale: questionForm.category_by_locale,
        question_by_locale: questionForm.question_by_locale,
        choices_by_locale: questionForm.choices_by_locale,
        explanation_by_locale: questionForm.explanation_by_locale,
        correct_option: questionForm.correct_option,
        status: nextStatus,
      }
      const { question_id: savedQuestionId } = editingQuestion
        ? await apiRequest(`/api/learning/admin/questions/${encodeURIComponent(questionForm.question_id)}`, { method: 'PUT', body })
        : await apiRequest('/api/learning/admin/questions', { method: 'POST', body })
      setMessage(t('cms.saveSuccess')); setQuestionForm((current) => ({ ...current, question_id: savedQuestionId, status: nextStatus })); setEditingQuestion(true); await onReload()
    } catch (saveError) {
      const questionFieldMap = Object.fromEntries([
        [`category_by_locale.${locale}`, 'category'],
        [`question_by_locale.${locale}`, 'prompt'],
        [`explanation_by_locale.${locale}`, 'explanation'],
        ...letters.map((letter) => [`choices_by_locale.${locale}.${letter}`, `choice${letter}`]),
        ['correct_option', 'correct_option'],
      ])
      applyValidationError(saveError, questionFieldMap)
    } finally {
      setBusy(false)
    }
  }

  const archiveQuestion = async (id) => {
    if (!window.confirm(t('cms.archiveQuestionConfirm'))) return
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await apiRequest(`/api/learning/admin/questions/${encodeURIComponent(id)}/archive`, { method: 'POST' })
      setMessage(t('cms.saveSuccess')); await onReload()
    } catch (archiveError) {
      setError(archiveError.message || t('cms.saveError'))
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-6">
    <section className="rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm sm:p-7">
      <div className="flex flex-col gap-3 border-b border-[var(--color-border)] pb-4 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-2xl font-semibold">{t(isEssay ? 'admin.content.essays' : 'admin.content.questions')}</h2><p className="mt-1 text-sm text-slate-500">{t('admin.view.count', { count: items.length })}</p></div><button type="button" onClick={startNewContent} className="w-fit rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t(isEssay ? 'cms.addEssay' : 'cms.addQuestion')}</button></div>
      {loading && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-600">{t('cms.loading')}</p>}
      {loadError && <div role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><p>{t('cms.loadError')}</p><button type="button" onClick={onReload} disabled={loading} className="mt-3 rounded-full border border-amber-700 px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800 disabled:opacity-60">{t(loading ? 'cms.loading' : 'cms.retry')}</button></div>}
      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><label className="text-sm font-semibold">{t('cms.search')}<input value={search} onChange={(event) => setSearch(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal" /></label><label className="text-sm font-semibold">{t('cms.statusFilter')}<select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal"><option value="all">{t('cms.all')}</option>{['draft', 'published', 'archived'].map((value) => <option key={value} value={value}>{t(`cms.${value}`)}</option>)}</select></label>{!isEssay && <label className="text-sm font-semibold">{t('cms.sectionFilter')}<select value={section} onChange={(event) => setSection(event.target.value)} className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3 font-normal"><option value="all">{t('cms.allSections')}</option><option value="reading-writing">{t('cms.readingWriting')}</option><option value="math">{t('cms.math')}</option></select></label>}</div>
      <div className="mt-5 space-y-3">{!loading && !loadError && items.length === 0 ? <p className="rounded-2xl bg-[var(--color-canvas)] p-4 text-sm text-slate-600">{t((isEssay ? essays : questions).length ? (isEssay ? 'cms.noEssays' : 'cms.noQuestions') : (isEssay ? 'cms.emptyEssay' : 'cms.emptyQuestions'))}</p> : items.map((item) => <article key={isEssay ? item.id : item.question_id} className="flex flex-col gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><h3 className="font-semibold">{isEssay ? item.content_by_locale?.[locale]?.title ?? item.content_by_locale?.en?.title : item.question_by_locale?.[locale] ?? item.question_by_locale?.en}</h3><p className="mt-1 text-sm text-slate-600">{isEssay ? item.id : `${t(item.subject === 'math' ? 'cms.math' : 'cms.readingWriting')} · ${item.question_id}`} · {t(`cms.${item.status}`)}</p></div><div className="flex flex-wrap gap-2"><button type="button" onClick={() => isEssay ? startEssay(item) : startQuestion(item)} className="rounded-full border border-[var(--color-border-strong)] bg-white px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('admin.edit')}</button>{isEssay ? <button type="button" onClick={() => deleteEssay(item.id)} disabled={busy} className="rounded-full border border-rose-300 bg-white px-4 py-2 text-sm font-semibold text-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-800 disabled:opacity-60">{t('cms.deleteEssay')}</button> : item.status !== 'archived' && <button type="button" onClick={() => archiveQuestion(item.question_id)} disabled={busy} className="rounded-full border border-amber-300 bg-white px-4 py-2 text-sm font-semibold text-amber-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800 disabled:opacity-60">{t('cms.archiveQuestion')}</button>}</div></article>)}</div>
      {!isEssay && <div className="mt-5 flex justify-end"><button type="button" onClick={startNewContent} className="rounded-full border border-[var(--color-border-strong)] bg-white px-5 py-3 font-semibold text-[var(--color-forest)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">{t('cms.addQuestion')}</button></div>}
    </section>

    {isEssay ? <section ref={formRef} id="content-creation-form" tabIndex={-1} aria-labelledby="content-creation-heading" className="scroll-mt-32 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-forest)] sm:p-7"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="content-creation-heading" className="text-2xl font-semibold">{t(essayId ? 'cms.editEssay' : 'cms.newEssay')}</h2><label className="text-sm font-semibold">{t('cms.language')}<select value={locale} onChange={(event) => { setLocale(event.target.value); setFieldErrors({}); setError('') }} className="ms-2 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2">{locales.map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label></div>
      {busy && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-600">{t('cms.saving')}</p>}
      <form onSubmit={saveEssay} className="mt-5 grid gap-4 md:grid-cols-2">
        <Field label={t('cms.essayTitle')} fieldName="title" error={fieldErrors.title} value={essayForm[locale].title} onChange={(value) => updateEssay('title', value)} />
        <Field label={t('cms.topic')} fieldName="topic" error={fieldErrors.topic} value={essayForm[locale].topic} onChange={(value) => updateEssay('topic', value)} />
        <Field label={`${t('cms.essayBody')} · ${t('cms.essayBodyHint')}`} fieldName="essay" error={fieldErrors.essay} multiline value={toLines(essayForm[locale].essay)} onChange={(value) => updateEssay('essay', value)} />
        <div><p className="mb-2 font-semibold">{t('cms.analysis')}</p>{[['centralIdea','centralIdea'],['structure','structure'],['details','details'],['reflection','reflection']].map(([name,key]) => <Field key={name} fieldName={name} error={fieldErrors[name]} label={t(`cms.${key}`)} value={essayForm[locale].analysis?.[name] ?? ''} onChange={(value) => updateAnalysis(name, value)} />)}</div>
        <Field label={`${t('cms.lessons')} · ${t('cms.lessonsHint')}`} fieldName="lessons" error={fieldErrors.lessons} multiline value={toLines(essayForm[locale].lessons)} onChange={(value) => updateEssay('lessons', value.split('\n'))} />
        <Field label={t('cms.limitation')} fieldName="limitation" error={fieldErrors.limitation} multiline value={essayForm[locale].limitation} onChange={(value) => updateEssay('limitation', value)} />
        <Field label={t('cms.order')} fieldName="sort_order" error={fieldErrors.sort_order} value={essaySort} onChange={(value) => setEssaySort(Number(value))} />
        <div className="flex flex-wrap items-center gap-3 md:col-span-2"><button disabled={busy} name="status" value="draft" className="rounded-full border border-[var(--color-border-strong)] px-5 py-3 font-semibold">{t('cms.saveDraft')}</button><button disabled={busy} name="status" value="published" className="rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white">{t('cms.publish')}</button><button type="button" onClick={() => setPreview((value) => !value)} className="rounded-full border border-[var(--color-border-strong)] px-5 py-3 font-semibold">{t(preview ? 'cms.hidePreview' : 'cms.preview')}</button></div>
      </form>
      {preview && <ContentPreview title={essayForm[locale].title} body={essayForm[locale].essay} previewLabel={t('cms.studentPreview')} />}{message && <p role="status" className="mt-4 text-sm text-emerald-800">{message}</p>}{error && <p role="alert" className="mt-4 text-sm text-rose-800">{error}</p>}</section>
      : <section ref={formRef} id="content-creation-form" tabIndex={-1} aria-labelledby="content-creation-heading" className="scroll-mt-32 rounded-3xl border border-[var(--color-border)] bg-white p-5 shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-forest)] sm:p-7"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="content-creation-heading" className="text-2xl font-semibold">{t(editingQuestion ? 'cms.editQuestion' : 'cms.addQuestion')}</h2><label className="text-sm font-semibold">{t('cms.language')}<select value={locale} onChange={(event) => { setLocale(event.target.value); setFieldErrors({}); setError('') }} className="ms-2 rounded-xl border border-[var(--color-border-strong)] bg-white px-3 py-2">{locales.map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label></div>
      {busy && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-600">{t('cms.saving')}</p>}
      <form onSubmit={saveQuestion} className="mt-5 grid gap-4 md:grid-cols-2">
        <Field label={`${t('cms.section')} · ID`} value={`${t(questionForm.subject === 'math' ? 'cms.math' : 'cms.readingWriting')} · ${questionForm.question_id || t('cms.addQuestion')}`} readOnly />
        <label className="text-sm font-semibold">{t('cms.section')}<select value={questionForm.subject} disabled={editingQuestion} onChange={(event) => setQuestionForm((current) => ({ ...current, subject: event.target.value }))} className="mt-2 w-full rounded-xl border border-[var(--color-border-strong)] bg-white px-4 py-3"><option value="reading-writing">{t('cms.readingWriting')}</option><option value="math">{t('cms.math')}</option></select></label>
        <Field fieldName="category" error={fieldErrors.category} label={t('cms.category')} value={questionForm.category_by_locale[locale]} onChange={(value) => updateQuestionLocale('category_by_locale', null, value)} />
        <Field fieldName="prompt" error={fieldErrors.prompt} label={t('cms.prompt')} multiline value={questionForm.question_by_locale[locale]} onChange={(value) => updateQuestionLocale('question_by_locale', null, value)} />
        <div className="grid gap-3 sm:grid-cols-2 md:col-span-2"><p className="font-semibold sm:col-span-2">{t('cms.choices')}</p>{letters.map((letter) => <Field key={letter} fieldName={`choice${letter}`} error={fieldErrors[`choice${letter}`]} label={t(`cms.choice${letter}`)} value={questionForm.choices_by_locale[locale][letter]} onChange={(value) => updateQuestionLocale('choices_by_locale', letter, value)} />)}</div>
        <Field fieldName="explanation" error={fieldErrors.explanation} label={t('cms.explanation')} multiline value={questionForm.explanation_by_locale[locale]} onChange={(value) => updateQuestionLocale('explanation_by_locale', null, value)} />
        <label className="text-sm font-semibold">{t('cms.correctAnswer')}<select value={letters.includes(questionForm.correct_option) ? questionForm.correct_option : ''} aria-invalid={!letters.includes(questionForm.correct_option) || Boolean(fieldErrors.correct_option)} aria-describedby={!letters.includes(questionForm.correct_option) || fieldErrors.correct_option ? 'correct-answer-validation' : undefined} onChange={(event) => { setQuestionForm((current) => ({ ...current, correct_option: event.target.value || null })); setFieldErrors((current) => clearFieldValidation(current, 'correct_option')) }} className={`mt-2 w-full rounded-xl border bg-white px-4 py-3 ${fieldErrors.correct_option ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`}><option value="" disabled>{t('cms.correctAnswerRequired')}</option>{letters.map((letter) => <option key={letter} value={letter}>{letter}. {questionForm.choices_by_locale[locale][letter]}</option>)}</select></label>
        {(!letters.includes(questionForm.correct_option) || fieldErrors.correct_option) && <p id="correct-answer-validation" role="alert" className="text-sm text-rose-800 md:col-span-2">{fieldErrors.correct_option || t('cms.correctAnswerRequired')}</p>}
        <div className="flex flex-wrap gap-3 md:col-span-2"><button disabled={busy || !letters.includes(questionForm.correct_option)} name="status" value="draft" className="rounded-full border border-[var(--color-border-strong)] px-5 py-3 font-semibold disabled:opacity-60">{t('cms.saveDraft')}</button><button disabled={busy || !letters.includes(questionForm.correct_option)} name="status" value="published" className="rounded-full bg-[var(--color-forest)] px-5 py-3 font-semibold text-white disabled:opacity-60">{t('cms.publish')}</button><button type="button" onClick={() => setPreview((value) => !value)} className="rounded-full border border-[var(--color-border-strong)] px-5 py-3 font-semibold">{t(preview ? 'cms.hidePreview' : 'cms.preview')}</button></div>
      </form>
      {preview && <ContentPreview title={questionForm.question_by_locale[locale]} body={questionForm.choices_by_locale[locale]} previewLabel={t('cms.studentPreview')} />}{message && <p role="status" className="mt-4 text-sm text-emerald-800">{message}</p>}{error && <p role="alert" className="mt-4 text-sm text-rose-800">{error}</p>}</section>}
  </div>
}

function Field({ label, value, onChange, fieldName, error, multiline = false, readOnly = false }) {
  const inputId = useId()
  const className = `mt-2 w-full rounded-xl border bg-white px-4 py-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)] ${error ? 'border-rose-600' : 'border-[var(--color-border-strong)]'}`
  return <div className="block text-sm font-semibold text-slate-700"><label htmlFor={inputId}>{label}</label>{multiline ? <textarea id={inputId} value={value ?? ''} readOnly={readOnly} onChange={(event) => onChange?.(event.target.value)} {...getFieldErrorProps(inputId, error)} className={`${className} min-h-28`} /> : <input id={inputId} value={value ?? ''} readOnly={readOnly} onChange={(event) => onChange?.(event.target.value)} {...getFieldErrorProps(inputId, error)} className={className} />}<FieldError id={inputId} error={error} /></div>
}

function ContentPreview({ title, body, previewLabel }) {
  return <aside className="mt-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-5" aria-label={previewLabel}><h3 className="font-semibold">{title}</h3>{Array.isArray(body) ? <div className="mt-3 space-y-3">{body.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div> : body && <div className="mt-3 space-y-2">{Object.entries(body).map(([label, text]) => <p key={label}><strong>{label}.</strong> {text}</p>)}</div>}</aside>
}

export { AdminLearningContent }
