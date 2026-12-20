const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const enumMaps = {
  app_role: { student: 'student', consultant: 'consultant', admin: 'admin' },
  opportunity_publication_status: { draft: 'draft', published: 'published', archived: 'archived' },
  opportunity_application_status: { new: 'new', under_review: 'under_review', accepted: 'accepted', rejected: 'rejected' },
  consultation_request_status: { new: 'new', under_review: 'under_review', completed: 'completed' },
  consultant_application_status: { pending: 'pending', approved: 'approved', rejected: 'rejected' },
  consultation_session_status: {
    scheduled: 'scheduled', completed: 'completed', cancelled: 'cancelled', rescheduled: 'rescheduled',
    awaiting_consultant: 'awaiting_consultant', awaiting_student: 'awaiting_student', declined: 'declined',
  },
  consultant_invitation_status: { preparing: 'preparing', sent: 'sent', accepted: 'accepted', expired: 'expired', failed: 'failed' },
  editorial_status: { draft: 'draft', published: 'published', archived: 'archived' },
  practice_subject: { 'reading-writing': 'reading_writing', reading_writing: 'reading_writing', math: 'math' },
  opportunity_type: { volunteering: 'volunteering', internship: 'internship' },
  work_arrangement: { remote: 'remote', in_person: 'in_person', hybrid: 'hybrid' },
  location_scope: { ethiopia: 'ethiopia', international: 'international', remote: 'remote' },
  compensation_type: { paid: 'paid', voluntary_unpaid: 'voluntary_unpaid', expenses_stipend: 'expenses_stipend' },
  field_of_interest: {
    technology: 'technology', education: 'education', environment_community: 'environment_community',
    business_entrepreneurship: 'business_entrepreneurship', health_science: 'health_science', other: 'other',
  },
}

const timestampFields = new Set([
  'created_at', 'updated_at', 'email_verified_at', 'disabled_at', 'submitted_at', 'reviewed_at',
  'sent_at', 'expires_at', 'accepted_at', 'assigned_at', 'consultant_responded_at',
  'reschedule_offer_expires_at', 'occurred_at', 'requested_at', 'approved_at', 'activated_at',
  'read_at', 'completed_at', 'decided_at', 'original_booking_at',
])

function transformValue(key, value) {
  if (value === null || value === undefined) return value
  if (timestampFields.has(key)) {
    // Keep the original ISO offset and fractional seconds. PostgreSQL parses
    // the offset without losing the microsecond precision JavaScript Date drops.
    return value
  }
  return value
}

function mapRecord(source, targetEntityType, fields) {
  const payload = {}
  for (const [targetKey, sourceKey] of Object.entries(fields)) {
    const value = typeof sourceKey === 'function' ? sourceKey(source) : source[sourceKey]
    if (value !== undefined) payload[targetKey] = transformValue(targetKey, value)
  }
  return { targetEntityType, payload }
}

