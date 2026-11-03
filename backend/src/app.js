import express from 'express'
import errorHandler from './middleware/errorHandler.js'
import notFound from './middleware/notFound.js'
import healthRouter from './routes/health.js'

const app = express()

app.disable('x-powered-by')
app.use(express.json())
app.use('/api/health', healthRouter)
app.use(notFound)
app.use(errorHandler)

export default app
