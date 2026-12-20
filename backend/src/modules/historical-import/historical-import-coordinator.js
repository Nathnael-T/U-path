import { checksumJson } from './historical-import-checksum.js'

const targetIdentityFields = {
  app_users: ['id'], user_roles: ['user_id', 'role'], profiles: ['id'], consultant_profiles: ['user_id'],
  consultant_subjects: ['consultant_id', 'subject_id'], consultant_applications: ['id'], consultant_application_subjects: ['application_id', 'subject_id'],
  consultant_invitations: ['id'], consultation_requests: ['id'], consultation_request_subjects: ['request_id', 'subject_id'],
  consultation_sessions: ['id'], consultation_session_events: ['id'], consultation_messages: ['id'], consultation_subjects: ['id'],
  consultant_working_hours: ['id'], consultant_schedule_periods: ['id'], consultant_schedule_change_requests: ['id'],
  consultant_schedule_history: ['id'], consultation_schedule_conflicts: ['id'], consultation_schedule_conflict_preferences: ['conflict_id'],
  in_app_notifications: ['id'], practice_question_keys: ['question_id'], practice_question_content: ['question_id'],
  practice_attempts: ['id'], essay_examples: ['id'], opportunities: ['id'], opportunity_applications: ['id'],
  opportunity_bookmarks: ['user_id', 'opportunity_id'], consultation_cancellation_requests: ['id'],
}

function deterministicTargetIdentity(entity, payload) {
  const keys = targetIdentityFields[entity]
  if (!keys || keys.some((key) => payload?.[key] === undefined || payload?.[key] === null)) return null
  return JSON.stringify(keys.map((key) => payload[key]))
}

export default class HistoricalImportCoordinator {
  constructor({ repository, sourceReader, transformer, validator, targetWriter, logger = console }) {
    this.repository = repository
    this.sourceReader = sourceReader
    this.transformer = transformer
    this.validator = validator
    this.targetWriter = targetWriter
    this.logger = logger
  }

