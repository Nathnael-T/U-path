export default class HistoricalImportRepository {
  constructor(prisma) {
    this.prisma = prisma
  }

  async createDraft(run) {
    const rows = await this.prisma.$queryRaw`
      SELECT public.create_historical_import_run_draft(
        ${run.sourceSystem},
        ${run.sourceDataset},
        ${run.sourceSnapshotId},
        ${run.sourceSnapshotChecksum},
        ${run.transformationVersion},
        ${run.targetInstanceIdentity}
      ) AS run_id
    `
    return rows[0]?.run_id ?? null
  }

  async stageRow(row) {
    const rows = await this.prisma.$queryRaw`
      INSERT INTO public.import_staging_rows (
        run_id,
        source_database_identity,
        source_table,
        source_record_id,
        source_record_version,
        entity_type,
        source_payload,
        source_checksum,
        deterministic_checksum,
        parent_entity_type,
        parent_source_record_id,
        batch_id,
        batch_sequence,
        validation_status,
        sanitized_errors,
        target_entity_type,
        proposed_operational_state
      )
      VALUES (
        ${row.runId}::uuid,
        ${row.sourceDatabaseIdentity},
        ${row.sourceTable},
        ${row.sourceRecordId},
        ${row.sourceRecordVersion},
        ${row.entityType},
        ${JSON.stringify(row.sourcePayload)}::jsonb,
        ${row.sourceChecksum},
        ${row.deterministicChecksum},
        ${row.parentEntityType ?? null},
        ${row.parentSourceRecordId ?? null},
        ${row.batchId ?? null},
        ${row.batchSequence ?? null},
        ${row.validationStatus ?? 'pending'},
        ${JSON.stringify(row.sanitizedErrors ?? [])}::jsonb,
        ${row.targetEntityType ?? null},
        ${row.proposedOperationalState ?? null}
      )
      ON CONFLICT DO NOTHING
      RETURNING id
    `
    return rows[0]?.id ?? null
  }

  async listReadyRows(runId, batchId, limit) {
    return this.prisma.$queryRaw`
      SELECT *
      FROM public.import_staging_rows
      WHERE run_id = ${runId}::uuid
        AND batch_id = ${batchId}
        AND validation_status = 'ready'
      ORDER BY batch_sequence, source_record_id
      LIMIT ${limit}
    `
  }

  async claimLedger(row) {
    const rows = await this.prisma.$queryRaw`
      SELECT public.claim_historical_import_ledger(
        ${row.runId}::uuid,
        ${row.id}::uuid,
        ${row.targetTable},
        ${row.targetIdentity ?? null},
        ${row.targetChecksum}
      ) AS status
    `
    return rows[0]?.status ?? 'conflict'
  }

  async findCrossRunLedger({ sourceDatabaseIdentity, sourceTable, sourceRecordId }) {
    const rows = await this.prisma.$queryRaw`
      SELECT run_id, source_database_identity, source_table, source_record_id,
             source_checksum, target_table, target_identity, target_checksum, status
      FROM public.import_ledger
      WHERE source_database_identity = ${sourceDatabaseIdentity}
        AND source_table = ${sourceTable}
        AND source_record_id = ${sourceRecordId}
      LIMIT 1
    `
    return rows[0] ?? null
  }

  async verifyLedger(runId, stagingRowId, targetChecksum) {
    const rows = await this.prisma.$queryRaw`
      SELECT public.verify_historical_import_ledger(
        ${runId}::uuid,
        ${stagingRowId}::uuid,
        ${targetChecksum}
      ) AS status
    `
    return rows[0]?.status ?? 'conflict'
  }

  async quarantineRow(row) {
    await this.prisma.$executeRaw`
      INSERT INTO public.import_quarantine (
        run_id,
        staging_row_id,
        source_table,
        source_record_id,
        source_checksum,
        reason_code,
        sanitized_detail,
        status
      )
      VALUES (
        ${row.runId}::uuid,
        ${row.id}::uuid,
        ${row.sourceTable},
        ${row.sourceRecordId},
        ${row.sourceChecksum},
        ${row.reasonCode},
        ${JSON.stringify(row.sanitizedDetail ?? {})}::jsonb,
        'pending'
      )
      ON CONFLICT (staging_row_id) DO NOTHING
    `
    await this.prisma.$executeRaw`
      UPDATE public.import_staging_rows
      SET validation_status = 'quarantined',
          sanitized_errors = ${JSON.stringify(row.sanitizedErrors ?? [])}::jsonb,
          updated_at = pg_catalog.now()
      WHERE id = ${row.id}::uuid
        AND run_id = ${row.runId}::uuid
    `
  }

  async createOperationalRelease(release) {
    await this.prisma.$executeRaw`
      INSERT INTO public.import_operational_releases (
        run_id,
        staging_row_id,
        target_session_id,
        requested_by_session_role,
        requested_by_application_user_id,
        status,
        audit_detail
      )
      VALUES (
        ${release.runId}::uuid,
        ${release.stagingRowId}::uuid,
        ${release.targetSessionId ?? null}::uuid,
        ${release.requestedBySessionRole},
        ${release.requestedByApplicationUserId ?? null}::uuid,
        'pending',
        ${JSON.stringify(release.auditDetail ?? {})}::jsonb
      )
      ON CONFLICT (staging_row_id) DO NOTHING
    `
  }
}
