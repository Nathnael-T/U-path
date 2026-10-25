import { getSlotSelectionKey, getZonedDateKey } from './consultationAvailability.js'

function canAdvanceBookingStep(step, selection) {
  if (step === 1) return selection.selectedSubjectIds.length > 0
  if (step !== 2) return false
  return Boolean(
    selection.consultantId
    && selection.selectedDate
    && selection.selectedSlot
    && selection.availableSlots.some((slot) => (
      slot.consultant_id === selection.consultantId
      && `${slot.time_zone}|${getZonedDateKey(slot.starts_at, slot.time_zone)}` === selection.selectedDate
      && getSlotSelectionKey(slot, selection.duration, selection.selectedSubjectIds) === selection.selectedSlot
    )),
  )
}

export { canAdvanceBookingStep }
