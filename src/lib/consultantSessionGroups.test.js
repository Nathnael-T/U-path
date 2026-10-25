import test from 'node:test'
import assert from 'node:assert/strict'
import { groupConsultantSessions, getConsultantSessionNextActionKey } from './consultantSessionGroups.js'

test('consultant sessions are grouped by next workflow action', () => {
  const sessions = [
    { id: 'request', status: 'awaiting_consultant' },
    { id: 'student', status: 'awaiting_student' },
    { id: 'upcoming', status: 'scheduled', ends_at: '2030-01-01T12:00:00Z' },
    { id: 'followup', status: 'scheduled', ends_at: '2020-01-01T12:00:00Z' },
    { id: 'conflict', status: 'scheduled', ends_at: '2030-01-01T12:00:00Z', consultation_schedule_conflicts: [{ status: 'needs_replacement' }] },
    { id: 'closed', status: 'completed' },
  ]
  const groups = groupConsultantSessions(sessions, Date.parse('2025-01-01T00:00:00Z'))
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.map(({ id }) => id)])), {
    conflicts: ['conflict'], incoming: ['request'], waitingStudent: ['student'], followUp: ['followup'], upcoming: ['upcoming'], history: ['closed'],
  })
})

test('pending cancellation next action reflects who requested it', () => {
  const base = { status: 'scheduled', assigned_consultant_id: 'consultant-1', ends_at: '2030-01-01T12:00:00Z' }
  assert.equal(getConsultantSessionNextActionKey({ ...base, consultation_cancellation_requests: [{ status: 'pending', requested_by: 'student-1' }] }, Date.parse('2025-01-01T00:00:00Z')), 'consultant.workflow.next.cancellation')
  assert.equal(getConsultantSessionNextActionKey({ ...base, consultation_cancellation_requests: [{ status: 'pending', requested_by: 'consultant-1' }] }, Date.parse('2025-01-01T00:00:00Z')), 'consultant.workflow.next.waitCancellation')
})
