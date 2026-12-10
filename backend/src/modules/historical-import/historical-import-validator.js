import { enumMaps, required, UUID_RE } from './historical-import-transformer.js'

const requiredFields = {
  app_user: ['id', 'email', 'normalized_email', 'password_hash'],
  user_role: ['user_id', 'role'],
  profile: ['id'],
  student_profile: ['user_id'],
  consultant_profile: ['user_id', 'application_id', 'full_name', 'email', 'phone_number'],
  consultant_subject: ['consultant_id', 'subject_id'],
  consultant_application: ['id', 'full_name', 'email', 'normalized_email', 'phone_number', 'grade', 'personal_essay', 'status'],
  consultant_application_subject: ['application_id', 'subject_id'],
  consultant_invitation: ['id', 'application_id', 'normalized_email', 'status'],
  consultation_request: ['id', 'user_id', 'account_name', 'account_email', 'topic', 'grade_level', 'intended_term', 'target_countries', 'background', 'questions', 'preferred_contact_method'],
  consultation_request_subject: ['request_id', 'subject_id'],
  consultation_session: ['id', 'consultation_request_id', 'assigned_consultant_id', 'starts_at', 'ends_at', 'time_zone', 'status'],
  consultation_session_event: ['session_id', 'event_type', 'new_status'],
  consultation_message: ['id', 'session_id', 'sender_user_id', 'content'],
  consultation_subject: ['id', 'name'],
  consultant_working_hours: ['consultant_id', 'iso_weekday', 'starts_local', 'ends_local'],
  consultant_schedule_period: ['consultant_id', 'week_start', 'time_zone', 'schedule'],
  consultant_schedule_change: ['id', 'consultant_id', 'scope', 'proposed_schedule', 'base_schedule_revision'],
  consultant_schedule_history: ['id', 'consultant_id', 'action', 'previous_schedule', 'next_schedule'],
  consultation_schedule_conflict: ['id', 'consultant_id', 'session_id', 'original_session_id', 'original_booking_at', 'schedule_change_request_id', 'status'],
  in_app_notification: ['id', 'recipient_user_id', 'event_key', 'event_type'],
  practice_question: ['question_id', 'subject', 'category_by_locale', 'question_by_locale', 'choices_by_locale'],
  practice_attempt: ['id', 'user_id', 'subject', 'question_count', 'answered_count', 'correct_count', 'completed_at'],
  practice_answer: ['id', 'attempt_id', 'question_id'],
  essay: ['id', 'sort_order', 'content_by_locale'],
  opportunity: ['id', 'title', 'organization', 'summary', 'eligibility', 'official_url'],
  opportunity_application: ['id', 'opportunity_id', 'user_id', 'grade_level', 'motivation', 'availability'],
  opportunity_bookmark: ['user_id', 'opportunity_id'],
  cancellation_request: ['id', 'session_id', 'requested_by', 'status'],
}

const enumFields = {
  app_role: 'role',
  consultant_application: 'status',
  consultant_invitation: 'status',
  consultation_request: 'status',
  consultation_session: 'status',
  practice_question: 'status',
  essay: 'status',
  opportunity: 'publication_status',
  opportunity_application: 'status',
}

function isoTimestamp(value) {
  if (value === undefined || value === null) return true
  if (typeof value !== 'string' && typeof value !== 'number') return false
  if (typeof value === 'number') return Number.isFinite(value)
  return !Number.isNaN(Date.parse(value))
}

function isoDate(value) {
  if (value === undefined || value === null) return true
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)
}

function isJson(value) {
  return value === undefined || value === null || typeof value === 'object'
}

export default class HistoricalImportValidator {
  constructor({ sourceIds = new Map(), ledgerEntries = new Map() } = {}) {
    this.sourceIds = sourceIds
    this.ledgerEntries = ledgerEntries
  }

