import { createClient } from '@supabase/supabase-js'
import { env } from '../config/env.js'

const base = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }

/**
 * SERVICE ROLE client. Bypasses Row Level Security, so the route that uses it
 * MUST check the caller's role first. Use sparingly.
 */
export const adminClient = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, base)

/** Anonymous client: sees only what RLS allows the public to see. */
export const anonClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, base)

/** Acts AS the signed-in user: Row Level Security applies. Prefer this by default. */
export const userClient = (accessToken: string) =>
  createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    ...base,
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  })

/**
 * A brand-new anonymous client for ONE sign-in / sign-up / refresh / reset call.
 * Never reuse a client after signing someone in: supabase-js keeps that session in memory,
 * and a shared client would then act as that user for every other request.
 */
export const newAnonClient = () => createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, base)