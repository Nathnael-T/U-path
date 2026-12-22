import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'
import fs from 'node:fs'
import tls from 'node:tls'

export function createPrismaClient(connectionString, options = {}) {
  const poolMaximum = Number.isInteger(options.poolMaximum) ? options.poolMaximum : undefined
  const caCertificatePath = options.caCertificatePath
    || process.env.DATABASE_CA_CERT_PATH

  let adapterConnectionString = connectionString
  let ssl
  if (caCertificatePath) {
    const parsed = new URL(connectionString)
    for (const key of [...parsed.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('ssl')) parsed.searchParams.delete(key)
    }
    adapterConnectionString = parsed.toString()
    ssl = {
      ca: fs.readFileSync(caCertificatePath, 'utf8'),
      rejectUnauthorized: true,
      checkServerIdentity: tls.checkServerIdentity,
    }
  }

  const adapter = new PrismaPg({
    connectionString: adapterConnectionString,
    ...(poolMaximum ? { max: poolMaximum } : {}),
    ...(ssl ? { ssl } : {}),
  })
  return new PrismaClient({ adapter })
}
