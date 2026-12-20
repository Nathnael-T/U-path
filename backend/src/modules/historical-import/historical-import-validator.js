import { enumMaps, UUID_RE } from './historical-import-transformer.js'
import { checksumJson } from './historical-import-checksum.js'

const requiredFields = {
  app_user: ['id', 'email', 'normalized_email', 'password_hash', 'created_at', 'updated_at'],
  user_role: ['user_id', 'role'], profile: ['id', 'created_at', 'updated_at'], student_profile: ['user_id', 'created_at', 'updated_at'],
  consultant_profile: ['user_id', 'application_id', 'full_name', 'email', 'phone_number', 'schedule_revision', 'active', 'created_at', 'updated_at'],
  consultant_subject: ['consultant_id', 'subject_id', 'assigned_at'], consultant_application: ['id', 'full_name', 'email', 'normalized_email', 'phone_number', 'grade', 'personal_essay', 'status', 'submitted_at', 'created_at', 'updated_at'],
  consultant_application_subject: ['application_id', 'subject_id'], consultant_invitation: ['id', 'application_id', 'normalized_email', 'status', 'created_at', 'expires_at', 'token_hash'],
  consultation_request: ['id', 'user_id', 'account_name', 'account_email', 'topic', 'grade_level', 'intended_term', 'target_countries', 'background', 'questions', 'preferred_contact_method', 'status', 'workflow_status', 'created_at'],
  consultation_request_subject: ['request_id', 'subject_id'], consultation_session: ['id', 'consultation_request_id', 'assigned_consultant_id', 'starts_at', 'ends_at', 'time_zone', 'status', 'created_at', 'updated_at'],
  consultation_session_event: ['id', 'session_id', 'event_type', 'new_status', 'occurred_at'], consultation_message: ['id', 'session_id', 'sender_user_id', 'content', 'created_at'],
  consultation_subject: ['id', 'name', 'active', 'sort_order', 'created_at'], consultant_working_hours: ['id', 'consultant_id', 'iso_weekday', 'starts_local', 'ends_local', 'time_zone'],
  consultant_schedule_period: ['id', 'consultant_id', 'week_start', 'time_zone', 'schedule', 'revision', 'created_at', 'updated_at'], consultant_schedule_change: ['id', 'consultant_id', 'scope', 'proposed_schedule', 'base_schedule_revision', 'status', 'requested_at'],
  consultant_schedule_history: ['id', 'consultant_id', 'action', 'previous_schedule', 'next_schedule', 'occurred_at'],
  consultation_schedule_conflict: ['id', 'consultant_id', 'session_id', 'original_session_id', 'original_booking_at', 'schedule_change_request_id', 'status', 'created_at'],
  consultation_schedule_conflict_preference: ['conflict_id', 'willing', 'availability'],
  in_app_notification: ['id', 'recipient_user_id', 'event_key', 'event_type', 'payload', 'created_at'], practice_question_key: ['question_id', 'subject', 'correct_option', 'explanation_by_locale'],
  practice_question: ['question_id', 'subject', 'category_by_locale', 'question_by_locale', 'choices_by_locale', 'status', 'created_at', 'updated_at'],
  practice_attempt: ['id', 'user_id', 'subject', 'question_count', 'answered_count', 'correct_count', 'completed_at'],
  practice_answer: ['id', 'attempt_id', 'question_id'], essay: ['id', 'sort_order', 'content_by_locale', 'created_at', 'updated_at'],
  opportunity: ['id', 'title', 'organization', 'summary', 'eligibility', 'official_url', 'publication_status', 'application_questions', 'created_at', 'updated_at'],
  opportunity_application: ['id', 'opportunity_id', 'user_id', 'grade_level', 'motivation', 'availability', 'responses', 'status', 'created_at'],
  opportunity_bookmark: ['user_id', 'opportunity_id', 'created_at'], cancellation_request: ['id', 'session_id', 'requested_by', 'status', 'requested_at'],
}

