import test from 'node:test'
import assert from 'node:assert/strict'
import { canAdvanceBookingStep } from './consultationBookingFlow.js'

const slot = { consultant_id: 'consultant-1', starts_at: '2026-10-27T10:00:00.000Z', ends_at: '2026-10-27T11:00:00.000Z', time_zone: 'UTC' }

test('booking flow requires at least one subject before continuing', () => {
  assert.equal(canAdvanceBookingStep(1, { selectedSubjectIds: [] }), false)
  assert.equal(canAdvanceBookingStep(1, { selectedSubjectIds: ['essays'] }), true)
})

test('booking flow requires a current slot matching the selected consultant, date, duration, and subjects', () => {
  const selection = {
    selectedSubjectIds: ['essays'], consultantId: slot.consultant_id, selectedDate: 'UTC|2026-10-27',
    selectedSlot: 'consultant-1|UTC|2026-10-27|2026-10-27T10:00:00.000Z|60|essays',
    duration: 60, availableSlots: [slot],
  }
  assert.equal(canAdvanceBookingStep(2, selection), true)
  assert.equal(canAdvanceBookingStep(2, { ...selection, availableSlots: [] }), false)
  assert.equal(canAdvanceBookingStep(2, { ...selection, duration: 90 }), false)
  assert.equal(canAdvanceBookingStep(2, { ...selection, selectedSubjectIds: ['essays', 'applications'] }), false)
  assert.equal(canAdvanceBookingStep(2, { ...selection, consultantId: 'another-consultant' }), false)
  assert.equal(canAdvanceBookingStep(2, { ...selection, selectedDate: 'UTC|2026-10-28' }), false)
  assert.equal(canAdvanceBookingStep(2, { ...selection, selectedDate: 'America/Los_Angeles|2026-10-27' }), false)
})
