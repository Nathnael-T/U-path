import path from 'node:path'
import { runHistoricalImportDryRun } from '../modules/historical-import/historical-import-cli.js'

const [snapshotDirectory, outputDirectory] = process.argv.slice(2)
if (!snapshotDirectory || !outputDirectory) {
  process.stderr.write('Usage: node src/workers/historical-import-dry-run.js <snapshot-directory> <output-directory>\n')
  process.exitCode = 1
} else {
  runHistoricalImportDryRun({
    snapshotDirectory: path.resolve(snapshotDirectory),
    outputDirectory: path.resolve(outputDirectory),
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Historical import dry run failed.'}\n`)
    process.exitCode = 1
  })
}
