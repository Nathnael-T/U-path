import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'

export function createPrismaClient(connectionString, options = {}) {
  const poolMaximum = Number.isInteger(options.poolMaximum) ? options.poolMaximum : undefined
  const adapter = new PrismaPg({
    connectionString,
    ...(poolMaximum ? { max: poolMaximum } : {}),
  })
  return new PrismaClient({ adapter })
}
