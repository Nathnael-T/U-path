import assert from 'node:assert/strict'
import test from 'node:test'
import { groupAdminConsultationConflicts } from './adminConsultationConflictGroups.js'

test('admin conflicts separate live operational work from retained evidence', () => {
  const live = { id: 'live', session: { operational_state: 'operational' } }
  const historical = { id: 'history', session: { operational_state: 'historical' } }
  const unclassified = { id: 'review', session: { operational_state: 'unclassified' } }

  assert.deepEqual(groupAdminConsultationConflicts([live, historical, unclassified]), {
    operational: [live],
    history: [historical, unclassified],
  })
  assert.deepEqual(groupAdminConsultationConflicts([]), { operational: [], history: [] })
})
