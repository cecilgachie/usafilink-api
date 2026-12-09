import type { NextFunction, Request, Response } from 'express'
import { adminClient, userClient } from '../lib/supabase.js'
import { forbidden, unauthorized } from '../lib/errors.js'
import type { UserRole } from '../types/auth.js'

/**
 * Verifies the Supabase access token sent as "Authorization: Bearer <token>",
 * loads the user's profile and attaches req.auth.
 * Suspended accounts are rejected on every request.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null
  if (!token) throw unauthorized()

  // Asks Supabase to validate the token (signature, expiry, revocation).
  const { data: userData, error: userError } = await adminClient.auth.getUser(token)
  if (userError || !userData.user) throw unauthorized('Your session is invalid or has expired')

  const { data: profile, error: profileError } = await adminClient
    .from('profiles')
    .select('*')
    .eq('id', userData.user.id)
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile) throw unauthorized('No profile exists for this account')
  if (profile.is_suspended) throw forbidden('This account is suspended')

  req.auth = {
    userId: profile.id as string,
    role: profile.role as UserRole,
    marketId: profile.market_id as string,
    db: userClient(token),
    profile,
  }
  next()
}

/** Must run AFTER requireAuth. */
export const requireRole =
  (...roles: UserRole[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) throw unauthorized()
    if (!roles.includes(req.auth.role)) throw forbidden()
    next()
  }