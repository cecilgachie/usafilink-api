import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../../middleware/auth.js'
import { parse } from '../../lib/parse.js'

export const meRouter = Router()
meRouter.use(requireAuth)

meRouter.get('/', (req, res) => {
  res.json({ data: req.auth!.profile })
})

// The signed-in user's market: currency, locales, timezone.
meRouter.get('/market', async (req, res) => {
  const { data, error } = await req.auth!.db
    .from('markets')
    .select('id, code, name, currency_code, default_locale, supported_locales, timezone, phone_country_code, is_active')
    .eq('id', req.auth!.marketId)
    .single()
  if (error) throw error
  res.json({ data })
})

// Role, suspension and market are NOT editable here (and the database trigger blocks them too).
const updateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().regex(/^\+?[0-9]{9,15}$/, 'Enter a valid phone number'),
    preferredLocale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a locale such as en-KE or sw-KE'),
    avatarUrl: z.string().url().nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update')

meRouter.patch('/', async (req, res) => {
  const v = parse(updateSchema, req.body)
  const patch: Record<string, unknown> = {}
  if (v.fullName !== undefined) patch.full_name = v.fullName
  if (v.phone !== undefined) patch.phone = v.phone
  if (v.preferredLocale !== undefined) patch.preferred_locale = v.preferredLocale
  if (v.avatarUrl !== undefined) patch.avatar_url = v.avatarUrl

  // Runs AS the user, so Row Level Security restricts this to their own row.
  const { data, error } = await req.auth!.db.from('profiles').update(patch).eq('id', req.auth!.userId).select().single()
  if (error) throw error
  res.json({ data })
})