  async stageBatch({ runId, batchId, batchSequence = 0 }) {
    if (!this.sourceReader?.extractBatch) {
      throw new Error('A source reader has not been configured.')
    }
    if (!this.transformer?.transform) throw new Error('A historical transformer is required; refusing to stage source rows without an explicit mapping.')
    if (!this.validator?.validate) throw new Error('A historical validator is required; refusing to stage source rows without validation.')
    if (!this.repository?.stageRow) throw new Error('A historical staging repository is required.')
    const sourceRows = await this.sourceReader.extractBatch({ runId, batchId })
    const staged = []

    for (let index = 0; index < sourceRows.length; index += 1) {
      const sourceRow = sourceRows[index]
      if (!sourceRow?.sourceTable || !sourceRow?.sourceRecordId) {
        staged.push({ index, sourceTable: sourceRow?.sourceTable ?? null, sourceRecordId: sourceRow?.sourceRecordId ?? null,
          stagingDisposition: 'quarantined', reasonCode: !sourceRow?.sourceTable ? 'MISSING_SOURCE_TABLE' : 'MISSING_SOURCE_RECORD_ID' })
        continue
      }
      if (!sourceRow?.sourceDatabaseIdentity) {
        staged.push({ index, sourceTable: sourceRow.sourceTable, sourceRecordId: sourceRow.sourceRecordId,
          stagingDisposition: 'quarantined', reasonCode: 'MISSING_SOURCE_DATABASE_IDENTITY' })
        continue
      }

      const sourcePayload = sourceRow.sourcePayload ?? {}
      const transformed = await this.transformer.transform(sourceRow)
      const validation = await this.validator.validate({ sourceRow, transformed })
      const targetIdentity = deterministicTargetIdentity(transformed?.targetEntityType, transformed?.payload)

      const stagingRow = {
        runId,
        sourceDatabaseIdentity: sourceRow.sourceDatabaseIdentity,
        sourceTable: sourceRow.sourceTable,
        sourceRecordId: sourceRow.sourceRecordId,
        sourceRecordVersion: sourceRow.sourceRecordVersion ?? '1',
        entityType: sourceRow.entityType,
        sourcePayload,
        sourceChecksum: checksumJson(sourcePayload),
        deterministicChecksum: checksumJson(transformed.payload ?? transformed),
        targetIdentity,
        targetChecksum: checksumJson(transformed.payload ?? transformed),
        parentEntityType: sourceRow.parentEntityType ?? null,
        parentSourceRecordId: sourceRow.parentSourceRecordId ?? null,
        batchId,
        batchSequence: batchSequence + index,
        validationStatus: validation.valid ? 'ready' : 'invalid',
        sanitizedErrors: validation.errors,
        targetEntityType: transformed.targetEntityType ?? sourceRow.entityType,
        proposedOperationalState: transformed.proposedOperationalState ?? 'historical',
      }
      if (!targetIdentity || !stagingRow.targetChecksum) {
        stagingRow.validationStatus = 'invalid'
        stagingRow.sanitizedErrors = [...(stagingRow.sanitizedErrors ?? []), 'MISSING_TARGET_IDENTITY_OR_CHECKSUM']
      }

      if (!['historical', 'unclassified'].includes(stagingRow.proposedOperationalState)) {
        stagingRow.validationStatus = 'invalid'
        stagingRow.sanitizedErrors = [
          ...(stagingRow.sanitizedErrors ?? []),
          'Historical import rows must remain historical or unclassified.',
        ]
      }

      const stageResult = await this.repository.stageRow(stagingRow)
      const stageId = typeof stageResult === 'string' ? stageResult : stageResult?.id
      if (!stageId) {
        staged.push({
          ...stagingRow,
          id: null,
          stagingDisposition: 'conflict',
          reasonCode: stageResult?.reasonCode ?? 'STAGING_IDENTITY_CONFLICT',
        })
        continue
      }
      if (stageResult && typeof stageResult === 'object' && stageResult.conflict) {
        staged.push({ ...stagingRow, id: stageId, stagingDisposition: 'quarantined', reasonCode: stageResult.reasonCode })
        continue
      }
      if (stageResult && typeof stageResult === 'object' && stageResult.inserted === false) {
        staged.push({
          ...stagingRow,
          id: stageId,
          stagingDisposition: 'already_staged',
          reasonCode: stageResult.reasonCode,
        })
        continue
      }
      if (!validation.valid && typeof this.repository.quarantineRow === 'function') {
        await this.repository.quarantineRow({
          ...stagingRow,
          id: stageId,
          sourceChecksum: stagingRow.sourceChecksum,
          reasonCode: 'VALIDATION_FAILED',
          sanitizedDetail: { reasonCodes: stagingRow.sanitizedErrors },
        })
      }
      staged.push({ ...stagingRow, id: stageId, stagingDisposition: validation.valid ? 'ready' : 'quarantined' })
    }
    return staged
  }

