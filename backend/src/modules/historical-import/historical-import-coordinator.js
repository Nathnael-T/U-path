import { checksumJson } from './historical-import-checksum.js'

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
    const sourceRows = await this.sourceReader.extractBatch({ runId, batchId })
    const staged = []

    for (let index = 0; index < sourceRows.length; index += 1) {
      const sourceRow = sourceRows[index]
      if (!sourceRow?.sourceTable || !sourceRow?.sourceRecordId) {
        continue
      }
      if (!sourceRow?.sourceDatabaseIdentity) {
        this.logger?.error?.({
          reasonCode: 'MISSING_SOURCE_DATABASE_IDENTITY',
          sourceTable: sourceRow.sourceTable,
          sourceRecordId: sourceRow.sourceRecordId,
        })
        continue
      }

      const sourcePayload = sourceRow.sourcePayload ?? {}
      const transformed = this.transformer
        ? await this.transformer.transform(sourceRow)
        : { targetEntityType: sourceRow.entityType, payload: sourcePayload }
      const validation = this.validator
        ? await this.validator.validate({ sourceRow, transformed })
        : { valid: true, errors: [] }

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
        parentEntityType: sourceRow.parentEntityType ?? null,
        parentSourceRecordId: sourceRow.parentSourceRecordId ?? null,
        batchId,
        batchSequence: batchSequence + index,
        validationStatus: validation.valid ? 'ready' : 'invalid',
        sanitizedErrors: validation.errors,
        targetEntityType: transformed.targetEntityType ?? sourceRow.entityType,
        proposedOperationalState: transformed.proposedOperationalState ?? 'historical',
      }

      if (!['historical', 'unclassified'].includes(stagingRow.proposedOperationalState)) {
        stagingRow.validationStatus = 'invalid'
        stagingRow.sanitizedErrors = [
          ...(stagingRow.sanitizedErrors ?? []),
          'Historical import rows must remain historical or unclassified.',
        ]
      }

      const stagedId = await this.repository.stageRow(stagingRow)
      staged.push(stagedId ? { ...stagingRow, id: stagedId } : null)
    }
    return staged.filter(Boolean)
  }

  async processBatch({ runId, batchId, limit = 100 }) {
    const rows = await this.repository.listReadyRows(runId, batchId, limit)
    const report = { verified: 0, quarantined: 0, conflicts: 0, failed: 0 }

    for (const row of rows) {
      if (!row.target_entity_type || !row.target_identity || !row.target_checksum) {
        await this.repository.quarantineRow({
          ...row,
          id: row.id,
          runId,
          sourceTable: row.source_table,
          sourceRecordId: row.source_record_id,
          sourceChecksum: row.deterministic_checksum,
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
          sourceChecksum: row.deterministic_checksum,
          reasonCode: 'LEDGER_TARGET_CONFLICT',
          sanitizedDetail: { target_identity: row.target_identity },
          sanitizedErrors: ['The ledger or target state conflicts with this staging row.'],
        })
        report.conflicts += 1
        continue
      }

      try {
        if (!this.targetWriter?.insertHistorical) {
          throw new Error('Historical target writer is not configured.')
        }
        const targetResult = await this.targetWriter.insertHistorical({
          runId,
          stagingRow: row,
          proposedOperationalState: row.proposed_operational_state,
        })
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
        await this.repository.quarantineRow({
          ...row,
          id: row.id,
          runId,
          sourceTable: row.source_table,
          sourceRecordId: row.source_record_id,
          sourceChecksum: row.deterministic_checksum,
          reasonCode: 'TARGET_INSERT_FAILED',
          sanitizedDetail: {},
          sanitizedErrors: [error instanceof Error ? error.message : 'Target insertion failed.'],
        })
        report.failed += 1
      }
    }
    return report
  }
}
