import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { checksumJson } from '../src/modules/historical-import/historical-import-checksum.js'
import HistoricalImportCoordinator from '../src/modules/historical-import/historical-import-coordinator.js'
import HistoricalImportRepository from '../src/modules/historical-import/historical-import-repository.js'

const migration = readFileSync(
  new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
  'utf8',
)
const safeMigration = readFileSync(
  new URL('../prisma/migrations/20261216120000_historical_import_safe_staging/migration.sql', import.meta.url),
  'utf8',
)

test('historical import checksum is deterministic for object key order', () => {
  assert.equal(
    checksumJson({ b: 2, a: 1 }),
    checksumJson({ a: 1, b: 2 }),
  )
  assert.match(checksumJson({ a: 1 }), /^[0-9a-f]{64}$/)
})

test('coordinator stages only non-operational session classifications', async () => {
  const stagedRows = []
  const repository = {
    async stageRow(row) {
      stagedRows.push(row)
      return `staged-${stagedRows.length}`
    },
  }
  const coordinator = new HistoricalImportCoordinator({
    repository,
    transformer: { async transform(row) { return { targetEntityType: 'consultation_sessions', payload: { id: row.sourcePayload.id }, proposedOperationalState: 'historical' } } },
    validator: { async validate() { return { valid: true, errors: [] } } },
    sourceReader: {
      async extractBatch() {
        return [{
          sourceDatabaseIdentity: 'source-database-identity',
          sourceTable: 'consultation_sessions',
          sourceRecordId: 'source-session-1',
          entityType: 'consultation_session',
          sourcePayload: { id: 'source-session-1', status: 'completed' },
        }, {
          sourceDatabaseIdentity: 'source-database-identity',
          sourceTable: 'consultation_sessions',
          sourceRecordId: 'source-session-2',
          entityType: 'consultation_session',
          sourcePayload: { id: 'source-session-2', status: 'completed' },
        }]
      },
    },
  })

  const staged = await coordinator.stageBatch({
    runId: '00000000-0000-4000-8000-000000000001',
    batchId: 'batch-1',
  })

  assert.equal(staged.length, 2)
  assert.ok(staged.every((row) => row.proposedOperationalState === 'historical'))
  assert.ok(staged.every((row) => row.validationStatus === 'ready'))
  assert.ok(staged.every((row) => row.sourceChecksum.length === 64))
})

test('historical import infrastructure migration defines durable objects and ledger checks', () => {
  assert.match(migration, /CREATE TABLE public\.import_staging_rows/)
  assert.match(migration, /CREATE TABLE public\.import_ledger/)
  assert.match(migration, /CREATE TABLE public\.import_quarantine/)
  assert.match(migration, /CREATE TABLE public\.import_operational_releases/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.claim_historical_import_ledger/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.verify_historical_import_ledger/)
  assert.match(migration, /ON CONFLICT \(staging_row_id\) DO NOTHING/)
  assert.match(migration, /proposed_operational_state IN \('historical', 'unclassified'\)/)
})

test('ledger duplicate identity and target identity indexes prevent blind replay', () => {
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_source_identity_idx/)
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_target_identity_idx/)
  assert.match(migration, /CREATE UNIQUE INDEX import_staging_rows_source_identity_idx/)
})

test('operational release remains blocked until explicitly approved and non-operational', () => {
  assert.match(migration, /CREATE TABLE public\.import_operational_releases/)
  assert.match(migration, /CREATE TRIGGER import_operational_releases_validate_state/)
  assert.match(migration, /target_session_id IS NOT NULL/)
  assert.match(migration, /session_state.*operational/)
})

test('cross-run stable identity is source database, table, and record only', () => {
  const migration = readFileSync(
    new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
    'utf8',
  )
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_source_identity_idx/)
  assert.match(migration, /source_database_identity,\s+source_table,\s+source_record_id/s)
  assert.doesNotMatch(migration, /source_identity_idx[\s\S]*run_id/)
})

