import 'dotenv/config'
import { createPrismaClient } from '../src/config/database.js'

const consultationSubjects = [
  { id: 'college-planning', name: 'College planning', sort_order: 10 },
  { id: 'college-research', name: 'College research', sort_order: 20 },
  { id: 'common-app', name: 'Common App', sort_order: 30 },
  { id: 'essays', name: 'Application essays', sort_order: 40 },
  { id: 'financial-aid', name: 'Financial aid and scholarships', sort_order: 50 },
  { id: 'sat-reading-writing', name: 'SAT Reading and Writing', sort_order: 60 },
  { id: 'sat-math', name: 'SAT Math', sort_order: 70 },
  { id: 'opportunities', name: 'Opportunities', sort_order: 80 },
]

let prisma

try {
  const connectionString = process.env.DIRECT_DATABASE_URL
  if (!connectionString) {
    throw new Error('DIRECT_DATABASE_URL is required to seed consultation reference data.')
  }

  prisma = createPrismaClient(connectionString)
  await prisma.$transaction(async (transaction) => {
    await transaction.consultationSubjects.createMany({
      data: consultationSubjects,
      skipDuplicates: true,
    })

    // The Unsupported interval uses the 12-hour default defined by migration 1.
    await transaction.consultationBookingSettings.createMany({
      data: [{
        singleton: true,
        booking_window_days: 30,
        break_minutes: 15,
      }],
      skipDuplicates: true,
    })
  })

  console.info('Consultation reference data seeded.')
} catch (error) {
  console.error('Failed to seed consultation reference data:', error)
  process.exitCode = 1
} finally {
  if (prisma) {
    try {
      await prisma.$disconnect()
    } catch (error) {
      console.error('Failed to disconnect Prisma Client after seeding:', error)
      process.exitCode = 1
    }
  }
}
