import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runHistoricalSnapshotDryRun } from '../src/modules/historical-import/snapshot-import.js'
import { validateManifest } from '../src/modules/historical-import/snapshot-import.js'
import { renderMarkdownReport, writeSnapshotReports } from '../src/modules/historical-import/snapshot-report.js'

test('manifest validation accepts complete format 1 metadata', () => {
  assert.deepEqual(validateManifest({
    sourceDatabaseIdentity: 'source-identity-verified',
    snapshotId: 'snapshot-1',
    exportedAt: '2025-01-01T00:00:00Z',
    formatVersion: '1',
    tables: [{
      name: 'app_users',
      file: 'app_users.jsonl',
      recordCount: 1,
    }],
  }), [])
})

test('manifest validation rejects missing identity, snapshot, tables, and malformed counts', () => {
  assert.deepEqual(validateManifest({
    formatVersion: '1',
  }), [
    'MISSING_OR_INVALID_SOURCE_DATABASE_IDENTITY',
    'MISSING_SNAPSHOT_ID',
    'INVALID_EXPORT_TIMESTAMP',
    'MISSING_TABLES',
  ])
})

test('malformed JSONL and missing required table files are reported', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upath-snapshot-'))
  try {
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
      sourceDatabaseIdentity: 'source-identity-verified',
      snapshotId: 'snapshot-2',
      exportedAt: '2025-01-01T00:00:00Z',
      formatVersion: '1',
      tables: [
        { name: 'app_users', file: 'app_users.jsonl', recordCount: 1 },
        { name: 'profiles', file: 'profiles.jsonl', recordCount: 1 },
      ],
    }))
    await writeFile(path.join(directory, 'app_users.jsonl'), '{bad json\n')

    const report = await runHistoricalSnapshotDryRun({ snapshotDirectory: directory })
    assert.equal(report.tableResults.app_users.malformedJson, 1)
    assert.equal(report.tableResults.profiles.readCount, 0)
    assert.ok(report.totals.quarantine >= 2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('duplicate IDs and valid records are deterministically separated', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upath-snapshot-'))
  try {
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
      sourceDatabaseIdentity: 'source-identity-verified',
      snapshotId: 'snapshot-3',
      exportedAt: '2025-01-01T00:00:00Z',
      formatVersion: '1',
      tables: [{ name: 'app_users', file: 'app_users.jsonl', recordCount: 2 }],
    }))
    await writeFile(path.join(directory, 'app_users.jsonl'),
      `${JSON.stringify({ id: '00000000-0000-4000-8000-000000000001', email: 'a@example.test', normalized_email: 'a@example.test', password_hash: 'hash', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' })}\n`
      + `${JSON.stringify({ id: '00000000-0000-4000-8000-000000000001', email: 'a@example.test', normalized_email: 'a@example.test', password_hash: 'hash', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' })}\n`)

    const report = await runHistoricalSnapshotDryRun({ snapshotDirectory: directory })
    assert.equal(report.tableResults.app_users.valid, 1)
    assert.equal(report.tableResults.app_users.duplicateIds, 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('unsupported practice answers and invalid relationships are quarantined', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upath-snapshot-'))
  try {
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
      sourceDatabaseIdentity: 'source-identity-verified',
      snapshotId: 'snapshot-4',
      exportedAt: '2025-01-01T00:00:00Z',
      formatVersion: '1',
      tables: [
        { name: 'practice_answers', file: 'practice_answers.jsonl', recordCount: 1 },
        { name: 'consultation_sessions', file: 'consultation_sessions.jsonl', recordCount: 1 },
      ],
    }))
    await writeFile(path.join(directory, 'practice_answers.jsonl'),
      `${JSON.stringify({ id: 'answer-1', attempt_id: 'attempt-1', question_id: 'question-1' })}\n`)
    await writeFile(path.join(directory, 'consultation_sessions.jsonl'),
      `${JSON.stringify({ id: 'not-a-uuid', consultation_request_id: 'not-a-uuid', assigned_consultant_id: 'not-a-uuid', starts_at: '2025-01-02T12:00:00Z', ends_at: '2025-01-02T11:00:00Z', time_zone: 'UTC', status: 'scheduled' })}\n`)

    const report = await runHistoricalSnapshotDryRun({ snapshotDirectory: directory })
    assert.ok(report.quarantine.some((item) => item.reasonCode === 'PRACTICE_ANSWER_TARGET_NOT_SUPPORTED'))
    assert.ok(report.quarantine.some((item) => item.reasonCode === 'VALIDATION_FAILED'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('invalid parents do not satisfy foreign keys and an incomplete manifest cannot be eligible', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upath-invalid-parent-'))
  const id = '00000000-0000-4000-8000-000000000001'
  try {
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({
      sourceDatabaseIdentity: 'source-identity-verified', snapshotId: 'snapshot-invalid-parent',
      exportedAt: '2025-01-01T00:00:00Z', formatVersion: '1', tables: [
        { name: 'app_users', file: 'app_users.jsonl', recordCount: 1 },
        { name: 'user_roles', file: 'user_roles.jsonl', recordCount: 1 },
      ],
    }))
    await writeFile(path.join(directory, 'app_users.jsonl'), `${JSON.stringify({ id, email: 'bad', normalized_email: 'bad', password_hash: 'hash', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' })}\n`)
    await writeFile(path.join(directory, 'user_roles.jsonl'), `${JSON.stringify({ user_id: id, role: 'student' })}\n`)
    const report = await runHistoricalSnapshotDryRun({ snapshotDirectory: directory })
    assert.ok(report.quarantine.some((item) => item.sourceTable === 'user_roles' && item.detail.includes('MISSING_PARENT:user_id:app_user')))
    assert.equal(report.tableResults.user_roles.missingParent, 1)
    assert.equal(report.completeTableManifest, false)
    assert.equal(report.eligibleForLaterImport, false)
    assert.ok(report.unresolvedMappings.length > 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('JSON and Markdown reports are deterministic and machine-readable', async () => {
  const report = {
    snapshotIdentity: 'source-identity-verified',
    snapshotId: 'snapshot-5',
    exportedAt: '2025-01-01T00:00:00Z',
    formatVersion: '1',
    sourceDatabaseIdentity: 'source-identity-verified',
    tableResults: {},
    totals: {},
    quarantine: [],
    unresolvedMappings: [],
    eligibleForLaterImport: true,
  }
  assert.match(renderMarkdownReport(report), /Eligible for later import/)
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upath-report-'))
  try {
    const { jsonPath, markdownPath } = await writeSnapshotReports({ outputDirectory: directory, report })
    const json = JSON.parse(await readFile(jsonPath, 'utf8'))
    assert.equal(json.snapshotId, 'snapshot-5')
    assert.match(await readFile(markdownPath, 'utf8'), /No quarantine records/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
