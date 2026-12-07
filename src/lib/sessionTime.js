const dateTimeFormatterCache = new Map()

function zonedParts(timestamp, timeZone) {
  let formatter = dateTimeFormatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    dateTimeFormatterCache.set(timeZone, formatter)
  }
  return Object.fromEntries(formatter.formatToParts(timestamp).map(({ type, value }) => [type, value]))
}

function sameMinute(parts, expected) {
  return parts.year === expected.year
    && parts.month === expected.month
    && parts.day === expected.day
    && parts.hour === expected.hour
    && parts.minute === expected.minute
}

// Mirrors the database's accepted-name shape (UTC aliases or slash-containing
// zone names), then checks that this browser's Intl database recognizes it.
// PostgreSQL remains authoritative because its timezone database may differ.
function isValidSessionTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length < 1 || timeZone.length > 100) return false
  if (timeZone !== 'UTC' && timeZone !== 'Etc/UTC' && !timeZone.includes('/')) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

function localDateTimeToIso(value, timeZone) {
  if (!isValidSessionTimeZone(timeZone)) throw new Error('invalid-time-zone')
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) throw new Error('invalid-local-time')
  const [, year, month, day, hour, minute] = match
  const expected = { year, month, day, hour, minute }
  const desiredUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))
  if (!Number.isFinite(desiredUtc)) throw new Error('invalid-local-time')

  const rolledParts = new Date(desiredUtc)
  if (
    rolledParts.getUTCFullYear() !== Number(year)
    || rolledParts.getUTCMonth() + 1 !== Number(month)
    || rolledParts.getUTCDate() !== Number(day)
    || rolledParts.getUTCHours() !== Number(hour)
    || rolledParts.getUTCMinutes() !== Number(minute)
  ) {
    throw new Error('invalid-local-time')
  }

  // Search possible modern timezone offsets. A DST fold with two matches is
  // ambiguous and must be rejected instead of silently choosing an instant.
  const matches = []
  for (let offsetMinutes = -14 * 60; offsetMinutes <= 14 * 60; offsetMinutes += 15) {
    const candidate = desiredUtc - offsetMinutes * 60_000
    if (sameMinute(zonedParts(candidate, timeZone), expected)) {
      if (!matches.includes(candidate)) matches.push(candidate)
    }
  }
  if (matches.length === 0) throw new Error('invalid-local-time')
  if (matches.length > 1) throw new Error('ambiguous-local-time')
  return new Date(matches[0]).toISOString()
}

function formatSessionDateTime(value, timeZone, language, options = {}) {
  return new Intl.DateTimeFormat(language, { timeZone, ...options }).format(new Date(value))
}

export { formatSessionDateTime, isValidSessionTimeZone, localDateTimeToIso }
