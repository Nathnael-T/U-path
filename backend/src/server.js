import 'dotenv/config'
import { createApp } from './app.js'
import { loadEnvironment } from './config/env.js'
import { createPrismaClient } from './config/database.js'
import AuthRepository from './modules/auth/auth.repository.js'
import AuthService from './modules/auth/auth.service.js'
import ProfilesRepository from './modules/profiles/profiles.repository.js'
import ProfilesService from './modules/profiles/profiles.service.js'
import LearningRepository from './modules/learning/learning.repository.js'
import LearningService from './modules/learning/learning.service.js'
import PracticeRepository from './modules/practice/practice.repository.js'
import PracticeService from './modules/practice/practice.service.js'
import EssaysRepository from './modules/essays/essays.repository.js'
import EssaysService from './modules/essays/essays.service.js'
import OpportunitiesRepository from './modules/opportunities/opportunities.repository.js'
import OpportunitiesService from './modules/opportunities/opportunities.service.js'
import ConsultantRecruitmentRepository from './modules/consultant-recruitment/recruitment.repository.js'
import ConsultantRecruitmentService from './modules/consultant-recruitment/recruitment.service.js'
import ConsultationsRepository from './modules/consultations/consultations.repository.js'
import ConsultationsService from './modules/consultations/consultations.service.js'

const config = loadEnvironment()
const prisma = createPrismaClient(config.databaseUrl, {
  caCertificatePath: config.databaseCaCertificatePath,
  caCertificateBase64: config.databaseCaCertificateBase64,
})
const authRepository = new AuthRepository(prisma)
const authService = new AuthService({ repository: authRepository, config })
const services = {
  profiles: new ProfilesService(new ProfilesRepository(prisma)),
  learning: new LearningService(new LearningRepository(prisma)),
  practice: new PracticeService(new PracticeRepository(prisma)),
  essays: new EssaysService(new EssaysRepository(prisma)),
  opportunities: new OpportunitiesService(new OpportunitiesRepository(prisma)),
  consultantRecruitment: new ConsultantRecruitmentService({
    repository: new ConsultantRecruitmentRepository(prisma),
    config,
  }),
  consultations: new ConsultationsService(new ConsultationsRepository(prisma)),
}
const app = createApp({ authService, config, services, prisma })

const server = app.listen(config.port, () => {
  console.log(`API server listening on port ${config.port}`)
})

async function shutdown() {
  server.close(async () => {
    await prisma.$disconnect()
    process.exit(0)
  })
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
