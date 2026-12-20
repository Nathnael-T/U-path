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
      SELECT * FROM public.stage_historical_import_row(${JSON.stringify(row)}::jsonb)
    `
    const result = rows[0]
    if (!result) return { id: null, conflict: true, reasonCode: 'STAGING_IDENTITY_CONFLICT' }
    return { id: result.id, inserted: result.inserted, conflict: result.conflict, reasonCode: result.reason_code }
  }

  async listReadyRows(runId, batchId, limit) {
    return this.prisma.$queryRaw`
      SELECT * FROM public.list_historical_import_ready_rows(${runId}::uuid, ${batchId}, ${limit})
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

  async findCrossRunLedger({ runId, sourceDatabaseIdentity, sourceTable, sourceRecordId }) {
    const rows = await this.prisma.$queryRaw`
      SELECT * FROM public.find_historical_import_ledger(
        ${runId}::uuid, ${sourceDatabaseIdentity}, ${sourceTable}, ${sourceRecordId}
      )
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
    const rows = await this.prisma.$queryRaw`
      SELECT public.quarantine_historical_import_row(${JSON.stringify(row)}::jsonb) AS quarantined
    `
    return rows[0]?.quarantined === true
  }

  async createOperationalRelease(release) {
    void release
    throw new Error('Operational release requires a separately authorized reviewer function; direct table writes are disabled.')
  }
}
