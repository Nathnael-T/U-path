import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'

export function createPrismaClient(connectionString) {
  const adapter = new PrismaPg({ connectionString })
  return new PrismaClient({ adapter })
}
