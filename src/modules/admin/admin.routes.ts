import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole } from '../../middleware/auth.js'
import { adminClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { audit } from '../../lib/audit.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { providerReviewRouter } from './providerReview.routes.js'
import { categoriesRouter, statsRouter } from './platform.routes.js'

export const adminRouter = Router()
adminRouter.use(requireAuth, requireRole('admin'))

adminRouter.use('/provider-applications', providerReviewRouter)
adminRouter.use('/stats', statsRouter)
adminRouter.use('/service-categories', categoriesRouter)

const uuid = z.string().uuid()
const idParam = z.object({ id: uuid })

// ---------- users ----------
const listUsersQuery = z.object({
  role: z.enum(['customer', 'provider', 'admin']).optional(),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

adminRouter.get('/users', async (req, res) => {
  const { role, q: search, page, pageSize } = parse(listUsersQuery, req.query)
  const from = (page - 1) * pageSize
  let q = adminClient.from('profiles').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(from, from + pageSize - 1)
  if (role) q = q.eq('role', role)
  // Keep only letters, digits, spaces and + - . so the text cannot alter the filter itself.
  const safe = search?.replace(/[^\p{L}\p{N}\s+\-.]/gu, '').trim()
  if (safe) q = q.or(`full_name.ilike.%${safe}%,phone.ilike.%${safe}%`)
  const { data, error, count } = await q
  if (error) throw error
  res.json({ data, page, pageSize, total: count ?? 0 })
})

const roleBody = z.object({ role: z.enum(['customer', 'provider', 'admin']), reason: z.string().trim().min(3).max(500) })

adminRouter.patch('/users/:id/role', async (req, res) => {
  const { id } = parse(idParam, req.params)
  const { role, reason } = parse(roleBody, req.body)
  if (id === req.auth!.userId) throw badRequest('You cannot change your own role')

  const { data, error } = await adminClient.from('profiles').update({ role }).eq('id', id).select().maybeSingle()
  if (error) throw error
  if (!data) throw notFound('User not found')
  await audit(req.auth!.userId, 'user.role_changed', 'profile', id, { role, reason })
  res.json({ data })
})

const suspendBody = z.object({ suspended: z.boolean(), reason: z.string().trim().min(3).max(500) })

adminRouter.patch('/users/:id/suspension', async (req, res) => {
  const { id } = parse(idParam, req.params)
  const { suspended, reason } = parse(suspendBody, req.body)
  if (id === req.auth!.userId) throw badRequest('You cannot suspend your own account')

  const { data, error } = await adminClient.from('profiles').update({ is_suspended: suspended }).eq('id', id).select().maybeSingle()
  if (error) throw error
  if (!data) throw notFound('User not found')
  await audit(req.auth!.userId, suspended ? 'user.suspended' : 'user.reinstated', 'profile', id, { reason })
  res.json({ data })
})

// ---------- commission rules (append-only; rates are data, not code) ----------
adminRouter.get('/commission-rules', async (req, res) => {
  const { data, error } = await req.auth!.db.from('commission_rules').select('*').order('effective_from', { ascending: false })
  if (error) throw error
  res.json({ data })
})

const ruleBody = z.object({
  rateBps: z.number().int().min(0).max(10_000),          // 1200 = 12.00%
  marketId: uuid.nullable().default(null),
  serviceCategoryId: uuid.nullable().default(null),
  effectiveFrom: z.string().datetime().optional(),
  notes: z.string().trim().max(500).optional(),
})

adminRouter.post('/commission-rules', async (req, res) => {
  const b = parse(ruleBody, req.body)
  // Insert AS the admin: the database policy also checks role and created_by.
  const { data, error } = await req.auth!.db
    .from('commission_rules')
    .insert({
      rate_bps: b.rateBps,
      market_id: b.marketId,
      service_category_id: b.serviceCategoryId,
      effective_from: b.effectiveFrom ?? new Date().toISOString(),
      notes: b.notes ?? null,
      created_by: req.auth!.userId,
    })
    .select()
    .single()
  if (error) throw error
  await audit(req.auth!.userId, 'commission_rule.created', 'commission_rule', data.id as string, { rateBps: b.rateBps, marketId: b.marketId, serviceCategoryId: b.serviceCategoryId })
  res.status(201).json({ data })
})

const resolveQuery = z.object({ marketId: uuid, categoryId: uuid, at: z.string().datetime().optional() })

adminRouter.get('/commission-rules/resolve', async (req, res) => {
  const q = parse(resolveQuery, req.query)
  const { data, error } = await req.auth!.db.rpc('resolve_commission_bps', { p_market: q.marketId, p_category: q.categoryId, p_at: q.at ?? new Date().toISOString() })
  if (error) throw error
  res.json({ data: { rateBps: data as number | null } })
})

// ---------- audit log ----------
adminRouter.get('/audit-log', async (req, res) => {
  const { page, pageSize } = parse(z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) }), req.query)
  const from = (page - 1) * pageSize
  const { data, error, count } = await req.auth!.db.from('audit_log').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(from, from + pageSize - 1)
  if (error) throw error
  res.json({ data, page, pageSize, total: count ?? 0 })
})