import express from 'express'
import errorHandler from './middleware/errorHandler.js'
import notFound from './middleware/notFound.js'
import cors from './middleware/cors.js'
import csrfProtection from './middleware/csrfProtection.js'
import createHealthRouter from './routes/health.js'
import createAuthRouter from './modules/auth/auth.routes.js'
import createProfilesRouter from './modules/profiles/profiles.routes.js'
import createLearningRouter from './modules/learning/learning.routes.js'
import createPracticeRouter from './modules/practice/practice.routes.js'
import createEssaysRouter from './modules/essays/essays.routes.js'
import createOpportunitiesRouter from './modules/opportunities/opportunities.routes.js'
import createConsultantRecruitmentRouter from './modules/consultant-recruitment/recruitment.routes.js'
import createConsultationsRouter from './modules/consultations/consultations.routes.js'

export function createApp({ authService, config, services = {}, prisma }) {
  if (!authService || !config) {
    throw new TypeError('createApp requires authentication services and validated configuration.')
  }

  const app = express()

  app.disable('x-powered-by')
  app.set('trust proxy', config.nodeEnv === 'production' ? 1 : false)
  app.use(cors(config))
  app.use(csrfProtection(config))
  app.use(express.json({ limit: '1mb' }))
  app.use('/api/health', createHealthRouter(prisma))
  app.use('/api/auth', createAuthRouter(authService, config))
  if (services.profiles) {
    app.use('/api/profiles', createProfilesRouter(services.profiles, authService, config))
  }
  if (services.learning) {
    app.use('/api/learning', createLearningRouter(services.learning, authService, config))
  }
  if (services.practice) {
    app.use('/api/practice', createPracticeRouter(services.practice, authService, config))
  }
  if (services.essays) {
    app.use('/api/essays', createEssaysRouter(services.essays, authService, config))
  }
  if (services.opportunities) {
    app.use('/api/opportunities', createOpportunitiesRouter(services.opportunities, authService, config))
  }
  if (services.consultantRecruitment) {
    app.use('/api/consultant-recruitment', createConsultantRecruitmentRouter(
      services.consultantRecruitment,
      authService,
      config,
    ))
  }
  if (services.consultations) {
    app.use('/api/consultations', createConsultationsRouter(
      services.consultations,
      authService,
      config,
    ))
  }
  app.use(notFound)
  app.use((error, request, response, next) => errorHandler(
    error,
    request,
    response,
    next,
    { nodeEnv: config.nodeEnv },
  ))

  return app
}