const enumFields = {
  user_role: { role: enumMaps.app_role },
  consultant_application: { status: enumMaps.consultant_application_status },
  consultant_invitation: { status: enumMaps.consultant_invitation_status },
  consultation_request: { status: enumMaps.consultation_request_status },
  consultation_session: { status: enumMaps.consultation_session_status },
  consultation_session_event: { previous_status: enumMaps.consultation_session_status, new_status: enumMaps.consultation_session_status },
  practice_question_key: { subject: enumMaps.practice_subject },
  practice_question: { subject: enumMaps.practice_subject, status: enumMaps.editorial_status },
  practice_attempt: { subject: enumMaps.practice_subject }, essay: { status: enumMaps.editorial_status },
  opportunity: {
    publication_status: enumMaps.opportunity_publication_status, opportunity_type: enumMaps.opportunity_type,
    location_scope: enumMaps.location_scope, work_arrangement: enumMaps.work_arrangement,
    compensation_type: enumMaps.compensation_type, field_of_interest: enumMaps.field_of_interest,
  },
  opportunity_application: { status: enumMaps.opportunity_application_status },
}
const textStatusValues = {
  consultation_request: { workflow_status: ['legacy', 'awaiting_consultant', 'awaiting_student', 'confirmed', 'declined', 'cancellation_requested', 'cancelled', 'completed', 'schedule_conflict'] },
  consultant_schedule_change: { scope: ['recurring', 'weekly_exception'], status: ['pending_admin', 'approved_pending_resolution', 'rejected', 'stale', 'activated'] },
  consultation_schedule_conflict: { status: ['needs_replacement', 'resolved', 'cancelled'] },
  cancellation_request: { status: ['pending', 'approved', 'rejected'] },
}

const timestamps = {
  app_user: ['created_at', 'updated_at', 'email_verified_at', 'disabled_at'],
  profile: ['created_at', 'updated_at'], consultant_profile: ['created_at', 'updated_at'],
  consultant_subject: ['assigned_at'], consultant_application: ['submitted_at', 'reviewed_at', 'created_at', 'updated_at'],
  consultant_invitation: ['created_at', 'sent_at', 'expires_at', 'accepted_at'], consultation_request: ['created_at'],
  consultation_session: ['starts_at', 'ends_at', 'created_at', 'updated_at', 'assigned_at', 'consultant_responded_at', 'reschedule_offer_expires_at'],
  consultation_session_event: ['occurred_at'], consultation_message: ['created_at'], consultation_subject: ['created_at'],
  consultant_schedule_period: ['created_at', 'updated_at'], consultant_schedule_change: ['requested_at', 'reviewed_at', 'approved_at', 'activated_at'],
  consultant_schedule_history: ['occurred_at'], consultation_schedule_conflict: ['original_booking_at', 'created_at', 'resolved_at'],
  consultation_schedule_conflict_preference: ['updated_at'], in_app_notification: ['created_at', 'read_at'],
  practice_question_key: [], practice_question: ['created_at', 'updated_at'], practice_attempt: ['completed_at'],
  essay: ['created_at', 'updated_at'], opportunity: ['created_at', 'updated_at'], opportunity_application: ['created_at'],
  opportunity_bookmark: ['created_at'], cancellation_request: ['requested_at', 'decided_at'],
}

