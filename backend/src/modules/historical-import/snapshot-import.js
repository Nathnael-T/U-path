import fs from 'node:fs/promises'
import path from 'node:path'
import { checksumJson, checksumText } from './historical-import-checksum.js'
import HistoricalImportTransformer from './historical-import-transformer.js'
import HistoricalImportValidator, { foreignKeys } from './historical-import-validator.js'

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
  ['consultation_schedule_conflict_preferences', 'consultation_schedule_conflict_preference'],
  ['consultation_cancellation_requests', 'cancellation_request'],
  ['in_app_notifications', 'in_app_notification'],
  ['practice_question_content', 'practice_question'],
  ['practice_question_keys', 'practice_question_key'],
  ['practice_attempts', 'practice_attempt'],
  ['practice_answers', 'practice_answer'],
  ['essay_examples', 'essay'],
  ['opportunities', 'opportunity'],
  ['opportunity_applications', 'opportunity_application'],
  ['opportunity_bookmarks', 'opportunity_bookmark'],
])

export class SnapshotManifestError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SnapshotManifestError'
  }
}

const compositeIdentityFields = {
  consultant_subjects: ['consultant_id', 'subject_id'],
  consultant_application_subjects: ['application_id', 'subject_id'],
  consultation_request_subjects: ['request_id', 'subject_id'],
  opportunity_bookmarks: ['user_id', 'opportunity_id'],
}

