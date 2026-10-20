const DAY_MS = 24 * 60 * 60 * 1000

function parseDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const dayNumber = Date.UTC(year, month - 1, day)
  const parsed = new Date(dayNumber)
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null
  return { year, month, day, dayNumber }
}

function localCalendarDay(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

function getDaysRemaining(dateValue, today = new Date()) {
  const target = parseDateOnly(dateValue)
  if (!target || !(today instanceof Date) || Number.isNaN(today.getTime())) return null
  return Math.round((target.dayNumber - localCalendarDay(today)) / DAY_MS)
}

function buildStudyPlan(dateValue = '', today = new Date()) {
  if (!dateValue) {
    return {
      type: 'general',
      title: '', description: '',
      steps: [
        ['Weeks 1–2', 'Take a full free practice test in the Bluebook app. Review the results and identify your weakest topics.'],
        ['Weeks 3–5', 'Study 45–60 minutes a day with Khan Academy’s free SAT course, focusing on the topics you found difficult.'],
        ['Weeks 6–7', 'Take one timed practice test each week. Review every mistake and write down why the correct answer works.'],
        ['Week 8', 'Do light review, get enough rest, and check your test-center and identification requirements with College Board.'],
      ],
    }
  }

  const daysRemaining = getDaysRemaining(dateValue, today)
  if (daysRemaining === null) {
    return { type: 'invalid' }
  }
  if (daysRemaining < 0) {
    return { type: 'past', daysRemaining }
  }
  if (daysRemaining === 0) {
    return {
      type: 'today', daysRemaining,
      title: '', description: '',
      steps: [
        ['Confirm your plan', 'Check your registration and test-center details using your official College Board account.'],
        ['Check requirements', 'Review College Board’s current identification and test-day requirements.'],
        ['Get ready', 'Gather only the items allowed for your test and give yourself time to travel.'],
        ['Take a breath', 'Eat and rest as you normally would, read each question carefully, and move steadily through the test.'],
      ],
    }
  }
  if (daysRemaining <= 7) {
    return {
      type: 'final-week', daysRemaining,
      title: '', description: '',
      steps: [
        ['Review what you know', 'Spend 20–40 minutes revisiting your mistake log and a few familiar weak topics. Stop before you feel worn out.'],
        ['Practice lightly', 'If it feels useful, complete one short timed section early in the week and review the questions you missed.'],
        ['Check the details', 'Confirm your test-center plan and current identification requirements with College Board.'],
        ['Rest', 'The day before, keep review light, prepare permitted items, and prioritize sleep.'],
      ],
    }
  }
  if (daysRemaining <= 28) {
    const weeks = Math.ceil(daysRemaining / 7)
    const steps = Array.from({ length: weeks }, (_, index) => {
      const week = index + 1
      const label = `Week ${week}${weeks > 1 ? ` of ${weeks}` : ''}`
      if (week === 1) return [label, 'first']
      if (week === weeks) return [label, 'last']
      return [label, 'middle']
    })
    return {
      type: 'focused', daysRemaining, weeks,
      title: '', description: '',
      steps,
    }
  }

  if (daysRemaining <= 56) {
    const weeks = Math.ceil(daysRemaining / 7)
    const steps = Array.from({ length: weeks }, (_, index) => {
      const week = index + 1
      const label = `Week ${week} of ${weeks}`
      if (week === 1) return [label, 'first']
      if (week === weeks) return [label, 'last']
      if (week >= weeks - 1) return [label, 'nearLast']
      return [label, 'middle']
    })
    return {
      type: 'compressed', daysRemaining, weeks,
      title: '', description: '',
      steps,
    }
  }

  return {
    type: 'eight-week', daysRemaining,
    title: '', description: '',
    steps: [
      ['Weeks 1–2 · Diagnose', 'Take a full free practice test in Bluebook. Review the results and list the topics that need the most attention.'],
      ['Weeks 3–4 · Learn', 'Study priority skills in 45–60 minute sessions, five days a week. Use Khan Academy lessons and practice for your weak topics.'],
      ['Weeks 5–6 · Practice', 'Take one timed practice test each week. Review missed and guessed questions, and note the reason for each mistake.'],
      ['Week 7 · Refine', 'Revisit patterns in your mistake log. Practice the two or three skills that still feel least comfortable.'],
      ['Week 8 · Prepare', 'Take one final timed test early in the week, then switch to light review, rest, and checking test-day requirements.'],
    ],
  }
}

function formatDateOnly(value, locale) {
  const parsed = parseDateOnly(value)
  if (!parsed) return ''
  return new Intl.DateTimeFormat(locale || undefined, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(parsed.dayNumber))
}

export { buildStudyPlan, formatDateOnly, getDaysRemaining, parseDateOnly }
