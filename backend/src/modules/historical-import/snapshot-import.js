import fs from 'node:fs/promises'
import path from 'node:path'
import { checksumJson, checksumText } from './historical-import-checksum.js'
import HistoricalImportTransformer from './historical-import-transformer.js'
import HistoricalImportValidator from './historical-import-validator.js'

const SUPPORTED_TABLES = new Map([
  ['app_users', 'app_user'],
  ['profiles', 'profile'],
  ['user_roles', 'user_role'],
  ['consultant_profiles', 'consultant_profile'],
  ['consultant_subjects', 'consultant_subject'],
  ['consultant_applications', 'consultant_application'],
  ['consultant_application_subjects', 'consultant_application_subject'],
  ['consultant_invitations', 'consultant_invitation'],
  ['consultation_requests', 'consultation_request'],
  ['consultation_request_subjects', 'consultation_request_subject'],
  ['consultation_sessions', 'consultation_session'],
  ['consultation_session_events', 'consultation_session_event'],
  ['consultation_messages', 'consultation_message'],
  ['consultation_subjects', 'consultation_subject'],
  ['consultant_working_hours', 'consultant_working_hours'],
  ['consultant_schedule_periods', 'consultant_schedule_period'],
  ['consultant_schedule_change_requests', 'consultant_schedule_change'],
  ['consultant_schedule_history', 'consultant_schedule_history'],
  ['consultation_schedule_conflicts', 'consultation_schedule_conflict'],
  ['consultation_cancellation_requests', 'cancellation_request'],
  ['in_app_notifications', 'in_app_notification'],
  ['practice_question_content', 'practice_question'],
  ['practice_attempts', 'practice_attempt'],
  ['practice_answers', 'practice_answer'],
  ['essay_examples', 'essay'],
  ['opportunities', 'opportunity'],
  ['opportunity_applications', 'opportunity_application'],
  ['opportunity_bookmarks', 'opportunity_bookmark'],
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export class SnapshotManifestError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SnapshotManifestError'
  }
}

function stableRecordId(sourceTable, record) {
  for (const key of ['id', 'user_id', 'opportunity_id', 'subject_id', 'question_id', 'session_id']) {
    if (record?.[key] !== undefined && record?.[key] !== null) {
      return `${sourceTable}:${String(record[key])}`
    }
  }
  return null
}

export function validateManifest(manifest) {
  const errors = []
  if (!manifest || typeof manifest !== 'object') return ['MISSING_MANIFEST']
  if (typeof manifest.sourceDatabaseIdentity !== 'string'
    || manifest.sourceDatabaseIdentity.length < 8) {
    errors.push('MISSING_OR_INVALID_SOURCE_DATABASE_IDENTITY')
  }
  if (typeof manifest.snapshotId !== 'string' || !manifest.snapshotId) {
    errors.push('MISSING_SNAPSHOT_ID')
  }
  if (typeof manifest.exportedAt !== 'string' || Number.isNaN(Date.parse(manifest.exportedAt))) {
    errors.push('INVALID_EXPORT_TIMESTAMP')
  }
  if (manifest.formatVersion !== '1') errors.push('UNSUPPORTED_FORMAT_VERSION')
  if (!Array.isArray(manifest.tables)) errors.push('MISSING_TABLES')
  if (Array.isArray(manifest.tables)) {
    for (const table of manifest.tables) {
      if (!table?.name || !SUPPORTED_TABLES.has(table.name)) {
        errors.push(`UNSUPPORTED_TABLE:${table?.name ?? 'missing'}`)
      }
      if (!table?.file) errors.push(`MISSING_TABLE_FILE:${table?.name ?? 'missing'}`)
      if (!Number.isInteger(table?.recordCount) || table.recordCount < 0) {
        errors.push(`INVALID_RECORD_COUNT:${table?.name ?? 'missing'}`)
      }
    }
  }
  return errors
}

async function readJsonl(filePath) {
  const text = await fs.readFile(filePath, 'utf8')
  const records = []
  const malformed = []
  for (let index = 0; index < text.split(/\r?\n/).length; index += 1) {
    const line = text.split(/\r?\n/)[index]
    if (!line.trim()) continue
    try {
      records.push({ lineNumber: index + 1, record: JSON.parse(line) })
    } catch (error) {
      malformed.push({
        lineNumber: index + 1,
        reasonCode: 'MALFORMED_JSON',
        detail: error instanceof Error ? error.message : 'Malformed JSON.',
      })
    }
  }
  return { records, malformed }
}

