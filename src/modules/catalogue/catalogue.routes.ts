import { Router } from 'express'
import { z } from 'zod'
import { anonClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { notFound } from '../../lib/errors.js'

// Public reference data. Row Level Security already limits this to active rows.
export const catalogueRouter = Router()

catalogueRouter.get('/categories', async (_req, res) => {
  const { data, error } = await anonClient.from('service_categories').select('id, slug, name, description, sort_order').order('sort_order')
  if (error) throw error
  res.json({ data })
})

const zonesQuery = z.object({ market: z.string().length(2).toUpperCase().default('KE') })

catalogueRouter.get('/zones', async (req, res) => {
  const { market } = parse(zonesQuery, req.query)
  const { data: m, error: mErr } = await anonClient.from('markets').select('id').eq('code', market).maybeSingle()
  if (mErr) throw mErr
  if (!m) throw notFound(`Unknown market: ${market}`)

  const { data, error } = await anonClient.from('zones').select('id, slug, name').eq('market_id', m.id).order('name')
  if (error) throw error
  res.json({ data })
})

const marketParams = z.object({ code: z.string().length(2).toUpperCase() })

// Public: lets the web app know the currency and locale before anyone signs in.
catalogueRouter.get('/markets/:code', async (req, res) => {
  const { code } = parse(marketParams, req.params)
  const { data, error } = await anonClient
    .from('markets')
    .select('id, code, name, currency_code, default_locale, supported_locales, timezone, phone_country_code, is_active')
    .eq('code', code)
    .maybeSingle()
  if (error) throw error
  if (!data) throw notFound(`Unknown market: ${code}`)
  res.json({ data })
})