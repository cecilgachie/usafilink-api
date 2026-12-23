import { Router, type Request } from 'express'
import { z } from 'zod'
import { anonClient, userClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { notFound, unauthorized } from '../../lib/errors.js'

/**
 * Customer discovery. Reads ONLY the three public views (approved providers only),
 * never provider_profiles, so review notes, ID and payout details cannot leak.
 */
export const providersRouter = Router()

const MAX_ROWS = 1000 // pilot scale: filtering, sorting and paging happen here, in memory

/** The views are readable by signed-in users only, so we act AS the caller (their token). */
function dbFor(req: Request) {
  const header = req.header('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) throw unauthorized()
  return userClient(token)
}

/** Expired token -> 401, so the web app refreshes it and retries. Anything else -> normal error. */
function ensure<T extends { error: unknown; status: number }>(result: T): T {
  if (result.status === 401) throw unauthorized('Your session has expired. Sign in again.')
  if (result.error) throw result.error
  return result
}

interface ProviderRow {
  id: string
  display_name: string
  bio: string | null
  years_experience: number | null
  avatar_url: string | null
  works_today: boolean
  zones: { id: string; slug: string; name: string }[] | null
}
interface PriceRow { provider_id: string; price_minor: number | string; pricing_unit: string; currency_code: string }

const PROVIDER_COLUMNS = 'id, display_name, bio, years_experience, avatar_url, works_today, zones'

function toSummary(p: ProviderRow, cheapest: PriceRow | undefined) {
  return {
    id: p.id,
    displayName: p.display_name,
    bio: p.bio ?? '',
    yearsExperience: p.years_experience,
    avatarUrl: p.avatar_url,
    worksToday: Boolean(p.works_today),
    zones: p.zones ?? [],
    startingPriceMinor: cheapest ? Number(cheapest.price_minor) : null,
    startingPriceUnit: cheapest?.pricing_unit ?? null,
    currencyCode: cheapest?.currency_code ?? null,
  }
}

const slug = z.string().regex(/^[a-z0-9-]{1,60}$/)

const listQuery = z.object({
  market: z.string().length(2).toUpperCase().default('KE'),
  service: slug.optional(),
  zone: slug.optional(),
  where: z.enum(['at_customer_home', 'at_provider_place']).optional(),
  maxPriceMinor: z.coerce.number().int().positive().optional(),
  worksToday: z.enum(['true', '1']).optional().transform((v) => v !== undefined),
  sort: z.enum(['recommended', 'price_low', 'price_high']).default('recommended'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
})

// GET /providers?service=laundry&zone=narok-town&where=at_customer_home&maxPriceMinor=100000&worksToday=true&sort=price_low&page=1
providersRouter.get('/providers', async (req, res) => {
  const db = dbFor(req)
  const q = parse(listQuery, req.query)

  // Same pattern as /zones: resolve the market code to its id.
  const { data: market, error: marketError } = await anonClient.from('markets').select('id').eq('code', q.market).maybeSingle()
  if (marketError) throw marketError
  if (!market) throw notFound(`Unknown market: ${q.market}`)

  let providersQuery = db.from('public_providers').select(PROVIDER_COLUMNS).eq('market_id', market.id).limit(MAX_ROWS)
  // zones is jsonb: pass the filter as a JSON string (an array would be sent in Postgres-array syntax).
  if (q.zone) providersQuery = providersQuery.contains('zones', JSON.stringify([{ slug: q.zone }]))
  if (q.worksToday) providersQuery = providersQuery.eq('works_today', true)

  let servicesQuery = db.from('public_provider_services').select('provider_id, price_minor, pricing_unit, currency_code').limit(MAX_ROWS)
  if (q.service) servicesQuery = servicesQuery.eq('category_slug', q.service)
  if (q.where) servicesQuery = servicesQuery.eq('work_location', q.where)
  if (q.maxPriceMinor) servicesQuery = servicesQuery.lte('price_minor', q.maxPriceMinor)

  const [providers, services] = await Promise.all([providersQuery, servicesQuery])
  ensure(providers)
  ensure(services)

  // Cheapest matching service per provider. A provider with no matching service is not listed.
  const cheapest = new Map<string, PriceRow>()
  for (const s of (services.data ?? []) as PriceRow[]) {
    const current = cheapest.get(s.provider_id)
    if (!current || Number(s.price_minor) < Number(current.price_minor)) cheapest.set(s.provider_id, s)
  }

  const rows = ((providers.data ?? []) as ProviderRow[])
    .filter((p) => cheapest.has(p.id))
    .map((p) => toSummary(p, cheapest.get(p.id)))

  // No ratings exist yet, so "recommended" = works today, then most experienced, then name.
  rows.sort((a, b) => {
    if (q.sort === 'price_low') return (a.startingPriceMinor ?? 0) - (b.startingPriceMinor ?? 0)
    if (q.sort === 'price_high') return (b.startingPriceMinor ?? 0) - (a.startingPriceMinor ?? 0)
    return (
      Number(b.worksToday) - Number(a.worksToday) ||
      (b.yearsExperience ?? 0) - (a.yearsExperience ?? 0) ||
      a.displayName.localeCompare(b.displayName)
    )
  })

  const start = (q.page - 1) * q.pageSize
  res.json({ data: rows.slice(start, start + q.pageSize), page: q.page, pageSize: q.pageSize, total: rows.length })
})

const idParams = z.object({ id: z.string().uuid() })

// GET /providers/:id  (one approved provider with her services and weekly hours)
providersRouter.get('/providers/:id', async (req, res) => {
  const db = dbFor(req)
  const { id } = parse(idParams, req.params)

  const [provider, services, hours] = await Promise.all([
    db.from('public_providers').select(PROVIDER_COLUMNS).eq('id', id).maybeSingle(),
    db
      .from('public_provider_services')
      .select('id, provider_id, category_slug, category_name, pricing_unit, price_minor, currency_code, description, work_location')
      .eq('provider_id', id)
      .order('category_name'),
    db.from('public_provider_availability').select('weekday, start_minute, end_minute').eq('provider_id', id).order('weekday').order('start_minute'),
  ])
  ensure(provider)
  ensure(services)
  ensure(hours)
  if (!provider.data) throw notFound('Provider not found')

  const offers = (services.data ?? []) as (PriceRow & {
    id: string
    category_slug: string
    category_name: string
    description: string | null
    work_location: string
  })[]
  const cheapest = offers.reduce<PriceRow | undefined>((best, s) => (!best || Number(s.price_minor) < Number(best.price_minor) ? s : best), undefined)

  res.json({
    data: {
      ...toSummary(provider.data as ProviderRow, cheapest),
      services: offers.map((s) => ({
        id: s.id,
        categorySlug: s.category_slug,
        categoryName: s.category_name,
        workLocation: s.work_location,
        pricingUnit: s.pricing_unit,
        priceMinor: Number(s.price_minor),
        currencyCode: s.currency_code,
        description: s.description ?? '',
      })),
      availability: ((hours.data ?? []) as { weekday: number; start_minute: number; end_minute: number }[]).map((w) => ({
        weekday: w.weekday,
        startMinute: w.start_minute,
        endMinute: w.end_minute,
      })),
    },
  })
})