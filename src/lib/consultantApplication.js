function isValidTimeZone(timeZone) {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format()
    return true
  } catch {
    return false
  }
}

function buildPreferredSchedule(days, startsLocal, endsLocal, timeZone) {
  return [...days].sort((left, right) => left - right).map((isoWeekday) => ({
    iso_weekday: isoWeekday,
    starts_local: startsLocal,
    ends_local: endsLocal,
    time_zone: timeZone,
  }))
}

function validateConsultantApplicationFields(form, subjectIds, schedule) {
  const errors = {}
  if (!form || typeof form !== 'object' || Array.isArray(form)) {
    return { form: 'consultant.validationRequired' }
  }
  const requiredFields = ['fullName', 'email', 'phoneNumber', 'grade', 'personalEssay']
  for (const field of requiredFields) {
    if (typeof form[field] !== 'string' || !form[field].trim()) errors[field] = 'consultant.validationRequired'
  }
  if (typeof form.email === 'string' && form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(form.email.trim())) {
    errors.email = 'consultant.validationEmail'
  }
  if (typeof form.phoneNumber === 'string' && form.phoneNumber.trim()) {
    const phoneDigits = form.phoneNumber.replace(/\D/gu, '')
    if (!/^[+()\d\s.-]{7,40}$/u.test(form.phoneNumber.trim()) || phoneDigits.length < 7 || phoneDigits.length > 15) {
      errors.phoneNumber = 'consultant.validationPhone'
    }
  }
  const age = typeof form.age === 'string' || typeof form.age === 'number' ? Number(form.age) : Number.NaN
  if (!Number.isInteger(age) || age < 18 || age > 120) errors.age = 'consultant.validationAge'
  if (!Array.isArray(subjectIds) || !subjectIds.length) errors.subjects = 'consultant.validationSubjects'
  if (!schedule || typeof schedule !== 'object' || !Array.isArray(schedule.days) || !schedule.days.length) {
    errors.workingDays = 'consultant.validationDays'
  }
  if (!schedule || typeof schedule !== 'object'
    || typeof schedule.startsLocal !== 'string'
    || typeof schedule.endsLocal !== 'string'
    || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(schedule.startsLocal || '')
    || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(schedule.endsLocal || '')
    || schedule.startsLocal >= schedule.endsLocal) {
    errors.startsLocal = 'consultant.validationHours'
    errors.endsLocal = 'consultant.validationHours'
  }
  if (typeof schedule?.timeZone !== 'string' || !isValidTimeZone(schedule.timeZone)) errors.timeZone = 'consultant.validationTimeZone'
  if (typeof form.personalEssay === 'string' && form.personalEssay.trim()) {
    const essayWords = form.personalEssay.trim().split(/\s+/u).length
    if (essayWords > 400) errors.personalEssay = 'consultant.validationEssay'
  }
  return errors
}

function validateConsultantApplication(form, subjectIds, schedule) {
  return Object.values(validateConsultantApplicationFields(form, subjectIds, schedule))[0] || ''
}

export { buildPreferredSchedule, isValidTimeZone, validateConsultantApplication, validateConsultantApplicationFields }