const dateFields = { consultant_schedule_period: ['week_start'], consultant_schedule_change: ['week_start'], opportunity: ['deadline'] }
const mustBePresent = { consultation_session: ['assigned_at'] }
const jsonFields = {
  consultant_application: ['preferred_schedule'], consultant_schedule_period: ['schedule'], consultant_schedule_change: ['proposed_schedule'],
  consultant_schedule_history: ['previous_schedule', 'next_schedule'], consultation_schedule_conflict_preference: ['availability'],
  in_app_notification: ['payload'], practice_question_key: ['explanation_by_locale'],
  practice_question: ['category_by_locale', 'question_by_locale', 'choices_by_locale'], essay: ['content_by_locale'],
  opportunity: ['application_questions'], opportunity_application: ['responses'],
}
const textFields = {
  app_user: ['id', 'email', 'normalized_email', 'password_hash'], user_role: ['role'],
  profile: ['id', 'display_name'], consultant_profile: ['full_name', 'email', 'phone_number'],
  consultant_application: ['full_name', 'email', 'normalized_email', 'phone_number', 'grade', 'personal_essay', 'public_rejection_reason', 'admin_notes'],
  consultant_subject: ['subject_id'], consultant_application_subject: ['subject_id'], consultation_request_subject: ['subject_id'],
  consultant_invitation: ['normalized_email', 'status', 'token_hash'], consultation_request: ['account_name', 'account_email', 'topic', 'grade_level', 'intended_term', 'target_countries', 'background', 'questions', 'preferred_contact_method', 'status', 'workflow_status', 'contact_detail'],
  consultation_session: ['time_zone', 'meeting_url', 'location', 'status'], consultation_session_event: ['event_type'],
  consultation_message: ['content'], consultation_subject: ['id', 'name'], consultant_working_hours: ['starts_local', 'ends_local', 'time_zone'],
  consultant_schedule_period: ['week_start', 'time_zone'], consultant_schedule_change: ['scope', 'status', 'rejection_reason'],
  consultant_schedule_history: ['action', 'reason'], consultation_schedule_conflict: ['status', 'resolution'],
  in_app_notification: ['event_key', 'event_type'], practice_question_key: ['question_id', 'correct_option'],
  practice_question: ['question_id'], practice_attempt: [], essay: ['id'], opportunity: ['title', 'organization', 'summary', 'eligibility', 'official_url'],
  opportunity_application: ['grade_level', 'motivation', 'relevant_experience', 'skills', 'achievements', 'availability'],
  cancellation_request: ['status', 'reason'],
}
const integerFields = {
  consultant_profile: ['age'], consultant_application: ['age'],
  consultant_working_hours: ['iso_weekday'], consultation_subject: ['sort_order'], practice_attempt: ['question_count', 'answered_count', 'correct_count'],
  essay: ['sort_order'],
}
const booleanFields = {
  consultant_profile: ['active'], consultation_subject: ['active'], consultation_schedule_conflict_preference: ['willing'],
}
const uuidFields = {
  app_user: ['id'], user_role: ['user_id'], profile: ['id'], student_profile: ['user_id'],
  consultant_profile: ['user_id', 'application_id'], consultant_subject: ['consultant_id', 'assigned_by'],
  consultant_application: ['id', 'applicant_user_id', 'reviewed_by'], consultant_application_subject: ['application_id'],
  consultant_invitation: ['id', 'application_id', 'invited_user_id', 'invited_by'], consultation_request: ['id', 'user_id'],
  consultation_request_subject: ['request_id'], consultation_session: ['id', 'consultation_request_id', 'assigned_consultant_id', 'rescheduled_from'],
  consultation_session_event: ['id', 'session_id', 'actor_user_id', 'related_session_id'], consultation_message: ['id', 'session_id', 'sender_user_id'],
  consultant_working_hours: ['id', 'consultant_id'], consultant_schedule_period: ['id', 'consultant_id'],
  consultant_schedule_change: ['id', 'consultant_id', 'schedule_period_id', 'reviewed_by'], consultant_schedule_history: ['id', 'consultant_id', 'request_id', 'actor_user_id'],
  consultation_schedule_conflict: ['id', 'consultant_id', 'session_id', 'original_session_id', 'schedule_change_request_id'],
  consultation_schedule_conflict_preference: ['conflict_id'], in_app_notification: ['id', 'recipient_user_id', 'request_id', 'session_id'],
  practice_attempt: ['id', 'user_id'], opportunity_application: ['id', 'opportunity_id', 'user_id'], opportunity_bookmark: ['user_id', 'opportunity_id'],
  cancellation_request: ['id', 'session_id', 'requested_by', 'decided_by'],
}