  async validate({ sourceRow, transformed }) {
    const entityType = sourceRow.entityType
    const source = sourceRow.sourcePayload ?? {}
    const payload = transformed?.payload ?? {}
    const errors = []

    if (!entityType) errors.push('MISSING_ENTITY_TYPE')
    if (!sourceRow.sourceTable) errors.push('MISSING_SOURCE_TABLE')
    if (!sourceRow.sourceRecordId) errors.push('MISSING_SOURCE_RECORD_ID')
    if (required(source, 'id') !== undefined && typeof required(source, 'id') !== 'string') {
      errors.push('INVALID_SOURCE_ID_TYPE')
    }

    for (const key of requiredFields[entityType] ?? []) {
      if (required(source, key) === undefined) errors.push(`MISSING_REQUIRED_FIELD:${key}`)
    }

    if (entityType === 'consultation_session') {
      if (!isoTimestamp(source.starts_at)) errors.push('INVALID_TIMESTAMP:starts_at')
      if (!isoTimestamp(source.ends_at)) errors.push('INVALID_TIMESTAMP:ends_at')
      if (source.starts_at && source.ends_at
        && isoTimestamp(source.starts_at)
        && isoTimestamp(source.ends_at)
        && Date.parse(source.ends_at) <= Date.parse(source.starts_at)) {
        errors.push('INVALID_SESSION_RANGE')
      }
      if (source.status === 'awaiting_student') {
        if (source.reschedule_offer_expires_at
          && !isoTimestamp(source.reschedule_offer_expires_at)) {
          errors.push('INVALID_TIMESTAMP:reschedule_offer_expires_at')
        }
      }
      if (payload.operational_state !== 'historical'
        && payload.operational_state !== 'unclassified') {
        errors.push('UNSUPPORTED_OPERATIONAL_STATE')
      }
    }

    for (const [entity, field] of Object.entries(enumFields)) {
      if (entityType === entity && source[field] !== undefined) {
        const map = {
          app_role: enumMaps.app_role,
          consultant_application: enumMaps.consultant_application_status,
          consultant_invitation: enumMaps.consultation_invitation_status,
          consultation_request: enumMaps.consultation_request_status,
          consultation_session: enumMaps.consultation_session_status,
          practice_question: enumMaps.editorial_status,
          essay: enumMaps.editorial_status,
          opportunity: enumMaps.opportunity_publication_status,
          opportunity_application: enumMaps.opportunity_application_status,
        }[entity]
        if (!map?.[source[field]]) errors.push(`UNKNOWN_ENUM:${field}:${source[field]}`)
      }
    }

    if (entityType === 'practice_answer' || transformed?.unsupported) {
      errors.push(transformed?.quarantineReason ?? 'UNMAPPED_ENTITY')
    }

    if (entityType === 'consultant_schedule_period' && !isoDate(source.week_start)) {
      errors.push('INVALID_DATE:week_start')
    }

    if (entityType === 'consultant_schedule_change' && typeof source.proposed_schedule !== 'object') {
      errors.push('INVALID_JSON:proposed_schedule')
    }

    const uuidFieldsByEntity = {
      app_user: ['id', 'user_id'],
      user_role: ['user_id'],
      profile: ['id'],
      student_profile: ['user_id'],
      consultant_profile: ['user_id', 'application_id'],
      consultant_subject: ['consultant_id', 'subject_id'],
      consultant_application: ['id', 'applicant_user_id', 'reviewed_by'],
      consultant_application_subject: ['application_id', 'subject_id'],
      consultant_invitation: ['id', 'application_id', 'invited_user_id', 'invited_by'],
      consultation_request: ['id', 'user_id'],
      consultation_request_subject: ['request_id', 'subject_id'],
      consultation_session: ['id', 'consultation_request_id', 'assigned_consultant_id', 'rescheduled_from'],
      consultation_session_event: ['id', 'session_id', 'actor_user_id', 'related_session_id'],
      consultation_message: ['id', 'session_id', 'sender_user_id'],
      consultant_working_hours: ['id', 'consultant_id'],
      consultant_schedule_period: ['id', 'consultant_id'],
      consultant_schedule_change: ['id', 'consultant_id', 'schedule_period_id', 'reviewed_by'],
      consultant_schedule_history: ['id', 'consultant_id', 'request_id', 'actor_user_id'],
      consultation_schedule_conflict: ['id', 'consultant_id', 'session_id', 'original_session_id', 'schedule_change_request_id'],
      in_app_notification: ['id', 'recipient_user_id', 'request_id', 'session_id'],
      practice_attempt: ['id', 'user_id'],
      opportunity_application: ['id', 'opportunity_id', 'user_id'],
      opportunity_bookmark: ['user_id', 'opportunity_id'],
      cancellation_request: ['id', 'session_id', 'requested_by', 'decided_by'],
    }
    for (const key of uuidFieldsByEntity[entityType] ?? []) {
      if (source[key] !== undefined && typeof source[key] === 'string'
        && !UUID_RE.test(source[key])) {
        errors.push(`INVALID_UUID:${key}`)
      }
    }

    if (sourcePayloadHasObjectFields(source)) {
      for (const [key, value] of Object.entries(source)) {
        if (['payload', 'preferred_schedule', 'proposed_schedule', 'schedule',
          'availability', 'responses', 'category_by_locale', 'question_by_locale',
          'choices_by_locale', 'content_by_locale', 'application_questions'].includes(key)) {
          if (!isJson(value) && value !== undefined) errors.push(`INVALID_JSON:${key}`)
        }
      }
    }

    const stableIdentity = `${sourceRow.sourceTable}:${sourceRow.sourceRecordId}:${sourceRow.sourceRecordVersion ?? '1'}`
    const currentChecksum = sourceRow.sourceChecksum
      ?? (await import('./historical-import-checksum.js').then(({ checksumJson }) =>
        checksumJson(sourceRow.sourcePayload ?? {})))
    const previous = this.sourceIds.get(stableIdentity)
    if (previous && previous !== currentChecksum) {
      errors.push('SOURCE_CHECKSUM_CHANGED')
    } else if (!previous) {
      this.sourceIds.set(stableIdentity, currentChecksum)
    }

    const ledgerKey = `${sourceRow.runId}:${entityType}:${sourceRow.sourceRecordId}`
    if (this.ledgerEntries.has(ledgerKey)) {
      const ledger = this.ledgerEntries.get(ledgerKey)
      if (ledger.sourceChecksum !== currentChecksum) {
        errors.push('CROSS_RUN_SOURCE_CHECKSUM_CHANGED')
      } else if (ledger.status === 'verified') {
        errors.push('CROSS_RUN_ALREADY_VERIFIED')
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      reasonCodes: [...new Set(errors)],
    }
  }
}

function sourcePayloadHasObjectFields() {
  return true
}
