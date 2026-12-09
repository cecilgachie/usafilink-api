import { createApp } from './app.js'
import { env } from './config/env.js'
import { logger } from './lib/logger.js'

const server = createApp().listen(env.PORT, () => {
  logger.info(`Usafilink API listening on http://localhost:${env.PORT}/api/v1`)
})

function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(1), 10_000).unref()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))