function groupConsultantSessions(sessions, now = Date.now()) {
  const groups = { conflicts: [], incoming: [], waitingStudent: [], followUp: [], upcoming: [], history: [] }
  for (const session of sessions) {
    if (session.operational_state !== 'operational') groups.history.push(session)
    else if (session.consultation_schedule_conflicts?.some((conflict) => conflict.status === 'needs_replacement')) groups.conflicts.push(session)
    else if (session.status === 'awaiting_consultant') groups.incoming.push(session)
    else if (session.status === 'awaiting_student') groups.waitingStudent.push(session)
    else if (session.status === 'scheduled' && Date.parse(session.ends_at) <= now) groups.followUp.push(session)
    else if (session.status === 'scheduled') groups.upcoming.push(session)
    else groups.history.push(session)
  }
  return groups
}

function getConsultantSessionNextActionKey(session, now = Date.now()) {
  if (session.operational_state !== 'operational') return 'consultant.workflow.next.none'
  const pendingCancellations = (session.consultation_cancellation_requests || []).filter((item) => item.status === 'pending')
  if (session.consultation_schedule_conflicts?.some((item) => item.status === 'needs_replacement')) return 'consultant.workflow.next.conflict'
  if (session.status === 'awaiting_consultant') return 'consultant.workflow.next.review'
  if (session.status === 'awaiting_student') return 'consultant.workflow.next.wait'
  if (session.status === 'scheduled' && pendingCancellations.some((item) => item.requested_by !== session.assigned_consultant_id)) return 'consultant.workflow.next.cancellation'
  if (session.status === 'scheduled' && pendingCancellations.length > 0) return 'consultant.workflow.next.waitCancellation'
  if (session.status === 'scheduled' && Date.parse(session.ends_at) <= now) return 'consultant.workflow.next.complete'
  if (session.status === 'scheduled') return 'consultant.workflow.next.upcoming'
  return 'consultant.workflow.next.none'
}

export { groupConsultantSessions, getConsultantSessionNextActionKey }
