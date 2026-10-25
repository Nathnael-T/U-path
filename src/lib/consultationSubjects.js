function getConsultationSubjectLabel(subject, translate) {
  const key = `consultationSubject.${subject.id}`
  const translated = translate(key)
  return translated === key ? subject.name : translated
}

export { getConsultationSubjectLabel }
