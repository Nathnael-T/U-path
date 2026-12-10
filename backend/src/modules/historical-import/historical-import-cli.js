import path from 'node:path'
import { runHistoricalSnapshotDryRun } from './snapshot-import.js'
import { writeSnapshotReports } from './snapshot-report.js'

export async function runHistoricalImportDryRun({
  snapshotDirectory,
  outputDirectory,
  stdout = process.stdout,
}) {
  const report = await runHistoricalSnapshotDryRun({ snapshotDirectory })
  const outputPaths = await writeSnapshotReports({
    outputDirectory: path.resolve(outputDirectory),
    report,
  })
  stdout.write(`${JSON.stringify({
    snapshotId: report.snapshotId,
    eligibleForLaterImport: report.eligibleForLaterImport,
    totals: report.totals,
    jsonReport: outputPaths.jsonPath,
    markdownReport: outputPaths.markdownPath,
  }, null, 2)}\n`)
  return report
}
