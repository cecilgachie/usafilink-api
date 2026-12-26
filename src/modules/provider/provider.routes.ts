import { randomUUID } from 'node:crypto'
import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { requireAuth, requireRole } from '../../middleware/auth.js'
import { adminClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { audit } from '../../lib/audit.js'
import { logger } from '../../lib/logger.js'
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js'
import {
  DOCUMENT_TYPES, EDITABLE_STATUSES, IMAGE_ONLY_DOCUMENTS, PRICING_UNITS,
  cleanFileName, computeSteps, sniffFileType, validateWindows,
  type DocumentType, type ProviderStatus,
} from '../../domain/providerApplication.js'

export const DOCUMENTS_BUCKET = 'provider-documents'
const MAX_FILE_BYTES = 5 * 1024 * 1024

export const providerRouter = Router()
providerRouter.use(requireAuth, requireRole('provider'))

const uuid = z.string().uuid()

/** Throws the database error if there is one; otherwise returns the data. */
// The Supabase client here is untyped, so a row is a loose record; callers cast the fields they use.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

function must<T = Row>(r: { data: unknown; error: { message: string } | null }): T {
  if (r.error) throw r.error
  return r.data as T
}

/** Creates the empty draft application the first time a provider opens it. */
async function ensureApplication(req: Request): Promise<ProviderStatus> {
  const { db, userId, profile } = req.auth!
  must(await db.from('provider_profiles').upsert(
    { id: userId, display_name: String(profile.full_name ?? '').slice(0, 80) },
    { onConflict: 'id', ignoreDuplicates: true },
  ))
  const row = must(await db.from('provider_profiles').select('status').eq('id', userId).single())
  return row.status as ProviderStatus
}

const forbidWhenSuspended = (status: ProviderStatus) => {
  if (status === 'suspended') throw forbidden('Your provider account is suspended. Contact support.')
}

// ---------- Whole application, in one request ----------
async function loadApplication(req: Request) {
  const { db, userId, marketId } = req.auth!
  await ensureApplication(req)

  const [prof, services, zones, windows, docs, market] = await Promise.all([
    db.from('provider_profiles').select('*').eq('id', userId).single(),
    db.from('provider_services').select('*').eq('provider_id', userId),
    db.from('provider_zones').select('zone_id').eq('provider_id', userId),
    db.from('provider_availability').select('weekday, start_minute, end_minute').eq('provider_id', userId).order('weekday').order('start_minute'),
    db.from('provider_documents').select('type, original_name, mime_type, size_bytes, created_at').eq('provider_id', userId),
    db.from('markets').select('currency_code').eq('id', marketId).single(),
  ])
  const p = must(prof)
  const svc = must<Row[]>(services)
  const zn = must<Row[]>(zones)
  const win = must<Row[]>(windows)
  const dc = must<Row[]>(docs)

  const steps = computeSteps({
    displayName: p.display_name,
    bio: p.bio,
    activeServiceCount: svc.filter((s) => s.is_active).length,
    zoneCount: zn.length,
    windowCount: win.length,
    documentTypes: dc.map((d) => d.type),
  })

  return {
    status: p.status as ProviderStatus,
    reviewNote: p.review_note as string | null,
    submittedAt: p.submitted_at as string | null,
    currencyCode: must(market).currency_code as string,
    profile: { displayName: p.display_name as string, bio: p.bio as string, yearsExperience: p.years_experience as number | null },
    services: svc.map((s) => ({
      categoryId: s.category_id as string, pricingUnit: s.pricing_unit as string, priceMinor: Number(s.price_minor),
      currencyCode: s.currency_code as string, description: s.description as string, isActive: s.is_active as boolean,
      workLocation: s.work_location as string, // CHANGED: lets the app tell "at home" and "at her place" rows apart
    })),
    zoneIds: zn.map((z) => z.zone_id as string),
    availability: win.map((w) => ({ weekday: w.weekday as number, startMinute: w.start_minute as number, endMinute: w.end_minute as number })),
    documents: dc.map((d) => ({ type: d.type as string, originalName: d.original_name as string, mimeType: d.mime_type as string, sizeBytes: d.size_bytes as number, uploadedAt: d.created_at as string })),
    steps,
    canSubmit: steps.every((s) => s.done),
  }
}

providerRouter.get('/application', async (req, res) => {
  res.json({ data: await loadApplication(req) })
})

// ---------- Profile ----------
const profileBody = z.object({
  displayName: z.string().trim().min(2, 'Enter your name or business name').max(80),
  bio: z.string().trim().max(600),
  yearsExperience: z.number().int().min(0).max(60).nullable(),
})

providerRouter.put('/profile', async (req, res) => {
  const b = parse(profileBody, req.body)
  forbidWhenSuspended(await ensureApplication(req))
  must(await req.auth!.db.from('provider_profiles')
    .update({ display_name: b.displayName, bio: b.bio, years_experience: b.yearsExperience })
    .eq('id', req.auth!.userId))
  res.json({ data: await loadApplication(req) })
})

// ---------- Services and pricing ----------
const serviceBody = z.object({
  pricingUnit: z.enum(PRICING_UNITS),
  priceMinor: z.number().int().min(1).max(10_000_000),
  description: z.string().trim().max(300).default(''),
  isActive: z.boolean().default(true),
  workLocation: z.enum(['at_customer_home', 'at_provider_place']).default('at_customer_home'), // CHANGED
})

providerRouter.put('/services/:categoryId', async (req, res) => {
  const { categoryId } = parse(z.object({ categoryId: uuid }), req.params)
  const b = parse(serviceBody, req.body)
  const { db, userId, marketId } = req.auth!
  forbidWhenSuspended(await ensureApplication(req))

  const category = must(await db.from('service_categories').select('id').eq('id', categoryId).eq('is_active', true).maybeSingle())
  if (!category) throw notFound('That service is not available')
  const market = must(await db.from('markets').select('currency_code').eq('id', marketId).single())

  must(await db.from('provider_services').upsert(
    {
      provider_id: userId, category_id: categoryId, work_location: b.workLocation, // CHANGED
      pricing_unit: b.pricingUnit, price_minor: b.priceMinor,
      currency_code: market.currency_code, description: b.description, is_active: b.isActive,
    },
    { onConflict: 'provider_id,category_id,work_location' }, // CHANGED: matches the unique key from migration 0006
  ))
  res.json({ data: await loadApplication(req) })
})

providerRouter.delete('/services/:categoryId', async (req, res) => {
  const { categoryId } = parse(z.object({ categoryId: uuid }), req.params)
  forbidWhenSuspended(await ensureApplication(req))
  must(await req.auth!.db.from('provider_services').delete().eq('provider_id', req.auth!.userId).eq('category_id', categoryId))
  res.json({ data: await loadApplication(req) })
})

// ---------- Service areas ----------
providerRouter.put('/zones', async (req, res) => {
  const { zoneIds } = parse(z.object({ zoneIds: z.array(uuid).max(30) }), req.body)
  const { db, marketId } = req.auth!
  forbidWhenSuspended(await ensureApplication(req))

  const ids = [...new Set(zoneIds)]
  if (ids.length > 0) {
    const valid = must<Row[]>(await db.from('zones').select('id').in('id', ids).eq('market_id', marketId).eq('is_active', true))
    if (valid.length !== ids.length) throw badRequest('One or more areas are not available in your market')
  }
  must(await db.rpc('replace_provider_zones', { p_zone_ids: ids }))
  res.json({ data: await loadApplication(req) })
})

// ---------- Weekly availability ----------
const windowsBody = z.object({
  windows: z.array(z.object({ weekday: z.number(), startMinute: z.number(), endMinute: z.number() })).max(28),
})

providerRouter.put('/availability', async (req, res) => {
  const { windows } = parse(windowsBody, req.body)
  forbidWhenSuspended(await ensureApplication(req))
  const problem = validateWindows(windows)
  if (problem) throw badRequest(problem)

  const { error } = await req.auth!.db.rpc('replace_provider_availability', { p_windows: windows })
  if (error) {
    if (error.code === '23P01') throw badRequest('Time windows on the same day must not overlap')
    throw error
  }
  res.json({ data: await loadApplication(req) })
})

// ---------- Verification documents (private storage, written only by this API) ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 4 } })

function singleFile(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    if (err instanceof multer.MulterError) {
      return next(err.code === 'LIMIT_FILE_SIZE'
        ? new AppError(413, 'FILE_TOO_LARGE', 'That file is too large. The maximum is 5 MB.')
        : new AppError(400, 'UPLOAD_ERROR', 'The upload could not be read. Try again.'))
    }
    next(err)
  })
}