test('cross-run source checksum changes quarantine instead of overwrite', () => {
  const migration = readFileSync(
    new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
    'utf8',
  )
  assert.match(migration, /SOURCE_CHECKSUM_CHANGED/)
  assert.match(migration, /ledger_row\.source_checksum <> staging_row\.source_checksum/)
  assert.match(migration, /ledger_row\.source_checksum = staging_row\.source_checksum/)
  assert.match(migration, /staging_row\.source_record_id,\s+staging_row\.source_checksum,/)
  assert.match(migration, /SOURCE_CHECKSUM_CHANGED/)
  assert.doesNotMatch(migration, /UPDATE public\.import_ledger[\s\S]*source_checksum\s*=/)
})

test('cross-run verified matching target is recognized and mismatched target conflicts', () => {
  const migration = readFileSync(
    new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
    'utf8',
  )
  assert.match(migration, /ledger_row\.status = 'verified'/)
  assert.match(migration, /TARGET_STATE_CONFLICT/)
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_target_identity_idx/)
})

test('incomplete earlier import remains recoverable without duplicate target identity', () => {
  const migration = readFileSync(
    new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
    'utf8',
  )
  assert.match(migration, /ledger_row\.status IN \('claimed', 'imported'\)/)
  assert.match(migration, /ON CONFLICT \(staging_row_id\) DO NOTHING/)
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_target_identity_idx/)
})

test('two source records cannot claim the same target identity', () => {
  const migration = readFileSync(
    new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
    'utf8',
  )
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_target_identity_idx/)
  assert.match(migration, /TARGET_STATE_CONFLICT/)
})

test('staging replay is recognized and changed source checksums are quarantined without replacement', async () => {
  const executions = []
  const existing = { id: '00000000-0000-4000-8000-000000000010', source_checksum: 'a'.repeat(64), deterministic_checksum: 'b'.repeat(64) }
  const prisma = {
    async $queryRaw(strings) {
      const sql = strings.join(' ')
      executions.push(sql)
      assert.match(sql, /stage_historical_import_row/)
      return executions.length === 1
        ? [{ id: existing.id, inserted: false, conflict: false, reason_code: 'CROSS_RUN_ALREADY_STAGED' }]
        : [{ id: existing.id, inserted: false, conflict: true, reason_code: 'STAGING_CHECKSUM_CONFLICT' }]
    },
    async $executeRaw(strings) {
      executions.push(strings.join(' '))
      return 1
    },
  }
  const repository = new HistoricalImportRepository(prisma)
  const row = {
    runId: '00000000-0000-4000-8000-000000000001',
    sourceDatabaseIdentity: 'source-database-identity',
    sourceTable: 'app_users',
    sourceRecordId: 'app_users:user-1',
    sourceRecordVersion: 'snapshot-1',
    sourceChecksum: 'a'.repeat(64),
    deterministicChecksum: 'b'.repeat(64),
  }
  const replay = await repository.stageRow(row)
  assert.equal(replay.conflict, false)
  assert.equal(replay.reasonCode, 'CROSS_RUN_ALREADY_STAGED')
  const changed = await repository.stageRow({ ...row, sourceChecksum: 'c'.repeat(64) })
  assert.equal(changed.conflict, true)
  assert.equal(changed.reasonCode, 'STAGING_CHECKSUM_CONFLICT')
  assert.ok(executions.every((sql) => sql.includes('stage_historical_import_row')))
  assert.ok(executions.every((sql) => !sql.includes('INSERT INTO public.import_staging_rows')))
})

test('coordinator fails closed when transformer or validator is missing', async () => {
  const sourceReader = { async extractBatch() { return [] } }
  const repository = { async stageRow() { throw new Error('must not stage') } }
  const coordinator = new HistoricalImportCoordinator({ sourceReader, repository })
  await assert.rejects(coordinator.stageBatch({ runId: 'run', batchId: 'batch' }), /transformer is required/)
  coordinator.transformer = { async transform() { return { targetEntityType: 'app_users', payload: {} } } }
  await assert.rejects(coordinator.stageBatch({ runId: 'run', batchId: 'batch' }), /validator is required/)
})

