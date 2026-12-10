import test from 'node:test'
import assert from 'node:assert/strict'
import { groupConsultantSessions, getConsultantSessionNextActionKey } from './consultantSessionGroups.js'

test('consultant sessions are grouped by next workflow action', () => {
  const sessions = [
    { id: 'request', operational_state: 'operational', status: 'awaiting_consultant' },
    { id: 'student', operational_state: 'operational', status: 'awaiting_student' },
    { id: 'upcoming', operational_state: 'operational', status: 'scheduled', ends_at: '2030-01-01T12:00:00Z' },
    { id: 'followup', operational_state: 'operational', status: 'scheduled', ends_at: '2020-01-01T12:00:00Z' },
    { id: 'conflict', operational_state: 'operational', status: 'scheduled', ends_at: '2030-01-01T12:00:00Z', consultation_schedule_conflicts: [{ status: 'needs_replacement' }] },
    { id: 'closed', operational_state: 'historical', status: 'completed' },
  ]
  const groups = groupConsultantSessions(sessions, Date.parse('2025-01-01T00:00:00Z'))
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, rows.map(({ id }) => id)])), {
    conflicts: ['conflict'], incoming: ['request'], waitingStudent: ['student'], followUp: ['followup'], upcoming: ['upcoming'], history: ['closed'],
  })
})

test('pending cancellation next action reflects who requested it', () => {
  const base = { operational_state: 'operational', status: 'scheduled', assigned_consultant_id: 'consultant-1', ends_at: '2030-01-01T12:00:00Z' }
  assert.equal(getConsultantSessionNextActionKey({ ...base, consultation_cancellation_requests: [{ status: 'pending', requested_by: 'student-1' }] }, Date.parse('2025-01-01T00:00:00Z')), 'consultant.workflow.next.cancellation')
  assert.equal(getConsultantSessionNextActionKey({ ...base, consultation_cancellation_requests: [{ status: 'pending', requested_by: 'consultant-1' }] }, Date.parse('2025-01-01T00:00:00Z')), 'consultant.workflow.next.waitCancellation')
})

test('historical active-status sessions are read-only history', () => {
  const historical = { id: 'historical-offer', operational_state: 'historical', status: 'awaiting_student' }
  const unclassified = { id: 'review', operational_state: 'unclassified', status: 'scheduled' }
  const groups = groupConsultantSessions([historical, unclassified])
  assert.deepEqual(groups.history.map(({ id }) => id), ['historical-offer', 'review'])
  assert.equal(getConsultantSessionNextActionKey(historical), 'consultant.workflow.next.none')
  assert.equal(getConsultantSessionNextActionKey(unclassified), 'consultant.workflow.next.none')
})
