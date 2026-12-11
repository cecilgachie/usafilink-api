import { Router } from 'express'
import { z } from 'zod'
import { adminClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { audit } from '../../lib/audit.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { slugify } from '../../domain/slug.js'
import { PROVIDER_STATUSES } from '../../domain/providerApplication.js'

/** Both routers are mounted inside adminRouter, so requireAuth + requireRole('admin') already ran. */
export const statsRouter = Router()
export const categoriesRouter = Router()

async function count(table: string, column?: string, value?: string): Promise<number> {
  let q = adminClient.from(table).select('id', { count: 'exact', head: true })
  if (column && value) q = q.eq(column, value)
  const { count: n, error } = await q
  if (error) throw error
  return n ?? 0
}

// ---------- Dashboard numbers ----------
statsRouter.get('/', async (_req, res) => {
  const roles = ['customer', 'provider', 'admin'] as const
  const [roleCounts, statusCounts, activeCategories] = await Promise.all([
    Promise.all(roles.map((r) => count('profiles', 'role', r))),
    Promise.all(PROVIDER_STATUSES.map((s) => count('provider_profiles', 'status', s))),
    count('service_categories', 'is_active', 'true'),
  ])
  res.json({
    data: {
      users: Object.fromEntries(roles.map((r, i) => [r, roleCounts[i]])),
      providers: Object.fromEntries(PROVIDER_STATUSES.map((s, i) => [s, statusCounts[i]])),
      activeCategories,
    },
  })
})

// ---------- Service categories ----------
const uuid = z.string().uuid()
const mapCategory = (c: Record<string, unknown>) => ({
  id: c.id as string, slug: c.slug as string, name: c.name as string,
  description: (c.description as string | null) ?? null, sortOrder: c.sort_order as number, isActive: c.is_active as boolean,
})

categoriesRouter.get('/', async (_req, res) => {
  const { data, error } = await adminClient.from('service_categories').select('*').order('sort_order').order('name')
  if (error) throw error
  res.json({ data: (data ?? []).map(mapCategory) })
})

const createBody = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).optional() })

categoriesRouter.post('/', async (req, res) => {
  const b = parse(createBody, req.body)
  const slug = slugify(b.name)
  if (!slug) throw badRequest('Use letters or numbers in the name')

  const { data: last } = await adminClient.from('service_categories').select('sort_order').order('sort_order', { ascending: false }).limit(1).maybeSingle()
  const { data, error } = await adminClient
    .from('service_categories')
    .insert({ slug, name: b.name, description: b.description ?? null, sort_order: ((last?.sort_order as number | undefined) ?? 0) + 1 })
    .select()
    .single()
  if (error) {
    if (error.code === '23505') throw conflict('A service with that name already exists')
    throw error
  }
  await audit(req.auth!.userId, 'service_category.created', 'service_category', data.id as string, { name: b.name })
  res.status(201).json({ data: mapCategory(data) })
})

const patchBody = z
  .object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(300).nullable(),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(0).max(1000),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to change')

categoriesRouter.patch('/:id', async (req, res) => {
  const { id } = parse(z.object({ id: uuid }), req.params)
  const b = parse(patchBody, req.body)
  const patch: Record<string, unknown> = {}
  if (b.name !== undefined) patch.name = b.name
  if (b.description !== undefined) patch.description = b.description
  if (b.isActive !== undefined) patch.is_active = b.isActive
  if (b.sortOrder !== undefined) patch.sort_order = b.sortOrder

  const { data, error } = await adminClient.from('service_categories').update(patch).eq('id', id).select().maybeSingle()
  if (error) throw error
  if (!data) throw notFound('Service not found')
  await audit(req.auth!.userId, 'service_category.updated', 'service_category', id, b)
  res.json({ data: mapCategory(data) })
})