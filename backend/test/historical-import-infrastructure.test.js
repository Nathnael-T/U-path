import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { checksumJson } from '../src/modules/historical-import/historical-import-checksum.js'
import HistoricalImportCoordinator from '../src/modules/historical-import/historical-import-coordinator.js'

const migration = readFileSync(
  new URL('../prisma/migrations/20261210100000_historical_import_infrastructure/migration.sql', import.meta.url),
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
    sourceReader: {
      async extractBatch() {
        return [{
          sourceTable: 'consultation_sessions',
          sourceRecordId: 'source-session-1',
          entityType: 'consultation_session',
          sourcePayload: { id: 'source-session-1', status: 'completed' },
        }, {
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
