const BOOKING_DURATION_CHOICES = Object.freeze([15, 30, 45, 60, 90, 120])

function getZonedDateKey(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}`
}

// A deliberately wide UTC range avoids guessing a local midnight offset. The
// caller filters returned slots back to this date in the consultant's zone.
function getUtcRangeForZonedDate(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!match) throw new Error('invalid-date')
  const [, year, month, day] = match
  const midnight = Date.UTC(Number(year), Number(month) - 1, Number(day))
  const normalized = new Date(midnight).toISOString().slice(0, 10)
  if (normalized !== dateKey) throw new Error('invalid-date')
  return {
    from: new Date(midnight - 15 * 60 * 60 * 1000).toISOString(),
    through: new Date(midnight + 39 * 60 * 60 * 1000).toISOString(),
  }
}

function getConsultantDateOptions(slots, consultantId) {
  const dates = new Map()
  for (const slot of slots) {
    if (slot.consultant_id === consultantId) {
      const date = getZonedDateKey(slot.starts_at, slot.time_zone)
      dates.set(`${slot.time_zone}|${date}`, { date, timeZone: slot.time_zone })
    }
  }
  return [...dates.values()].sort((left, right) => left.date.localeCompare(right.date) || left.timeZone.localeCompare(right.timeZone))
}

function getSlotSelectionKey(slot, durationMinutes, subjectIds = []) {
  return [slot.consultant_id, slot.time_zone, getZonedDateKey(slot.starts_at, slot.time_zone), slot.starts_at, durationMinutes, [...subjectIds].sort().join(',')].join('|')
}

export { BOOKING_DURATION_CHOICES, getConsultantDateOptions, getSlotSelectionKey, getUtcRangeForZonedDate, getZonedDateKey }