const docTypeParam = z.object({ type: z.enum(DOCUMENT_TYPES) })

providerRouter.post('/documents', singleFile, async (req, res) => {
  const { type } = parse(docTypeParam, req.body)
  const file = req.file
  if (!file) throw badRequest('Choose a file to upload')

  const status = await ensureApplication(req)
  forbidWhenSuspended(status)
  if (!EDITABLE_STATUSES.includes(status)) throw conflict('Documents cannot be changed while your application is under review or approved. Contact support.')

  const sniffed = sniffFileType(file.buffer)
  if (!sniffed) throw badRequest('Upload a JPG or PNG photo, or a PDF')
  if (IMAGE_ONLY_DOCUMENTS.includes(type as DocumentType) && !sniffed.isImage) throw badRequest('This document must be a photo (JPG or PNG)')

  const { userId } = req.auth!
  const path = `${userId}/${type}-${randomUUID()}.${sniffed.ext}`

  const up = await adminClient.storage.from(DOCUMENTS_BUCKET).upload(path, file.buffer, { contentType: sniffed.mime, upsert: false })
  if (up.error) throw up.error

  const { data: old } = await adminClient.from('provider_documents').select('storage_path').eq('provider_id', userId).eq('type', type).maybeSingle()
  const { error } = await adminClient.from('provider_documents').upsert(
    { provider_id: userId, type, storage_path: path, original_name: cleanFileName(file.originalname), mime_type: sniffed.mime, size_bytes: file.size },
    { onConflict: 'provider_id,type' },
  )
  if (error) {
    await adminClient.storage.from(DOCUMENTS_BUCKET).remove([path]) // do not leave an orphan file
    throw error
  }
  if (old?.storage_path) {
    const rm = await adminClient.storage.from(DOCUMENTS_BUCKET).remove([old.storage_path as string])
    if (rm.error) logger.warn({ err: rm.error }, 'could not remove replaced document')
  }
  res.status(201).json({ data: await loadApplication(req) })
})

