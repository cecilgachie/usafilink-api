import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { pinoHttp } from 'pino-http'
import { env, corsOrigins } from './config/env.js'
import { logger } from './lib/logger.js'
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js'
import { healthRouter } from './modules/health/health.routes.js'
import { authRouter } from './modules/auth/auth.routes.js'
import { meRouter } from './modules/me/me.routes.js'
import { catalogueRouter } from './modules/catalogue/catalogue.routes.js'
import { discoveryRouter } from './modules/discovery/discovery.routes.js'
import { providerRouter } from './modules/provider/provider.routes.js'
import { adminRouter } from './modules/admin/admin.routes.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', env.TRUST_PROXY)

  app.use(pinoHttp({ logger }))
  app.use(helmet())
  app.use(cors({ origin: corsOrigins, credentials: false }))
  app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }))
  app.use(express.json({ limit: '100kb' }))

  const api = express.Router()
  api.use('/health', healthRouter)
  api.use('/auth', authRouter)
  api.use('/me', meRouter)
  api.use('/', catalogueRouter)
  api.use('/', discoveryRouter)
  api.use('/provider', providerRouter)
  api.use('/admin', adminRouter)
  app.use('/api/v1', api)

  app.use(notFoundHandler)
  app.use(errorHandler)
  return app
}