import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import type { Session } from '@supabase/supabase-js'
import { env } from '../../config/env.js'
import { adminClient, newAnonClient } from '../../lib/supabase.js'
import { parse } from '../../lib/parse.js'
import { AppError, badRequest, unauthorized } from '../../lib/errors.js'
import { logger } from '../../lib/logger.js'
import { requireAuth } from '../../middleware/auth.js'

export const authRouter = Router()

// Stricter than the global limit. Kept generous because many students share one campus IP.
authRouter.use(
  rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a minute and try again.' } },
  }),
)

const toSession = (s: Session) => ({ accessToken: s.access_token, refreshToken: s.refresh_token, expiresAt: s.expires_at ?? null })

const email = z.string().trim().toLowerCase().email().max(254)
const password = z.string().min(8, 'Use at least 8 characters').max(72)

const registerBody = z.object({
  email,
  password,
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().regex(/^\+?[0-9]{9,15}$/, 'Enter a valid phone number'),
  // Only these two are accepted. 'admin' is rejected, and the database also refuses to create admins here.
  accountType: z.enum(['customer', 'provider']).default('customer'),
  marketCode: z.string().length(2).toUpperCase().default('KE'),
})

// Customers and providers can self-register. Admins can only be created by an existing admin or in the database.
authRouter.post('/register', async (req, res) => {
  const b = parse(registerBody, req.body)
  const { data, error } = await newAnonClient().auth.signUp({
    email: b.email,
    password: b.password,
    options: {
      data: { full_name: b.fullName, phone: b.phone, market_code: b.marketCode, account_type: b.accountType },
      emailRedirectTo: `${env.WEB_APP_URL}/login`,
    },
  })
  if (error) {
    if (error.code === 'user_already_exists') throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Try signing in.')
    if (error.code === 'weak_password') throw badRequest('That password is too weak. Choose a longer or less common one.')
    if (error.status && error.status >= 500) throw error
    throw new AppError(400, 'SIGNUP_FAILED', 'We could not create your account. Check your details and try again.')
  }
  // A session is only returned when email confirmation is switched off in Supabase.
  res.status(201).json({ data: { session: data.session ? toSession(data.session) : null } })
})

const loginBody = z.object({ email, password: z.string().min(1).max(72) })

authRouter.post('/login', async (req, res) => {
  const b = parse(loginBody, req.body)
  const { data, error } = await newAnonClient().auth.signInWithPassword({ email: b.email, password: b.password })
  if (error || !data.session) {
    if (error?.code === 'email_not_confirmed') throw new AppError(403, 'EMAIL_NOT_CONFIRMED', 'Confirm your email address first, then sign in.')
    if (error?.status && error.status >= 500) throw error
    throw unauthorized('Email or password is incorrect')
  }
  res.json({ data: { session: toSession(data.session) } })
})

const refreshBody = z.object({ refreshToken: z.string().min(10).max(500) })

authRouter.post('/refresh', async (req, res) => {
  const b = parse(refreshBody, req.body)
  const { data, error } = await newAnonClient().auth.refreshSession({ refresh_token: b.refreshToken })
  if (error || !data.session) throw unauthorized('Your session has expired. Sign in again.')
  res.json({ data: { session: toSession(data.session) } })
})

authRouter.post('/logout', requireAuth, async (req, res) => {
  const token = req.headers.authorization!.slice(7).trim()
  const { error } = await adminClient.auth.admin.signOut(token)
  if (error) logger.warn({ err: error }, 'sign out failed')
  res.status(204).end()
})

// Always the same answer, so nobody can use this to find out which emails have accounts.
authRouter.post('/forgot-password', async (req, res) => {
  const b = parse(z.object({ email }), req.body)
  const { error } = await newAnonClient().auth.resetPasswordForEmail(b.email, { redirectTo: `${env.WEB_APP_URL}/reset-password` })
  if (error) logger.warn({ err: error }, 'password reset email failed')
  res.status(202).json({ data: { message: 'If an account exists for that email, a reset link is on its way.' } })
})

// The web app calls this with the short-lived token from the emailed reset link.
authRouter.post('/reset-password', requireAuth, async (req, res) => {
  const b = parse(z.object({ password }), req.body)
  const { error } = await adminClient.auth.admin.updateUserById(req.auth!.userId, { password: b.password })
  if (error) throw badRequest(error.code === 'weak_password' ? 'That password is too weak. Choose a longer or less common one.' : 'We could not update your password')
  res.json({ data: { message: 'Password updated' } })
})