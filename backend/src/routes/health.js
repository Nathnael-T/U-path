import { Router } from 'express'

export default function createHealthRouter(prisma) {
  const router = Router()

  router.get('/', (_request, response) => {
    response.json({ status: 'ok', message: 'API is running' })
  })

  router.get('/ready', async (_request, response) => {
    if (!prisma) {
      response.status(503).json({ status: 'unavailable' })
      return
    }

    try {
      await prisma.$queryRaw`SELECT 1`
      response.json({ status: 'ready' })
    } catch (error) {
      console.error('Database readiness check failed.', { name: error?.name || 'Error' })
      response.status(503).json({ status: 'unavailable' })
    }
  })

  return router
}
