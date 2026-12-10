import 'dotenv/config'
import { loadWorkerEnvironment } from '../config/env.js'
import { createPrismaClient } from '../config/database.js'
import ConsultationsRepository from '../modules/consultations/consultations.repository.js'
import ConsultationReminderWorker from '../modules/consultations/consultation-reminder-worker.js'
import SmtpReminderEmailProvider from '../modules/consultations/smtp-reminder-email-provider.js'

const config = loadWorkerEnvironment()
const prisma = createPrismaClient(config.databaseUrl, {
  poolMaximum: config.databasePoolMaximum,
})
const consultationsRepository = new ConsultationsRepository(prisma)
const emailProvider = new SmtpReminderEmailProvider(config.smtp)
const worker = new ConsultationReminderWorker({
  prisma,
  consultationsRepository,
  emailProvider,
  batchSize: config.batchSize,
  maxConcurrentTransactions: config.maxConcurrentTransactions,
})

let shutdownPromise

async function shutdown(signal) {
  if (shutdownPromise) return shutdownPromise
  shutdownPromise = (async () => {
    console.info(JSON.stringify({
      jobType: 'worker',
      jobId: 'process',
      attempt: 0,
      outcome: 'stopping',
      signal,
    }))
    try {
      await worker.stop()
    } catch {
      process.exitCode = 1
      console.error(JSON.stringify({
        jobType: 'worker',
        jobId: 'process',
        attempt: 0,
        outcome: 'shutdown-failed',
      }))
    } finally {
      try {
        emailProvider.close()
      } finally {
        await prisma.$disconnect()
      }
    }
  })()
  return shutdownPromise
}

function handleShutdown(signal) {
  void shutdown(signal).catch(() => {
    process.exitCode = 1
    console.error(JSON.stringify({
      jobType: 'worker',
      jobId: 'process',
      attempt: 0,
      outcome: 'shutdown-failed',
    }))
  })
}

process.once('SIGINT', () => handleShutdown('SIGINT'))
process.once('SIGTERM', () => handleShutdown('SIGTERM'))

console.info(JSON.stringify({
  jobType: 'worker',
  jobId: 'process',
  attempt: 0,
  outcome: 'started',
}))

worker.start().catch(async () => {
  process.exitCode = 1
  await shutdown('worker-failed').catch(() => {
    process.exitCode = 1
  })
})
