import fs from 'node:fs/promises'
import path from 'node:path'

export function renderMarkdownReport(report) {
  const lines = [
    '# Historical snapshot dry-run report',
    '',
    `- Snapshot identity: \`${report.sourceDatabaseIdentity}/${report.snapshotId}\``,
    `- Exported at: ${report.exportedAt}`,
    `- Format version: ${report.formatVersion}`,
    `- Eligible for later import: ${report.eligibleForLaterImport ? 'yes' : 'no'}`,
    '',
    '## Totals',
    '',
    `- Source records: ${report.totals.sourceRecords}`,
    `- Valid ready: ${report.totals.validReady}`,
    `- Already imported: ${report.totals.alreadyImported}`,
    `- Changed: ${report.totals.changed}`,
    `- Invalid: ${report.totals.invalid}`,
    `- Unsupported: ${report.totals.unsupported}`,
    `- Missing parent: ${report.totals.missingParent}`,
    `- Manual decisions: ${report.totals.manual}`,
    `- Quarantine: ${report.totals.quarantine}`,
    '',
    '## Tables',
    '',
  ]

  for (const [table, result] of Object.entries(report.tableResults)) {
    lines.push(`### ${table}`)
    lines.push('')
    for (const [key, value] of Object.entries(result)) {
      lines.push(`- ${key}: ${value}`)
    }
    lines.push('')
  }

  lines.push('## Quarantine')
  lines.push('')
  if (report.quarantine.length === 0) {
    lines.push('No quarantine records.')
  } else {
    for (const item of report.quarantine) {
      lines.push(`- ${item.sourceTable}${item.sourceRecordId ? ` / ${item.sourceRecordId}` : ''}: ${item.reasonCode} — ${typeof item.detail === 'string' ? item.detail : JSON.stringify(item.detail ?? {})}`)
    }
  }

  lines.push('')
  lines.push('## Unresolved mappings')
  lines.push('')
  if (report.unresolvedMappings.length === 0) {
    lines.push('None recorded.')
  } else {
    for (const item of report.unresolvedMappings) {
      lines.push(`- ${JSON.stringify(item)}`)
    }
  }

  return `${lines.join('\n')}\n`
}

export async function writeSnapshotReports({ outputDirectory, report }) {
  await fs.mkdir(outputDirectory, { recursive: true })
  const jsonPath = path.join(outputDirectory, 'snapshot-dry-run.json')
  const markdownPath = path.join(outputDirectory, 'snapshot-dry-run.md')
  await fs.writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await fs.writeFile(markdownPath, renderMarkdownReport(report), 'utf8')
  return { jsonPath, markdownPath }
}
