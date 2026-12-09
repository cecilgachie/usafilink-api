import { Router } from 'express'
import { adminClient } from '../../lib/supabase.js'

export const healthRouter = Router()

// Liveness: is the process up?
healthRouter.get('/', (_req, res) => {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()), time: new Date().toISOString() })
})

// Readiness: can we reach the database?
healthRouter.get('/ready', async (_req, res) => {
  const { error } = await adminClient.from('markets').select('id').limit(1)
  if (error) return res.status(503).json({ status: 'unavailable', database: 'down' })
  res.json({ status: 'ok', database: 'up' })
})