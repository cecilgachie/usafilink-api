import { Router } from 'express'
import { z } from 'zod'
import { adminClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { audit } from '../../lib/audit.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { PROVIDER_STATUSES, decisionNeedsNote, reviewTransition, type ProviderStatus, type ReviewDecision } from '../../domain/providerApplication.js'
import { DOCUMENTS_BUCKET } from '../provider/provider.routes.js'

/** Mounted inside adminRouter, so requireAuth + requireRole('admin') already ran. */
export const providerReviewRouter = Router()

const idParam = z.object({ id: z.string().uuid() })

// The Supabase client here is untyped, so a row is a loose record; callers cast the fields they use.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

/** PostgREST returns an embedded relation as an object or a one-item array; accept both. */
const one = (v: unknown): Row | null => (Array.isArray(v) ? (v[0] as Row | undefined) ?? null : (v as Row | null) ?? null)

function must<T = Row>(r: { data: unknown; error: { message: string } | null }): T {
  if (r.error) throw r.error
  return r.data as T
}

const listQuery = z.object({
  status: z.enum(PROVIDER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

providerReviewRouter.get('/', async (req, res) => {
  const { status, page, pageSize } = parse(listQuery, req.query)
  const from = (page - 1) * pageSize
  let q = adminClient
    .from('provider_profiles')
    .select('id, status, display_name, submitted_at, reviewed_at, profiles!provider_profiles_id_fkey(full_name, phone)', { count: 'exact' })
    .order('submitted_at', { ascending: true, nullsFirst: false })
    .range(from, from + pageSize - 1)
  if (status) q = q.eq('status', status)
  const { data, error, count } = await q
  if (error) throw error
  const items = (data ?? []).map((r: Row) => {
    const owner = one(r.profiles)
    return {
      id: r.id as string, status: r.status as ProviderStatus, displayName: r.display_name as string,
      fullName: (owner?.full_name as string | undefined) ?? '', phone: (owner?.phone as string | null | undefined) ?? null,
      submittedAt: r.submitted_at as string | null, reviewedAt: r.reviewed_at as string | null,
    }
  })
  res.json({ data: items, page, pageSize, total: count ?? 0 })
})

providerReviewRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params)
  const prof = await adminClient.from('provider_profiles').select('*, profiles!provider_profiles_id_fkey(full_name, phone, market_id)').eq('id', id).maybeSingle()
  const p = must(prof)
  if (!p) throw notFound('Application not found')

  const [services, zones, windows, docs] = await Promise.all([
    adminClient.from('provider_services').select('*, service_categories(name)').eq('provider_id', id),
    adminClient.from('provider_zones').select('zones(id, name)').eq('provider_id', id),
    adminClient.from('provider_availability').select('weekday, start_minute, end_minute').eq('provider_id', id).order('weekday').order('start_minute'),
    adminClient.from('provider_documents').select('*').eq('provider_id', id),
  ])

  // Short-lived links so reviewers can open the private files. Links expire after 2 minutes.
  const documents = await Promise.all(
    must<Row[]>(docs).map(async (d) => {
      const signed = await adminClient.storage.from(DOCUMENTS_BUCKET).createSignedUrl(d.storage_path as string, 120)
      return { type: d.type, originalName: d.original_name, mimeType: d.mime_type, sizeBytes: d.size_bytes, uploadedAt: d.created_at, url: signed.data?.signedUrl ?? null }
    }),
  )

  const owner = one(p.profiles)
  res.json({
    data: {
      id: p.id as string, status: p.status as ProviderStatus, displayName: p.display_name as string, bio: p.bio as string,
      yearsExperience: p.years_experience as number | null, submittedAt: p.submitted_at as string | null,
      reviewedAt: p.reviewed_at as string | null, reviewNote: p.review_note as string | null,
      fullName: (owner?.full_name as string | undefined) ?? '', phone: (owner?.phone as string | null | undefined) ?? null,
      services: must<Row[]>(services).map((x) => ({
        categoryName: (one(x.service_categories)?.name as string | undefined) ?? 'Unknown', pricingUnit: x.pricing_unit as string,
        priceMinor: Number(x.price_minor), currencyCode: x.currency_code as string, description: x.description as string, isActive: x.is_active as boolean,
      })),
      zones: must<Row[]>(zones).map((x) => one(x.zones)).filter(Boolean).map((z) => ({ id: z!.id as string, name: z!.name as string })),
      availability: must<Row[]>(windows).map((w) => ({ weekday: w.weekday as number, startMinute: w.start_minute as number, endMinute: w.end_minute as number })),
      documents,
    },
  })
})

const reviewBody = z.object({
  decision: z.enum(['approve', 'reject', 'suspend', 'reinstate']),
  note: z.string().trim().max(1000).default(''),
})

providerReviewRouter.post('/:id/review', async (req, res) => {
  const { id } = parse(idParam, req.params)
  const { decision, note } = parse(reviewBody, req.body)
  if (decisionNeedsNote(decision as ReviewDecision) && note.length < 3) throw badRequest('Add a note explaining the decision. The provider will see it.')

  const current = must(await adminClient.from('provider_profiles').select('status').eq('id', id).maybeSingle())
  if (!current) throw notFound('Application not found')
  const next = reviewTransition(current.status as ProviderStatus, decision as ReviewDecision)

  const updated = must(await adminClient.from('provider_profiles')
    .update({ status: next, reviewed_at: new Date().toISOString(), reviewed_by: req.auth!.userId, review_note: note || null })
    .eq('id', id).select('id, status, review_note, reviewed_at').single())
  await audit(req.auth!.userId, `provider.${decision}`, 'provider_profile', id, { from: current.status, to: next, note })
  res.json({ data: updated })
})