const foreignKeys = {
  user_role: [['user_id', 'app_user', 'id']], profile: [['id', 'app_user', 'id']], student_profile: [['user_id', 'app_user', 'id']],
  consultant_profile: [['user_id', 'app_user', 'id'], ['application_id', 'consultant_application', 'id']],
  consultant_subject: [['consultant_id', 'consultant_profile', 'user_id'], ['subject_id', 'consultation_subject', 'id'], ['assigned_by', 'app_user', 'id']],
  consultant_application: [['applicant_user_id', 'app_user', 'id'], ['reviewed_by', 'app_user', 'id']],
  consultant_application_subject: [['application_id', 'consultant_application', 'id'], ['subject_id', 'consultation_subject', 'id']],
  consultant_invitation: [['application_id', 'consultant_application', 'id'], ['invited_user_id', 'app_user', 'id'], ['invited_by', 'app_user', 'id']],
  consultation_request: [['user_id', 'app_user', 'id']], consultation_request_subject: [['request_id', 'consultation_request', 'id'], ['subject_id', 'consultation_subject', 'id']],
  consultation_session: [['consultation_request_id', 'consultation_request', 'id'], ['assigned_consultant_id', 'consultant_profile', 'user_id'], ['rescheduled_from', 'consultation_session', 'id']],
  consultation_session_event: [['session_id', 'consultation_session', 'id'], ['actor_user_id', 'app_user', 'id'], ['related_session_id', 'consultation_session', 'id']],
  consultation_message: [['session_id', 'consultation_session', 'id'], ['sender_user_id', 'app_user', 'id']],
  consultant_working_hours: [['consultant_id', 'consultant_profile', 'user_id']], consultant_schedule_period: [['consultant_id', 'consultant_profile', 'user_id']],
  consultant_schedule_change: [['consultant_id', 'consultant_profile', 'user_id'], ['schedule_period_id', 'consultant_schedule_period', 'id'], ['reviewed_by', 'app_user', 'id']],
  consultant_schedule_history: [['consultant_id', 'consultant_profile', 'user_id'], ['request_id', 'consultant_schedule_change', 'id'], ['actor_user_id', 'app_user', 'id']],
  consultation_schedule_conflict: [['consultant_id', 'consultant_profile', 'user_id'], ['session_id', 'consultation_session', 'id'], ['original_session_id', 'consultation_session', 'id'], ['schedule_change_request_id', 'consultant_schedule_change', 'id']],
  consultation_schedule_conflict_preference: [['conflict_id', 'consultation_schedule_conflict', 'id']],
  in_app_notification: [['recipient_user_id', 'app_user', 'id'], ['request_id', 'consultation_request', 'id'], ['session_id', 'consultation_session', 'id']],
  practice_question: [['question_id', 'practice_question_key', 'question_id']], practice_attempt: [['user_id', 'app_user', 'id']],
  essay: [['created_by', 'app_user', 'id'], ['updated_by', 'app_user', 'id']], opportunity_application: [['opportunity_id', 'opportunity', 'id'], ['user_id', 'app_user', 'id']],
  opportunity_bookmark: [['opportunity_id', 'opportunity', 'id'], ['user_id', 'app_user', 'id']],
  cancellation_request: [['session_id', 'consultation_session', 'id'], ['requested_by', 'app_user', 'id'], ['decided_by', 'app_user', 'id']],
}

function isTimestamp(value) {
  if (typeof value !== 'string') return false
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/)
  if (!match || !validDate(match[1])) return false
  if ((match[5]?.length ?? 0) > 6) return false
  if (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return false
  if (match[7] && (Number(match[7]) > 23 || Number(match[8]) > 59)) return false
  return !Number.isNaN(Date.parse(value))
}

function timestampMicros(value) {
  if (!isTimestamp(value)) return null
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/)
  const calendar = new Date(0)
  calendar.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  calendar.setUTCHours(Number(match[4]), Number(match[5]), Number(match[6]), 0)
  const baseMillis = calendar.valueOf()
  const offsetMinutes = match[8] === 'Z' ? 0 : (Number(match[10]) * 60 + Number(match[11])) * (match[9] === '+' ? 1 : -1)
  const fractionalMicros = Number(((match[7] ?? '') + '000000').slice(0, 6))
  return BigInt(baseMillis - offsetMinutes * 60_000) * 1000n + BigInt(fractionalMicros)
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

function isMonday(value) {
  return validDate(value) && new Date(`${value}T00:00:00Z`).getUTCDay() === 1
}

function validTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value)
}