export async function runHistoricalSnapshotDryRun({ snapshotDirectory, onReport = () => {} }) {
  const manifestPath = path.join(snapshotDirectory, 'manifest.json')
  let manifest
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  } catch (error) {
    throw new SnapshotManifestError(
      error instanceof Error ? `Unable to read snapshot manifest: ${error.message}` : 'Unable to read snapshot manifest.',
    )
  }

  const manifestErrors = validateManifest(manifest)
  if (manifestErrors.length) {
    throw new SnapshotManifestError(`Invalid snapshot manifest: ${manifestErrors.join('; ')}`)
  }

  const transformer = new HistoricalImportTransformer()
  const validator = new HistoricalImportValidator()
  const tableResults = {}
  const quarantine = []
  let totalRecords = 0
  let eligibleRecords = 0
  const unresolvedMappings = []

  for (const table of manifest.tables) {
    const filePath = path.join(snapshotDirectory, table.file)
    let fileText
    try {
      fileText = await fs.readFile(filePath)
    } catch {
      quarantine.push({
        sourceTable: table.name,
        reasonCode: 'MISSING_TABLE_FILE',
        detail: `Missing JSONL file: ${table.file}`,
      })
      tableResults[table.name] = {
        declaredCount: table.recordCount,
        readCount: 0,
        valid: 0,
        alreadyImported: 0,
        changed: 0,
        invalid: 0,
        unsupported: 0,
        missingParent: 0,
        manual: 0,
        malformedJson: 0,
        duplicateIds: 0,
        checksum: null,
      }
      continue
    }

    const tableChecksum = checksumText(fileText)
    const { records, malformed } = await readJsonl(filePath)
    const seenIds = new Set()
    const result = {
      declaredCount: table.recordCount,
      readCount: records.length,
      valid: 0,
      alreadyImported: 0,
      changed: 0,
      invalid: 0,
      unsupported: 0,
      missingParent: 0,
      manual: 0,
      malformedJson: malformed.length,
      duplicateIds: 0,
      checksum: tableChecksum,
    }

    if (records.length !== table.recordCount) {
      quarantine.push({
        sourceTable: table.name,
        reasonCode: 'RECORD_COUNT_MISMATCH',
        detail: `Declared ${table.recordCount}, read ${records.length}.`,
      })
    }

    for (const malformedRow of malformed) {
      quarantine.push({
        sourceTable: table.name,
        sourceLine: malformedRow.lineNumber,
        reasonCode: malformedRow.reasonCode,
        detail: malformedRow.detail,
      })
    }

    for (const { lineNumber, record } of records) {
      totalRecords += 1
      const sourceTableId = stableRecordId(table.name, record)
      if (!sourceTableId) {
        result.invalid += 1
        quarantine.push({
          sourceTable: table.name,
          sourceLine: lineNumber,
          reasonCode: 'MISSING_SOURCE_RECORD_ID',
          detail: 'No stable target/source ID field was found.',
        })
        continue
      }
      if (seenIds.has(sourceTableId)) {
        result.duplicateIds += 1
        quarantine.push({
          sourceTable: table.name,
          sourceLine: lineNumber,
          sourceRecordId: sourceTableId,
          reasonCode: 'DUPLICATE_SOURCE_RECORD_ID',
          detail: 'Duplicate ID within the snapshot table.',
        })
        continue
      }
      seenIds.add(sourceTableId)

      const entityType = SUPPORTED_TABLES.get(table.name)
      if (!entityType) {
        result.unsupported += 1
        quarantine.push({
          sourceTable: table.name,
          sourceRecordId: sourceTableId,
          reasonCode: 'UNSUPPORTED_TABLE',
          detail: `No transformer is registered for ${table.name}.`,
        })
        continue
      }

      const transformed = await transformer.transform({ entityType, sourcePayload: record })
      const validation = await validator.validate({
        sourceRow: {
          runId: null,
          sourceDatabaseIdentity: manifest.sourceDatabaseIdentity,
          sourceTable: table.name,
          sourceRecordId: sourceTableId,
          sourceRecordVersion: '1',
          entityType,
          sourcePayload: record,
          sourceChecksum: checksumJson(record),
        },
        transformed,
      })

      const sourceChecksum = checksumJson(record)
      const transformedChecksum = checksumJson(transformed.payload ?? transformed)

      if (transformed.unsupported) {
        result.unsupported += 1
        quarantine.push({
          sourceTable: table.name,
          sourceRecordId: sourceTableId,
          sourceChecksum,
          transformedChecksum,
          reasonCode: transformed.quarantineReason ?? 'UNMAPPED_ENTITY',
          detail: 'Unsupported entity or source field mapping.',
        })
      } else if (!validation.valid) {
        if (validation.reasonCodes.some((reason) => reason.startsWith('MISSING_REQUIRED_FIELD'))
          || validation.reasonCodes.some((reason) => reason.startsWith('INVALID_UUID'))
          || validation.reasonCodes.includes('INVALID_SESSION_RANGE')) {
          result.missingParent += validation.reasonCodes.filter((reason) =>
            reason.includes('PARENT') || reason.includes('UUID')).length > 0 ? 1 : 0
        }
        result.invalid += 1
        quarantine.push({
          sourceTable: table.name,
          sourceRecordId: sourceTableId,
          sourceChecksum,
          transformedChecksum,
          reasonCode: 'VALIDATION_FAILED',
          detail: validation.reasonCodes,
        })
      } else {
        result.valid += 1
        eligibleRecords += 1
      }
    }
    tableResults[table.name] = result
  }

  const report = {
    snapshotIdentity: manifest.sourceDatabaseIdentity,
    snapshotId: manifest.snapshotId,
    exportedAt: manifest.exportedAt,
    formatVersion: manifest.formatVersion,
    sourceDatabaseIdentity: manifest.sourceDatabaseIdentity,
    tableResults,
    totals: {
      sourceRecords: totalRecords,
      validReady: eligibleRecords,
      alreadyImported: 0,
      changed: 0,
      invalid: Object.values(tableResults).reduce((sum, table) => sum + table.invalid, 0),
      unsupported: Object.values(tableResults).reduce((sum, table) => sum + table.unsupported, 0),
      missingParent: Object.values(tableResults).reduce((sum, table) => sum + table.missingParent, 0),
      manual: Object.values(tableResults).reduce((sum, table) => sum + table.manual, 0),
      quarantine: quarantine.length,
    },
    quarantine,
    unresolvedMappings,
    eligibleForLaterImport: quarantine.length === 0
      && Object.values(tableResults).every((table) => table.readCount === table.declaredCount),
  }

  onReport(report)
  return report
}

export { SUPPORTED_TABLES }