export function stableRecordId(sourceTable, record) {
  const fields = compositeIdentityFields[sourceTable]
    ?? ['id', 'user_id', 'opportunity_id', 'subject_id', 'question_id', 'session_id', 'request_id', 'conflict_id', 'consultant_id', 'application_id']
  const values = fields.map((key) => record?.[key])
  if (values.some((value) => value === undefined || value === null || value === '')) return null
  return `${sourceTable}:${JSON.stringify(values.map(String))}`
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
    const tableNames = new Set()
    for (const table of manifest.tables) {
      if (!table?.name || !SUPPORTED_TABLES.has(table.name)) {
        errors.push(`UNSUPPORTED_TABLE:${table?.name ?? 'missing'}`)
      }
      if (!table?.file) errors.push(`MISSING_TABLE_FILE:${table?.name ?? 'missing'}`)
      if (!Number.isInteger(table?.recordCount) || table.recordCount < 0) {
        errors.push(`INVALID_RECORD_COUNT:${table?.name ?? 'missing'}`)
      }
      if (table?.name && tableNames.has(table.name)) errors.push(`DUPLICATE_TABLE_DECLARATION:${table.name}`)
      if (table?.name) tableNames.add(table.name)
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

export async function runHistoricalSnapshotDryRun({ snapshotDirectory, onReport = () => {}, ledgerEntries = new Map() }) {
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
  const tableResults = {}
  const quarantine = []
  let totalRecords = 0
  let eligibleRecords = 0
  const unresolvedMappings = [
    { entity: 'practice_answers', reason: 'Individual answer records have no target model; the target stores practice attempt aggregates only.' },
    { entity: 'consultant_schedule_exceptions', reason: 'No source-to-target mapping is defined, and schedule history does not establish exception semantics.' },
    { entity: 'generic_events', reason: 'Only consultation_session_events has a target mapping; other event types have no target model.' },
  ]

  const sourceKeyFields = {
    app_user: 'id', profile: 'id', user_role: 'user_id', consultant_profile: 'user_id', consultant_subject: 'consultant_id',
    consultant_application: 'id', consultant_application_subject: 'application_id', consultant_invitation: 'id',
    consultation_request: 'id', consultation_request_subject: 'request_id', consultation_session: 'id',
    consultation_session_event: 'id', consultation_message: 'id', consultation_subject: 'id', consultant_working_hours: 'id',
    consultant_schedule_period: 'id', consultant_schedule_change: 'id', consultant_schedule_history: 'id',
    consultation_schedule_conflict: 'id', consultation_schedule_conflict_preference: 'conflict_id', in_app_notification: 'id',
    practice_question_key: 'question_id', practice_question: 'question_id', practice_attempt: 'id', practice_answer: 'id', essay: 'id',
    opportunity: 'id', opportunity_application: 'id', opportunity_bookmark: 'user_id', cancellation_request: 'id',
  }
  const knownSources = new Map([...new Set(SUPPORTED_TABLES.values())].map((entity) => [entity, new Set()]))
  const loadedTables = new Map()
  for (const table of manifest.tables) {
    const filePath = path.join(snapshotDirectory, table.file)
    try {
      const fileText = await fs.readFile(filePath)
      const decoded = await readJsonl(filePath)
      loadedTables.set(table.name, { fileText, ...decoded })
    } catch {
      loadedTables.set(table.name, null)
    }
  }
  // Parent identities are drawn only from independently valid, uniquely
  // identified snapshot records. Invalid parents therefore cannot satisfy an FK.
  const candidateParents = new Map([...new Set(SUPPORTED_TABLES.values())].map((entity) => [entity, new Map()]))
  const parentValidator = new HistoricalImportValidator()
  for (const table of manifest.tables) {
    const loaded = loadedTables.get(table.name)
    const entityType = SUPPORTED_TABLES.get(table.name)
    if (!loaded || !entityType) continue
    const idField = sourceKeyFields[entityType]
    const seen = new Set()
    for (const { record } of loaded.records) {
      const stableId = stableRecordId(table.name, record)
      const sourceId = record?.[idField]
      if (!stableId || sourceId == null || seen.has(stableId)) continue
      seen.add(stableId)
      const sourceRow = { sourceDatabaseIdentity: manifest.sourceDatabaseIdentity, sourceTable: table.name, sourceRecordId: stableId, entityType, sourcePayload: record }
      const transformed = await transformer.transform(sourceRow)
      const validation = await parentValidator.validate({ sourceRow, transformed })
      if (validation.valid && !transformed.unsupported) {
        candidateParents.get(entityType)?.set(String(sourceId), { tableName, record })
      }
    }
  }
  let pruned = true
  while (pruned) {
    pruned = false
    const validSources = new Map([...candidateParents].map(([entity, rows]) => [entity, new Set(rows.keys())]))
    for (const [entityType, rows] of candidateParents) {
      const entityForeignKeys = foreignKeys[entityType] ?? []
      for (const [sourceId, candidate] of rows) {
        const valid = entityForeignKeys.every(([field, parentType]) => {
          const value = candidate.record?.[field]
          return value == null || validSources.get(parentType)?.has(String(value))
        })
        if (!valid) { rows.delete(sourceId); pruned = true }
      }
    }
  }
  for (const [entity, rows] of candidateParents) knownSources.set(entity, new Set(rows.keys()))
  const validator = new HistoricalImportValidator({ knownSources, ledgerEntries })

  for (const table of manifest.tables) {
    const loaded = loadedTables.get(table.name)
    if (!loaded) {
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

    const tableChecksum = checksumText(loaded.fileText)
    const { records, malformed } = loaded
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
      } else if (validation.reasonCodes.includes('CROSS_RUN_ALREADY_VERIFIED')) {
        result.alreadyImported += 1
      } else if (validation.reasonCodes.includes('CROSS_RUN_SOURCE_CHECKSUM_CHANGED')) {
        result.changed += 1
        quarantine.push({
          sourceTable: table.name,
          sourceRecordId: sourceTableId,
          sourceChecksum,
          transformedChecksum,
          reasonCode: 'SOURCE_CHECKSUM_CHANGED',
          detail: validation.reasonCodes,
        })
      } else if (!validation.valid) {
        if (validation.reasonCodes.some((reason) => reason.startsWith('MISSING_PARENT:'))) result.missingParent += 1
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

  const completeTableManifest = manifest.tables.length === SUPPORTED_TABLES.size
    && SUPPORTED_TABLES.size === new Set(manifest.tables.map((table) => table.name)).size
    && [...SUPPORTED_TABLES.keys()].every((name) => manifest.tables.some((table) => table.name === name))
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
      alreadyImported: Object.values(tableResults).reduce((sum, table) => sum + table.alreadyImported, 0),
      changed: Object.values(tableResults).reduce((sum, table) => sum + table.changed, 0),
      invalid: Object.values(tableResults).reduce((sum, table) => sum + table.invalid, 0),
      unsupported: Object.values(tableResults).reduce((sum, table) => sum + table.unsupported, 0),
      missingParent: Object.values(tableResults).reduce((sum, table) => sum + table.missingParent, 0),
      manual: Object.values(tableResults).reduce((sum, table) => sum + table.manual, 0),
      quarantine: quarantine.length,
    },
    quarantine,
    unresolvedMappings,
    completeTableManifest,
    eligibleForLaterImport: completeTableManifest
      && unresolvedMappings.length === 0
      && eligibleRecords === totalRecords
      && quarantine.length === 0
      && Object.values(tableResults).every((table) => table.readCount === table.declaredCount),
  }

  onReport(report)
  return report
}

export { SUPPORTED_TABLES }