test('missing source identity fields are returned as quarantined report rows', async () => {
  const coordinator = new HistoricalImportCoordinator({
    repository: { async stageRow() { throw new Error('must not stage') } },
    sourceReader: { async extractBatch() { return [{ sourceTable: 'app_users' }, { sourceRecordId: 'id' }] } },
    transformer: { async transform() { throw new Error('must not transform') } },
    validator: { async validate() { throw new Error('must not validate') } },
  })
  const result = await coordinator.stageBatch({ runId: 'run', batchId: 'batch' })
  assert.deepEqual(result.map((row) => row.reasonCode), ['MISSING_SOURCE_RECORD_ID', 'MISSING_SOURCE_TABLE'])
})

test('partial retry fails closed without target reconciliation adapter', async () => {
  let insertCalls = 0
  let quarantineCalls = 0
  const coordinator = new HistoricalImportCoordinator({
    repository: {
      async listReadyRows() { return [{ id: 'row', target_entity_type: 'app_users', target_identity: '["id"]', target_checksum: 'a'.repeat(64), source_checksum: 'b'.repeat(64), source_table: 'users', source_record_id: 'id', proposed_operational_state: 'historical' }] },
      async claimLedger() { return 'claimed' }, async verifyLedger() { return 'verified' },
      async quarantineRow() { quarantineCalls += 1 },
    },
    targetWriter: { async insertHistorical() { insertCalls += 1 } },
  })
  const report = await coordinator.processBatch({ runId: 'run', batchId: 'batch' })
  assert.equal(insertCalls, 0)
  assert.equal(quarantineCalls, 0)
  assert.equal(report.failed, 1)
  assert.equal(report.failures[0].reasonCode, 'TARGET_WRITER_UNAVAILABLE')
})

test('partial target write is reconciled on retry before any second insert', async () => {
  const checksum = 'a'.repeat(64)
  let target = null
  let attempts = 0
  const repository = {
    async listReadyRows() { return [{ id: 'row', target_entity_type: 'app_users', target_identity: '["id"]', target_checksum: checksum, source_checksum: 'b'.repeat(64), source_table: 'users', source_record_id: 'id', proposed_operational_state: 'historical' }] },
    async claimLedger() { return 'claimed' }, async verifyLedger(_run, _row, actual) { return actual === checksum ? 'verified' : 'conflict' },
    async quarantineRow() { assert.fail('partial target state must remain retryable') },
  }
  const coordinator = new HistoricalImportCoordinator({ repository, targetWriter: {
    async findHistorical() { return target },
    async insertHistoricalIfAbsent() {
      attempts += 1
      target = { targetChecksum: checksum, operationalState: 'historical' }
      throw new Error('simulated failure after durable target insert')
    },
  } })
  const first = await coordinator.processBatch({ runId: 'run', batchId: 'batch' })
  assert.equal(first.failed, 1)
  const retry = await coordinator.processBatch({ runId: 'run', batchId: 'batch' })
  assert.equal(retry.verified, 1)
  assert.equal(attempts, 1)
})

test('concurrent staging and ledger claims rely on stable unique identities and row locks', () => {
  assert.match(safeMigration, /ON CONFLICT \(source_database_identity, source_table, source_record_id, source_record_version\)/)
  assert.match(safeMigration, /pg_advisory_xact_lock/)
  assert.match(migration, /CREATE UNIQUE INDEX import_ledger_source_identity_idx/)
  assert.match(migration, /FOR UPDATE/)
  assert.match(migration, /ON CONFLICT \(staging_row_id\) DO NOTHING/)
})

test('forward migration and role provisioning expose only authorized staging functions', () => {
  const provisioning = readFileSync(new URL('../sql/provision-historical-import-roles.sql', import.meta.url), 'utf8')
  for (const name of ['stage_historical_import_row', 'quarantine_historical_import_row', 'list_historical_import_ready_rows']) {
    assert.match(safeMigration, new RegExp(`FUNCTION public\\.${name}`))
    assert.match(safeMigration, /SECURITY DEFINER/)
    assert.match(safeMigration, /SET search_path = ''/)
    assert.match(provisioning, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}`))
    assert.match(provisioning, new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}[^;]*upath_api, upath_worker`))
  }
})