function timeMicros(value) {
  if (!validTime(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const [hour, minute, second = '0'] = whole.split(':')
  return ((Number(hour) * 60 + Number(minute)) * 60 + Number(second)) * 1_000_000
    + Number((fraction + '000000').slice(0, 6))
}

function validTimeZone(value) {
  if (typeof value !== 'string' || !value) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}

function validJson(value) {
  return value !== null && typeof value === 'object'
    && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function validSchedule(value, minimum = 0) {
  if (!Array.isArray(value) || value.length < minimum || value.length > 21) return false
  const intervals = []
  const zones = new Set()
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || !Number.isInteger(entry.iso_weekday) || entry.iso_weekday < 1 || entry.iso_weekday > 7
      || !validTime(entry.starts_local) || !validTime(entry.ends_local)
      || !validTimeZone(entry.time_zone) || timeMicros(entry.ends_local) <= timeMicros(entry.starts_local)) return false
    zones.add(entry.time_zone)
    intervals.push({ index, day: entry.iso_weekday, start: timeMicros(entry.starts_local), end: timeMicros(entry.ends_local) })
  }
  if (zones.size > 1) return false
  for (let left = 0; left < intervals.length; left += 1) {
    for (let right = left + 1; right < intervals.length; right += 1) {
      const a = intervals[left]
      const b = intervals[right]
      if (a.day === b.day && a.start < b.end && a.end > b.start) return false
    }
  }
  return true
}

function sourceIdentity(sourceRow) {
  return `${sourceRow.sourceDatabaseIdentity ?? ''}:${sourceRow.sourceTable ?? ''}:${sourceRow.sourceRecordId ?? ''}`
}

export default class HistoricalImportValidator {
  constructor({ knownSources, ledgerEntries = new Map(), seenInSnapshot = new Map(), seenUniqueValues = new Map() } = {}) {
    this.knownSources = knownSources
    this.ledgerEntries = ledgerEntries
    this.seenInSnapshot = seenInSnapshot
    this.seenUniqueValues = seenUniqueValues
  }

  async validate({ sourceRow = {}, transformed = {} }) {
    const entityType = sourceRow.entityType
    const source = sourceRow.sourcePayload ?? {}
    const payload = transformed?.payload ?? {}
    const errors = []
    const add = (code) => { if (!errors.includes(code)) errors.push(code) }

    if (!entityType) add('MISSING_ENTITY_TYPE')
    if (!sourceRow.sourceTable) add('MISSING_SOURCE_TABLE')
    if (!sourceRow.sourceDatabaseIdentity) add('MISSING_SOURCE_DATABASE_IDENTITY')
    if (sourceRow.sourceRecordId === undefined || sourceRow.sourceRecordId === null || sourceRow.sourceRecordId === '') add('MISSING_SOURCE_RECORD_ID')
    if (!source || typeof source !== 'object' || Array.isArray(source)) add('INVALID_SOURCE_RECORD')
    for (const key of requiredFields[entityType] ?? []) {
      if (source[key] === undefined || source[key] === null || source[key] === '') add(`MISSING_REQUIRED_FIELD:${key}`)
    }
    for (const field of textFields[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && typeof source[field] !== 'string') add(`INVALID_TEXT:${field}`)
    }
    for (const field of integerFields[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && !Number.isInteger(source[field])) add(`INVALID_INTEGER:${field}`)
    }
    for (const field of booleanFields[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && typeof source[field] !== 'boolean') add(`INVALID_BOOLEAN:${field}`)
    }
    for (const key of mustBePresent[entityType] ?? []) {
      if (source[key] === undefined) add(`MISSING_REQUIRED_FIELD:${key}`)
    }
    if (transformed?.unsupported) add(transformed.quarantineReason ?? 'UNMAPPED_ENTITY')

    for (const field of uuidFields[entityType] ?? []) {
      const value = source[field]
      if (value !== undefined && value !== null && (typeof value !== 'string' || !UUID_RE.test(value))) add(`INVALID_UUID:${field}`)
    }
    for (const [field, map] of Object.entries(enumFields[entityType] ?? {})) {
      const value = source[field]
      if (value !== undefined && value !== null && !Object.hasOwn(map, value)) add(`UNKNOWN_ENUM:${field}:${String(value)}`)
    }
    for (const [field, allowed] of Object.entries(textStatusValues[entityType] ?? {})) {
      const value = source[field]
      if (value !== undefined && value !== null && !allowed.includes(value)) add(`UNKNOWN_ENUM:${field}:${String(value)}`)
    }
    for (const field of timestamps[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && !isTimestamp(source[field])) add(`INVALID_TIMESTAMP:${field}`)
    }
    for (const field of dateFields[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && !validDate(source[field])) add(`INVALID_DATE:${field}`)
    }
    if (entityType === 'consultation_session') {
      if (source.ends_at && source.starts_at && isTimestamp(source.ends_at) && isTimestamp(source.starts_at)
        && timestampMicros(source.ends_at) <= timestampMicros(source.starts_at)) add('INVALID_SESSION_RANGE')
      if (source.ends_at && source.starts_at && isTimestamp(source.ends_at) && isTimestamp(source.starts_at)
        && (timestampMicros(source.ends_at) - timestampMicros(source.starts_at)) % 60_000_000n !== 0n) add('INVALID_SESSION_DURATION')
      if (!validTimeZone(source.time_zone)) add('INVALID_TIME_ZONE:time_zone')
      if (source.meeting_url != null && (typeof source.meeting_url !== 'string' || !/^https:\/\//i.test(source.meeting_url))) add('INVALID_MEETING_URL')
      if (payload.operational_state !== 'historical' && payload.operational_state !== 'unclassified') add('UNSUPPORTED_OPERATIONAL_STATE')
    }
    if (entityType === 'consultant_working_hours') {
      if (!Number.isInteger(source.iso_weekday) || source.iso_weekday < 1 || source.iso_weekday > 7) add('INVALID_INTEGER:iso_weekday')
      if (!validTime(source.starts_local)) add('INVALID_TIME:starts_local')
      if (!validTime(source.ends_local)) add('INVALID_TIME:ends_local')
      if (source.starts_local && source.ends_local && validTime(source.starts_local) && validTime(source.ends_local)
        && timeMicros(source.ends_local) <= timeMicros(source.starts_local)) add('INVALID_LOCAL_TIME_RANGE')
      if (!validTimeZone(source.time_zone)) add('INVALID_TIME_ZONE:time_zone')
    }
    if (entityType === 'consultant_schedule_period' && !validTimeZone(source.time_zone)) add('INVALID_TIME_ZONE:time_zone')
    if (entityType === 'consultant_schedule_period' && source.week_start !== undefined && !isMonday(source.week_start)) add('INVALID_DATE:week_start_NOT_MONDAY')
    if (entityType === 'consultant_schedule_change') {
      if (source.scope === 'recurring' && (source.week_start != null || source.schedule_period_id != null)) add('INVALID_SCOPE_FIELDS:recurring')
      if (source.scope === 'weekly_exception' && !isMonday(source.week_start)) add('INVALID_DATE:week_start_NOT_MONDAY')
      if (source.scope === 'weekly_exception' && source.status === 'activated' && !source.schedule_period_id) add('MISSING_REQUIRED_FIELD:schedule_period_id')
      if (source.base_schedule_revision !== undefined && source.base_schedule_revision < 0) add('INVALID_RANGE:base_schedule_revision')
    }
    if (entityType === 'consultation_session_event') {
      if (source.previous_status !== undefined && source.previous_status !== null && !Object.hasOwn(enumMaps.consultation_session_status, source.previous_status)) add(`UNKNOWN_ENUM:previous_status:${String(source.previous_status)}`)
      if (source.new_status !== undefined && !Object.hasOwn(enumMaps.consultation_session_status, source.new_status)) add(`UNKNOWN_ENUM:new_status:${String(source.new_status)}`)
    }
    for (const field of jsonFields[entityType] ?? []) {
      if (source[field] !== undefined && source[field] !== null && !validJson(source[field])) add(`INVALID_JSON:${field}`)
    }
    if (entityType === 'consultant_application' && source.preferred_schedule !== undefined
      && source.preferred_schedule !== null && !validSchedule(source.preferred_schedule, 1)) add('INVALID_SCHEDULE:preferred_schedule')
    if (entityType === 'consultant_schedule_period' && source.schedule !== undefined
      && source.schedule !== null && !validSchedule(source.schedule)) add('INVALID_SCHEDULE:schedule')
    if (entityType === 'consultant_schedule_change' && source.proposed_schedule !== undefined
      && source.proposed_schedule !== null && !validSchedule(source.proposed_schedule)) add('INVALID_SCHEDULE:proposed_schedule')
    if (entityType === 'consultation_schedule_conflict_preference' && source.availability !== undefined
      && source.availability !== null && (!Array.isArray(source.availability)
        || source.availability.length > 32
        || source.availability.some((window) => !window || !isTimestamp(window.starts_at)
          || !isTimestamp(window.ends_at) || timestampMicros(window.ends_at) <= timestampMicros(window.starts_at)))) {
      add('INVALID_AVAILABILITY:availability')
    }
    if (['practice_question_key', 'practice_question'].includes(entityType)) {
      if (typeof source.question_id !== 'string' || !source.question_id.trim()) add('INVALID_TEXT_ID:question_id')
    }
    if ((entityType === 'app_user' || entityType === 'consultant_application') && typeof source.email === 'string') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(source.email.trim())) add('INVALID_EMAIL:email')
      if (source.email && source.normalized_email !== source.email.trim().toLowerCase()) add('NORMALIZED_EMAIL_MISMATCH')
    }
    if (entityType === 'consultation_request' && typeof source.account_email === 'string'
      && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(source.account_email.trim())) add('INVALID_EMAIL:account_email')
    if (entityType === 'consultant_schedule_period' && source.revision !== undefined && !Number.isSafeInteger(source.revision)) add('INVALID_INTEGER:revision')
    if (entityType === 'consultant_profile' && source.schedule_revision !== undefined && !Number.isSafeInteger(source.schedule_revision)) add('INVALID_INTEGER:schedule_revision')
    if (entityType === 'consultant_schedule_change' && source.base_schedule_revision !== undefined && !Number.isSafeInteger(source.base_schedule_revision)) add('INVALID_INTEGER:base_schedule_revision')
    if (entityType === 'consultant_profile' && source.age != null && (source.age < 18 || source.age > 120)) add('INVALID_RANGE:age')
    if (entityType === 'consultant_application' && source.age != null && (source.age < 18 || source.age > 120)) add('INVALID_RANGE:age')
    if (entityType === 'practice_attempt') {
      const { question_count: questionCount, answered_count: answeredCount, correct_count: correctCount } = source
      if (Number.isInteger(questionCount) && Number.isInteger(answeredCount) && Number.isInteger(correctCount)
        && (questionCount < 1 || answeredCount < 0 || answeredCount > questionCount || correctCount < 0 || correctCount > answeredCount)) add('INVALID_PRACTICE_ATTEMPT_COUNTS')
    }

    const targetUniqueFields = {
      app_user: ['normalized_email'], consultant_profile: ['application_id'], consultant_invitation: ['token_hash'],
      in_app_notification: ['event_key'], consultation_session: ['rescheduled_from'],
    }[entityType] ?? []
    for (const field of targetUniqueFields) {
      const value = source[field]
      if (value === undefined || value === null) continue
      const uniqueIdentity = `${entityType}:${field}:${String(value)}`
      if (this.seenUniqueValues.has(uniqueIdentity)) add(`DUPLICATE_TARGET_UNIQUE_KEY:${field}`)
      else this.seenUniqueValues.set(uniqueIdentity, true)
    }
    const uniqueCombinations = {
      consultant_working_hours: ['consultant_id', 'iso_weekday', 'starts_local', 'ends_local'],
      consultant_schedule_period: ['consultant_id', 'week_start'],
      consultation_schedule_conflict: ['session_id', 'schedule_change_request_id'],
      opportunity_application: ['opportunity_id', 'user_id'],
      opportunity_bookmark: ['user_id', 'opportunity_id'],
    }[entityType]
    if (uniqueCombinations && uniqueCombinations.every((field) => source[field] !== undefined && source[field] !== null)) {
      const uniqueIdentity = `${entityType}:${JSON.stringify(uniqueCombinations.map((field) => source[field]))}`
      if (this.seenUniqueValues.has(uniqueIdentity)) add(`DUPLICATE_TARGET_UNIQUE_KEY:${uniqueCombinations.join(',')}`)
      else this.seenUniqueValues.set(uniqueIdentity, true)
    }

    if (this.knownSources) {
      for (const [field, parentType, parentKey] of foreignKeys[entityType] ?? []) {
        const value = source[field]
        if (value === undefined || value === null) continue
        const parentSet = this.knownSources.get(parentType)
        if (parentSet && !parentSet.has(String(value))) add(`MISSING_PARENT:${field}:${parentType}`)
      }
    }

    const identity = sourceIdentity(sourceRow)
    const sourceChecksum = sourceRow.sourceChecksum ?? checksumJson(source)
    if (identity !== '::') {
      const previousSnapshotChecksum = this.seenInSnapshot.get(identity)
      if (previousSnapshotChecksum !== undefined) {
        add(previousSnapshotChecksum === sourceChecksum ? 'DUPLICATE_SOURCE_RECORD_ID' : 'SOURCE_CHECKSUM_CHANGED')
      } else this.seenInSnapshot.set(identity, sourceChecksum)
      const priorImport = this.ledgerEntries.get(identity)
      if (priorImport) {
        const priorChecksum = typeof priorImport === 'string' ? priorImport : priorImport.sourceChecksum
        if (priorChecksum !== sourceChecksum) add('CROSS_RUN_SOURCE_CHECKSUM_CHANGED')
        else if (priorImport.status === 'verified' || priorImport === sourceChecksum) add('CROSS_RUN_ALREADY_VERIFIED')
      }
    }

    return { valid: errors.length === 0, errors, reasonCodes: errors }
  }
}

export { requiredFields, enumFields, foreignKeys, isTimestamp, timestampMicros, validDate, validTimeZone, validSchedule, isMonday, timeMicros }
