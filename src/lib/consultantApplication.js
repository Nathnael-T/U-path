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

function validateConsultantApplication(form, subjectIds, schedule) {
  if (!form.fullName.trim() || !form.email.trim() || !form.phoneNumber.trim()
    || !form.grade.trim() || !form.personalEssay.trim()) {
    return 'consultant.validationRequired'
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(form.email.trim())) return 'consultant.validationEmail'
  const phoneDigits = form.phoneNumber.replace(/\D/gu, '')
  if (!/^[+()\d\s.-]{7,40}$/u.test(form.phoneNumber.trim()) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    return 'consultant.validationPhone'
  }
  const age = Number(form.age)
  if (!Number.isInteger(age) || age < 18 || age > 120) return 'consultant.validationAge'
  if (!subjectIds.length) return 'consultant.validationSubjects'
  if (!schedule.days.length) return 'consultant.validationDays'
  if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(schedule.startsLocal)
    || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(schedule.endsLocal)
    || schedule.startsLocal >= schedule.endsLocal) return 'consultant.validationHours'
  if (!isValidTimeZone(schedule.timeZone)) return 'consultant.validationTimeZone'
  const essayWords = form.personalEssay.trim().split(/\s+/u).length
  if (essayWords > 400) return 'consultant.validationEssay'
  return ''
}

export { buildPreferredSchedule, isValidTimeZone, validateConsultantApplication }