const transformers = {
  app_user: (s) => mapRecord(s, 'app_users', {
    id: 'id', email: 'email', normalized_email: 'normalized_email', password_hash: 'password_hash',
    email_verified_at: 'email_verified_at', disabled_at: 'disabled_at', created_at: 'created_at', updated_at: 'updated_at',
  }),
  user_role: (s) => mapRecord(s, 'user_roles', { user_id: 'user_id', role: (r) => enumMaps.app_role[r.role] }),
  profile: (s) => mapRecord(s, 'profiles', { id: 'id', display_name: 'display_name', created_at: 'created_at', updated_at: 'updated_at' }),
  student_profile: (s) => mapRecord(s, 'profiles', { id: 'user_id', display_name: 'display_name', created_at: 'created_at', updated_at: 'updated_at' }),
  consultant_profile: (s) => mapRecord(s, 'consultant_profiles', {
    user_id: 'user_id', application_id: 'application_id', full_name: 'full_name', email: 'email', phone_number: 'phone_number',
    age: 'age', schedule_revision: 'schedule_revision', active: 'active', created_at: 'created_at', updated_at: 'updated_at',
  }),
  consultant_subject: (s) => mapRecord(s, 'consultant_subjects', { consultant_id: 'consultant_id', subject_id: 'subject_id', assigned_by: 'assigned_by', assigned_at: 'assigned_at' }),
  consultant_application: (s) => mapRecord(s, 'consultant_applications', {
    id: 'id', applicant_user_id: 'applicant_user_id', full_name: 'full_name', email: 'email', normalized_email: 'normalized_email',
    phone_number: 'phone_number', grade: 'grade', personal_essay: 'personal_essay', status: (r) => enumMaps.consultant_application_status[r.status],
    public_rejection_reason: 'public_rejection_reason', admin_notes: 'admin_notes', submitted_at: 'submitted_at', reviewed_at: 'reviewed_at',
    reviewed_by: 'reviewed_by', created_at: 'created_at', updated_at: 'updated_at', age: 'age', preferred_schedule: 'preferred_schedule',
  }),
  consultant_application_subject: (s) => mapRecord(s, 'consultant_application_subjects', { application_id: 'application_id', subject_id: 'subject_id' }),
  consultant_invitation: (s) => mapRecord(s, 'consultant_invitations', {
    id: 'id', application_id: 'application_id', normalized_email: 'normalized_email', status: (r) => enumMaps.consultant_invitation_status[r.status],
    invited_user_id: 'invited_user_id', invited_by: 'invited_by', created_at: 'created_at', sent_at: 'sent_at', expires_at: 'expires_at',
    accepted_at: 'accepted_at', token_hash: 'token_hash',
  }),
  consultation_request: (s) => mapRecord(s, 'consultation_requests', {
    id: 'id', user_id: 'user_id', account_name: 'account_name', account_email: 'account_email', topic: 'topic', grade_level: 'grade_level',
    intended_term: 'intended_term', target_countries: 'target_countries', background: 'background', questions: 'questions',
    preferred_contact_method: 'preferred_contact_method', status: (r) => enumMaps.consultation_request_status[r.status],
    created_at: 'created_at', workflow_status: 'workflow_status', contact_detail: 'contact_detail',
  }),
  consultation_request_subject: (s) => mapRecord(s, 'consultation_request_subjects', { request_id: 'request_id', subject_id: 'subject_id' }),
  consultation_session: (s) => {
    const result = mapRecord(s, 'consultation_sessions', {
      id: 'id', consultation_request_id: 'consultation_request_id', assigned_consultant_id: 'assigned_consultant_id',
      rescheduled_from: 'rescheduled_from', starts_at: 'starts_at', ends_at: 'ends_at', time_zone: 'time_zone', meeting_url: 'meeting_url',
      location: 'location', status: (r) => enumMaps.consultation_session_status[r.status], created_at: 'created_at', updated_at: 'updated_at',
      assigned_at: 'assigned_at', consultant_responded_at: 'consultant_responded_at', reschedule_offer_expires_at: 'reschedule_offer_expires_at',
      reschedule_response_hours: 'reschedule_response_hours',
    })
    result.payload.operational_state = 'historical'
    result.proposedOperationalState = 'historical'
    return result
  },
  consultation_session_event: (s) => mapRecord(s, 'consultation_session_events', {
    id: 'id', session_id: 'session_id', actor_user_id: 'actor_user_id', event_type: 'event_type', previous_status: (r) => r.previous_status == null ? r.previous_status : enumMaps.consultation_session_status[r.previous_status],
    new_status: (r) => enumMaps.consultation_session_status[r.new_status], related_session_id: 'related_session_id', occurred_at: 'occurred_at',
  }),
  consultation_message: (s) => mapRecord(s, 'consultation_messages', { id: 'id', session_id: 'session_id', sender_user_id: 'sender_user_id', content: 'content', created_at: 'created_at' }),
  consultation_subject: (s) => mapRecord(s, 'consultation_subjects', { id: 'id', name: 'name', active: 'active', sort_order: 'sort_order', created_at: 'created_at' }),
  consultant_working_hours: (s) => mapRecord(s, 'consultant_working_hours', { id: 'id', consultant_id: 'consultant_id', iso_weekday: 'iso_weekday', starts_local: 'starts_local', ends_local: 'ends_local', time_zone: 'time_zone' }),
  consultant_schedule_period: (s) => mapRecord(s, 'consultant_schedule_periods', { id: 'id', consultant_id: 'consultant_id', week_start: 'week_start', time_zone: 'time_zone', schedule: 'schedule', revision: 'revision', created_at: 'created_at', updated_at: 'updated_at' }),
  consultant_schedule_change: (s) => mapRecord(s, 'consultant_schedule_change_requests', { id: 'id', consultant_id: 'consultant_id', schedule_period_id: 'schedule_period_id', scope: 'scope', week_start: 'week_start', proposed_schedule: 'proposed_schedule', base_schedule_revision: 'base_schedule_revision', status: 'status', rejection_reason: 'rejection_reason', requested_at: 'requested_at', reviewed_by: 'reviewed_by', reviewed_at: 'reviewed_at', approved_at: 'approved_at', activated_at: 'activated_at' }),
  consultant_schedule_history: (s) => mapRecord(s, 'consultant_schedule_history', { id: 'id', consultant_id: 'consultant_id', request_id: 'request_id', actor_user_id: 'actor_user_id', action: 'action', previous_schedule: 'previous_schedule', next_schedule: 'next_schedule', reason: 'reason', occurred_at: 'occurred_at' }),
  consultation_schedule_conflict: (s) => mapRecord(s, 'consultation_schedule_conflicts', { id: 'id', consultant_id: 'consultant_id', session_id: 'session_id', original_session_id: 'original_session_id', original_booking_at: 'original_booking_at', schedule_change_request_id: 'schedule_change_request_id', status: 'status', resolution: 'resolution', created_at: 'created_at', resolved_at: 'resolved_at' }),
  consultation_schedule_conflict_preference: (s) => mapRecord(s, 'consultation_schedule_conflict_preferences', { conflict_id: 'conflict_id', willing: 'willing', availability: 'availability', updated_at: 'updated_at' }),
  in_app_notification: (s) => mapRecord(s, 'in_app_notifications', { id: 'id', recipient_user_id: 'recipient_user_id', event_key: 'event_key', event_type: 'event_type', request_id: 'request_id', session_id: 'session_id', payload: 'payload', created_at: 'created_at', read_at: 'read_at' }),
  practice_question_key: (s) => mapRecord(s, 'practice_question_keys', { question_id: 'question_id', subject: (r) => enumMaps.practice_subject[r.subject], correct_option: 'correct_option', explanation_by_locale: 'explanation_by_locale' }),
  practice_question: (s) => mapRecord(s, 'practice_question_content', { question_id: 'question_id', subject: (r) => enumMaps.practice_subject[r.subject], category_by_locale: 'category_by_locale', question_by_locale: 'question_by_locale', choices_by_locale: 'choices_by_locale', status: (r) => enumMaps.editorial_status[r.status], created_at: 'created_at', updated_at: 'updated_at', created_by: 'created_by', updated_by: 'updated_by' }),
  practice_attempt: (s) => mapRecord(s, 'practice_attempts', { id: 'id', user_id: 'user_id', subject: (r) => enumMaps.practice_subject[r.subject], question_count: 'question_count', answered_count: 'answered_count', correct_count: 'correct_count', completed_at: 'completed_at' }),
  practice_answer: (s) => ({ targetEntityType: 'practice_answer', payload: s, unsupported: true, quarantineReason: 'PRACTICE_ANSWER_TARGET_NOT_SUPPORTED' }),
  essay: (s) => mapRecord(s, 'essay_examples', { id: 'id', sort_order: 'sort_order', content_by_locale: 'content_by_locale', status: (r) => enumMaps.editorial_status[r.status], created_at: 'created_at', updated_at: 'updated_at', created_by: 'created_by', updated_by: 'updated_by' }),
  opportunity: (s) => mapRecord(s, 'opportunities', { id: 'id', title: 'title', organization: 'organization', summary: 'summary', eligibility: 'eligibility', deadline: 'deadline', official_url: 'official_url', publication_status: (r) => enumMaps.opportunity_publication_status[r.publication_status], application_questions: 'application_questions', created_at: 'created_at', updated_at: 'updated_at', opportunity_type: (r) => r.opportunity_type == null ? r.opportunity_type : enumMaps.opportunity_type[r.opportunity_type], location_scope: (r) => r.location_scope == null ? r.location_scope : enumMaps.location_scope[r.location_scope], location_details: 'location_details', work_arrangement: (r) => r.work_arrangement == null ? r.work_arrangement : enumMaps.work_arrangement[r.work_arrangement], compensation_type: (r) => r.compensation_type == null ? r.compensation_type : enumMaps.compensation_type[r.compensation_type], field_of_interest: (r) => r.field_of_interest == null ? r.field_of_interest : enumMaps.field_of_interest[r.field_of_interest] }),
  opportunity_application: (s) => mapRecord(s, 'opportunity_applications', { id: 'id', opportunity_id: 'opportunity_id', user_id: 'user_id', grade_level: 'grade_level', motivation: 'motivation', relevant_experience: 'relevant_experience', skills: 'skills', achievements: 'achievements', availability: 'availability', responses: 'responses', status: (r) => enumMaps.opportunity_application_status[r.status], created_at: 'created_at' }),
  opportunity_bookmark: (s) => mapRecord(s, 'opportunity_bookmarks', { user_id: 'user_id', opportunity_id: 'opportunity_id', created_at: 'created_at' }),
  cancellation_request: (s) => mapRecord(s, 'consultation_cancellation_requests', { id: 'id', session_id: 'session_id', requested_by: 'requested_by', reason: 'reason', status: 'status', requested_at: 'requested_at', decided_by: 'decided_by', decided_at: 'decided_at' }),
}

export default class HistoricalImportTransformer {
  async transform(sourceRow) {
    const transformer = transformers[sourceRow.entityType]
    if (!transformer) return { targetEntityType: sourceRow.entityType, payload: sourceRow.sourcePayload ?? {}, unsupported: true, quarantineReason: 'UNMAPPED_ENTITY' }
    return transformer(sourceRow.sourcePayload ?? {})
  }
}

export { transformers, enumMaps, UUID_RE }