  async processBatch({ runId, batchId, limit = 100 }) {
    if (!this.repository?.listReadyRows || !this.repository?.claimLedger || !this.repository?.verifyLedger || !this.repository?.quarantineRow) {
      throw new Error('Historical processing requires the authorized staging, ledger, and quarantine repository functions.')
    }
    const rows = await this.repository.listReadyRows(runId, batchId, limit)
    const report = { verified: 0, quarantined: 0, conflicts: 0, failed: 0, failures: [] }

    for (const row of rows) {
      if (!row.target_entity_type || !row.target_identity || !row.target_checksum) {
        await this.repository.quarantineRow({
          ...row,
          id: row.id,
          runId,
          sourceTable: row.source_table,
          sourceRecordId: row.source_record_id,
          sourceChecksum: row.source_checksum,
          reasonCode: 'MISSING_TARGET_IDENTIFICATION',
          sanitizedDetail: { target_entity_type: row.target_entity_type },
          sanitizedErrors: ['Target identity and checksum are required.'],
        })
        report.quarantined += 1
        continue
      }

      const claimStatus = await this.repository.claimLedger({
        id: row.id,
        runId,
        targetTable: row.target_entity_type,
        targetIdentity: row.target_identity,
        targetChecksum: row.target_checksum,
      })

      if (claimStatus === 'verified') {
        report.verified += 1
        continue
      }
      if (claimStatus === 'conflict') {
        await this.repository.quarantineRow({
          ...row,
          id: row.id,
          runId,
          sourceTable: row.source_table,
          sourceRecordId: row.source_record_id,
          sourceChecksum: row.source_checksum,
          reasonCode: 'LEDGER_TARGET_CONFLICT',
          sanitizedDetail: { target_identity: row.target_identity },
          sanitizedErrors: ['The ledger or target state conflicts with this staging row.'],
        })
        report.conflicts += 1
        continue
      }

      try {
        if (!this.targetWriter?.findHistorical || !this.targetWriter?.insertHistoricalIfAbsent) {
          throw new Error('Safe target reconciliation and atomic insert-if-absent are not configured; refusing an unsafe historical write.')
        }
        const existingTarget = await this.targetWriter.findHistorical({
          targetEntityType: row.target_entity_type,
          targetIdentity: row.target_identity,
        })
        if (existingTarget) {
          const existingChecksum = existingTarget.targetChecksum ?? checksumJson(existingTarget.payload ?? existingTarget)
          if (existingChecksum !== row.target_checksum) {
            await this.repository.quarantineRow({ ...row, id: row.id, runId, sourceTable: row.source_table,
              sourceRecordId: row.source_record_id, sourceChecksum: row.source_checksum,
              reasonCode: 'TARGET_CHECKSUM_CONFLICT', sanitizedDetail: { target_identity: row.target_identity },
              sanitizedErrors: ['An existing target record has a different checksum.'] })
            report.conflicts += 1
            continue
          }
        }
        const targetResult = existingTarget ? existingTarget : await this.targetWriter.insertHistoricalIfAbsent({
          runId,
          stagingRow: row,
          proposedOperationalState: row.proposed_operational_state,
        })
        if (!targetResult || targetResult.inserted === false) {
          const observed = targetResult?.existing ?? await this.targetWriter.findHistorical({ targetEntityType: row.target_entity_type, targetIdentity: row.target_identity })
          const observedChecksum = observed?.targetChecksum ?? (observed ? checksumJson(observed.payload ?? observed) : null)
          if (!observed || observedChecksum !== row.target_checksum) {
            await this.repository.quarantineRow({ ...row, id: row.id, runId, sourceTable: row.source_table,
              sourceRecordId: row.source_record_id, sourceChecksum: row.source_checksum,
              reasonCode: 'TARGET_CHECKSUM_CONFLICT', sanitizedDetail: { target_identity: row.target_identity },
              sanitizedErrors: ['A concurrent target write produced missing or conflicting target state.'] })
            report.conflicts += 1
            continue
          }
        }
        if (targetResult?.operationalState !== 'historical'
          && targetResult?.operationalState !== 'unclassified') {
          throw new Error('Historical target import did not preserve a non-operational classification.')
        }
        const verification = await this.repository.verifyLedger(
          runId,
          row.id,
          targetResult.targetChecksum,
        )
        if (verification === 'verified') report.verified += 1
        else report.failed += 1
      } catch (error) {
        // Keep the ready row and claimed ledger entry available for retry. The
        // next attempt must inspect target state before an atomic insert-if-absent.
        const reasonCode = error instanceof Error && error.message.includes('Safe target reconciliation')
          ? 'TARGET_WRITER_UNAVAILABLE' : 'TARGET_WRITE_RETRYABLE_FAILURE'
        report.failures.push({ stagingRowId: row.id, reasonCode })
        this.logger?.error?.({ reasonCode, stagingRowId: row.id })
        report.failed += 1
      }
    }
    return report
  }
}
