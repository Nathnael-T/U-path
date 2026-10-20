function isDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(year, month - 1, day)
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function filterOpportunities(opportunities, {
  search = '',
  organization = 'all',
  type = 'all',
  deadline = 'all',
  location = 'all',
  workArrangement = 'all',
  compensation = 'all',
  field = 'all',
  today = localDateKey(new Date()),
} = {}) {
  const normalizedSearch = search.trim().toLocaleLowerCase()
  return opportunities.filter((opportunity) => {
    const matchesSearch = !normalizedSearch || [opportunity.title, opportunity.organization, opportunity.summary, opportunity.eligibility]
      .some((value) => String(value ?? '').toLocaleLowerCase().includes(normalizedSearch))
    const validDeadline = isDateOnly(opportunity.deadline)
    const matchesOrganization = organization === 'all' || opportunity.organization === organization
    const matchesType = type === 'all' || opportunity.opportunity_type === type
    const matchesLocation = location === 'all' || opportunity.location_scope === location
    const matchesWorkArrangement = workArrangement === 'all' || opportunity.work_arrangement === workArrangement
    const matchesCompensation = compensation === 'all' || opportunity.compensation_type === compensation
    const matchesField = field === 'all' || opportunity.field_of_interest === field
    const matchesDeadline = deadline === 'all'
      || (deadline === 'upcoming' && validDeadline && opportunity.deadline >= today)
      || (deadline === 'past' && validDeadline && opportunity.deadline < today)
      || (deadline === 'none' && !validDeadline)
    return matchesSearch && matchesOrganization && matchesType && matchesDeadline
      && matchesLocation && matchesWorkArrangement && matchesCompensation && matchesField
  })
}

function sortOpportunitiesByDeadline(opportunities, today = localDateKey(new Date())) {
  return [...opportunities].sort((a, b) => {
    const aValid = isDateOnly(a.deadline)
    const bValid = isDateOnly(b.deadline)
    const aRank = !aValid ? 1 : a.deadline < today ? 2 : 0
    const bRank = !bValid ? 1 : b.deadline < today ? 2 : 0
    if (aRank !== bRank) return aRank - bRank
    if (aValid && bValid && a.deadline !== b.deadline) return aRank === 2 ? b.deadline.localeCompare(a.deadline) : a.deadline.localeCompare(b.deadline)
    return 0
  })
}

function formatOpportunityDate(value, language) {
  if (!isDateOnly(value)) return ''
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(new Date(year, month - 1, day))
}

function getDeadlinePresentation(value, language, t, today = localDateKey(new Date())) {
  if (!isDateOnly(value)) return { relative: t('op.discovery.deadlineNone'), exact: '', expired: false }
  const [year, month, day] = value.split('-').map(Number)
  const [todayYear, todayMonth, todayDay] = today.split('-').map(Number)
  const days = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(todayYear, todayMonth - 1, todayDay)) / (24 * 60 * 60 * 1000))
  const localizedDays = new Intl.NumberFormat(language).format(Math.abs(days))
  const relative = days === 0 ? t('op.discovery.closesToday')
    : days === 1 ? t('op.discovery.closesTomorrow')
      : days > 1 ? t('op.discovery.closesInDays', { days: localizedDays })
        : days === -1 ? t('op.discovery.closedYesterday')
          : t('op.discovery.closedDaysAgo', { days: localizedDays })
  return { relative, exact: formatOpportunityDate(value, language), expired: days < 0 }
}

export { filterOpportunities, formatOpportunityDate, getDeadlinePresentation, isDateOnly, localDateKey, sortOpportunitiesByDeadline }