providerRouter.delete('/documents/:type', async (req, res) => {
  const { type } = parse(docTypeParam, req.params)
  const { userId } = req.auth!
  const status = await ensureApplication(req)
  forbidWhenSuspended(status)
  if (!EDITABLE_STATUSES.includes(status)) throw conflict('Documents cannot be changed while your application is under review or approved. Contact support.')

  const { data: row } = await adminClient.from('provider_documents').select('storage_path').eq('provider_id', userId).eq('type', type).maybeSingle()
  if (row) {
    must(await adminClient.from('provider_documents').delete().eq('provider_id', userId).eq('type', type))
    await adminClient.storage.from(DOCUMENTS_BUCKET).remove([row.storage_path as string])
  }
  res.json({ data: await loadApplication(req) })
})

// ---------- Submit for review ----------
providerRouter.post('/submit', async (req, res) => {
  const app = await loadApplication(req)
  if (!EDITABLE_STATUSES.includes(app.status)) throw conflict(`Your application is already ${app.status}`)
  if (!app.canSubmit) {
    const missing = app.steps.filter((s) => !s.done).map((s) => s.label)
    throw new AppError(422, 'INCOMPLETE_APPLICATION', `Finish these steps first: ${missing.join(', ')}`, { missing })
  }
  // Service role: providers cannot change their own status (database trigger).
  must(await adminClient.from('provider_profiles')
    .update({ status: 'pending', submitted_at: new Date().toISOString(), reviewed_at: null, reviewed_by: null })
    .eq('id', req.auth!.userId))
  await audit(req.auth!.userId, 'provider.application_submitted', 'provider_profile', req.auth!.userId)
  res.json({ data: await loadApplication(req) })
})

// ---------- Commission rate shown to the provider (the rule is data, set by admins) ----------
providerRouter.get('/commission-rate', async (req, res) => {
  const { data, error } = await req.auth!.db.rpc('resolve_commission_bps', {
    p_market: req.auth!.marketId, p_category: null, p_at: new Date().toISOString(),
  })
  if (error) throw error
  res.json({ data: { rateBps: (data as number | null) ?? null } })
})