import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BOOKING_DURATION_CHOICES,
  getConsultantDateOptions,
  getSlotSelectionKey,
  getUtcRangeForZonedDate,
  getZonedDateKey,
} from './consultationAvailability.js'

test('booking duration choices match the supported minimum and maximum', () => {
  assert.deepEqual(BOOKING_DURATION_CHOICES, [15, 30, 45, 60, 90, 120])
})

test('slot date is derived in the consultant time zone across UTC date boundaries', () => {
  assert.equal(getZonedDateKey('2026-10-25T01:30:00.000Z', 'America/Los_Angeles'), '2026-10-24')
  assert.equal(getZonedDateKey('2026-10-25T01:30:00.000Z', 'Asia/Tokyo'), '2026-10-25')
})

test('date options include only the selected consultant and sort by local date', () => {
  const slots = [
    { consultant_id: 'a', starts_at: '2026-10-26T02:00:00.000Z', time_zone: 'America/Los_Angeles' },
    { consultant_id: 'a', starts_at: '2026-10-25T02:00:00.000Z', time_zone: 'America/Los_Angeles' },
    { consultant_id: 'b', starts_at: '2026-10-25T02:00:00.000Z', time_zone: 'UTC' },
  ]
  assert.deepEqual(getConsultantDateOptions(slots, 'a'), [
    { date: '2026-10-24', timeZone: 'America/Los_Angeles' },
    { date: '2026-10-25', timeZone: 'America/Los_Angeles' },
  ])
})

test('UTC query range surrounds the requested local date without DST assumptions', () => {
  const { from, through } = getUtcRangeForZonedDate('2026-03-08')
  assert.equal(from, '2026-03-07T09:00:00.000Z')
  assert.equal(through, '2026-03-09T15:00:00.000Z')
  assert.throws(() => getUtcRangeForZonedDate('2026-02-30'), /invalid-date/)
})

test('slot selection identity changes with consultant, date, and duration', () => {
  const slot = { consultant_id: 'a', starts_at: '2026-10-25T10:00:00.000Z', time_zone: 'UTC' }
  const key = getSlotSelectionKey(slot, 60, ['essays'])
  assert.notEqual(getSlotSelectionKey({ ...slot, consultant_id: 'b' }, 60, ['essays']), key)
  assert.notEqual(getSlotSelectionKey({ ...slot, starts_at: '2026-10-26T10:00:00.000Z' }, 60, ['essays']), key)
  assert.notEqual(getSlotSelectionKey(slot, 90, ['essays']), key)
  assert.notEqual(getSlotSelectionKey(slot, 60, ['essays', 'applications']), key)
})
